/*
 * COD-572 investigation-v2 A-D — repeatable session-lifetime investigation.
 *
 * Bounded source-only probes at the installed STT connection-coordinator seam.
 * Everything here is synthetic: no network, no provider call, no Convex call,
 * no real credentials, no production implementation change.
 *
 * Fake wall clock: 2026-11-13T00:00:00Z.
 * Source baseline: see docs/session-lifetime-investigation.md.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createDefaultSttReconnectStrategy,
  createRefBackedSttContextStore,
} from 'ts-common/speech/stt'
import type {
  RuntimeSttConfig,
  SttClient,
  SttClientHandlers,
  SttCloseInfo,
  SttReconnectPolicy,
  TranscriptEvent,
} from 'ts-common/speech/stt'
import type { Id } from '../../convex/_generated/dataModel'
import type { SttContext } from '@/lib/speaking-session-stt'
import { createSttConnectionCoordinator } from '@/lib/stt/stt-connection-coordinator'
import { createDefaultSttRecycleStrategy } from '@/lib/stt/default-recycle-strategy'
import { createDefaultSttDisconnectClassifier } from '@/lib/stt/default-disconnect-classifier'

type Role = 'learner' | 'teacher'

type SessionArgs = {
  sessionId: Id<'speakingSessions'>
  sampleRate: number
  language?: string
  model?: string
}

type TraceRow = {
  caseId: string
  elapsedMs: number
  role: Role
  clientGeneration: number | null
  stage: string
  payloadSequence: number | null
  transcriptMarker: string | null
  readiness: boolean | null
  scheduledDelayMs: number | null
  ttlMs: number | null
  bootstrapOutcome: string | null
  closeCode: number | null
  closeReason: string | null
  recorderStarts: number
  recorderStops: number
}

type MockClientRecord = {
  generation: number
  config: RuntimeSttConfig
  handlers: SttClientHandlers
  sentAudio: Array<ArrayBuffer>
  clientPending: Array<ArrayBuffer>
  closeSpy: ReturnType<typeof vi.fn>
  ready: boolean
  setReady: (value: boolean) => void
  becomeReady: () => void
  emitStatus: (status: 'connecting' | 'open' | 'ready' | 'closed') => void
  emitClose: (info: SttCloseInfo) => void
  emitError: (error: Error) => void
  emitTranscript: (text: string) => void
}

type HarnessOptions = {
  caseId: string
  role?: Role
  bootstrap?: (call: number, args: SessionArgs) => Promise<RuntimeSttConfig>
  reconnectPolicy?: Partial<SttReconnectPolicy>
  activeSessionId?: () => Id<'speakingSessions'> | null
  stopRequested?: () => boolean
  playbackActive?: () => boolean
  closeBehavior?: 'silent' | 'sync-close'
  clientBuffersUntilReady?: boolean
}

const SESSION_ID = 'session_cod572' as Id<'speakingSessions'>
const OTHER_SESSION_ID = 'session_cod572_other' as Id<'speakingSessions'>
const INVESTIGATION_CLOCK = '2026-11-13T00:00:00Z'
const SIMULATION_END_MS = 12 * 60_000 + 30_000 // 12:30

const sonioxConfig = (
  label: string,
  expiresAt: number | null,
): RuntimeSttConfig => ({
  provider: 'soniox',
  url: `wss://stt.example.test/${label}`,
  config: {
    api_key: `synthetic-key-${label}`,
    model: 'stt-rt-preview-v2',
    audio_format: 'pcm_s16le',
    sample_rate: 16000,
    client_reference_id: label,
  },
  expiresAt,
})

const audioMarker = (value: number): ArrayBuffer =>
  new Uint16Array([value]).buffer

const readAudioMarker = (payload: ArrayBuffer): number =>
  new Uint16Array(payload)[0]

const flushMicrotasks = async () => {
  for (let i = 0; i < 4; i += 1) {
    await Promise.resolve()
  }
}

const createDeferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const createHarness = (options: HarnessOptions) => {
  const {
    caseId,
    role = 'learner',
    bootstrap = () => Promise.resolve(sonioxConfig('initial', null)),
    closeBehavior = 'silent',
    clientBuffersUntilReady = false,
  } = options

  const originMs = Date.now()
  const elapsed = () => Math.max(0, Math.round(Date.now() - originMs))

  const clients: Array<MockClientRecord> = []
  const sessionCalls: Array<{
    call: number
    elapsedMs: number
    args: SessionArgs
  }> = []
  const lifecycleEvents: Array<{
    stage: string
    elapsedMs: number
    delayMs: number | null
    ttlMs: number | null
    provider?: string
    closeCode: number | null
    closeReason: string | null
  }> = []
  const recoveryEvents: Array<{
    state: string
    reason: string
    attempt: number
    delayMs: number | null
    elapsedMs: number
  }> = []
  const transcriptEvents: Array<{
    role: Role
    text: string
    elapsedMs: number
  }> = []
  const speechActivityEvents: Array<{
    role: Role
    text: string
    elapsedMs: number
  }> = []
  const errorEvents: Array<{ message: string; elapsedMs: number }> = []
  const readyEvents: Array<{ elapsedMs: number; generation: number }> = []
  const trace: Array<TraceRow> = []

  let recorderStarts = 0
  let recorderStops = 0
  let activeSessionId = options.activeSessionId ?? (() => SESSION_ID)
  let stopRequested = options.stopRequested ?? (() => false)

  const contextRef: { current: SttContext } = {
    current: { config: null, close: null },
  }

  const pushTrace = (row: {
    stage: string
    clientGeneration?: number | null
    payloadSequence?: number | null
    transcriptMarker?: string | null
    readiness?: boolean | null
    scheduledDelayMs?: number | null
    ttlMs?: number | null
    bootstrapOutcome?: string | null
    closeCode?: number | null
    closeReason?: string | null
  }) => {
    const lastClient = clients.at(-1)
    trace.push({
      caseId,
      elapsedMs: elapsed(),
      role,
      clientGeneration:
        row.clientGeneration === undefined
          ? (lastClient?.generation ?? null)
          : row.clientGeneration,
      stage: row.stage,
      payloadSequence: row.payloadSequence ?? null,
      transcriptMarker: row.transcriptMarker ?? null,
      readiness:
        row.readiness === undefined
          ? (lastClient?.ready ?? null)
          : row.readiness,
      scheduledDelayMs: row.scheduledDelayMs ?? null,
      ttlMs: row.ttlMs ?? null,
      bootstrapOutcome: row.bootstrapOutcome ?? null,
      closeCode: row.closeCode ?? null,
      closeReason: row.closeReason ?? null,
      recorderStarts,
      recorderStops,
    })
  }

  const createSttSession = vi.fn(async (args: SessionArgs) => {
    const call = sessionCalls.length + 1
    sessionCalls.push({ call, elapsedMs: elapsed(), args })
    pushTrace({ stage: 'bootstrap_call', bootstrapOutcome: `call-${call}` })
    try {
      const config = await bootstrap(call, args)
      pushTrace({
        stage: 'bootstrap_resolved',
        bootstrapOutcome: `call-${call}`,
        ttlMs:
          typeof config.expiresAt === 'number'
            ? config.expiresAt - Date.now()
            : null,
      })
      return config
    } catch (error) {
      pushTrace({
        stage: 'bootstrap_rejected',
        bootstrapOutcome:
          error instanceof Error ? `${error.name}:${error.message}` : 'unknown',
      })
      throw error
    }
  })

  const createSttClient = vi.fn(
    (config: RuntimeSttConfig, handlers: SttClientHandlers): SttClient => {
      const generation = clients.length + 1
      let ready = false
      const closeSpy = vi.fn()
      const record: MockClientRecord = {
        generation,
        config,
        handlers,
        sentAudio: [],
        clientPending: [],
        closeSpy,
        ready: false,
        setReady: (value: boolean) => {
          ready = value
          record.ready = value
        },
        becomeReady: () => {
          record.setReady(true)
          pushTrace({ stage: 'client_ready', readiness: true })
          handlers.onStatus?.('ready')
          while (record.clientPending.length > 0) {
            const buffered = record.clientPending.shift()
            if (buffered) {
              record.sentAudio.push(buffered)
              pushTrace({
                stage: 'audio_flushed_client',
                clientGeneration: generation,
                payloadSequence: readAudioMarker(buffered),
                readiness: true,
              })
            }
          }
        },
        emitStatus: (status) => {
          pushTrace({
            stage: `client_status_${status}`,
            clientGeneration: generation,
            readiness: ready,
          })
          handlers.onStatus?.(status)
        },
        emitClose: (info) => {
          pushTrace({
            stage: 'client_close_callback',
            clientGeneration: generation,
            closeCode: info.code,
            closeReason: info.reason,
          })
          handlers.onClose?.(info)
        },
        emitError: (error) => {
          pushTrace({
            stage: 'client_error_callback',
            clientGeneration: generation,
          })
          handlers.onError?.(error)
        },
        emitTranscript: (text) => {
          const event: TranscriptEvent = { text, isFinal: true }
          pushTrace({
            stage: 'client_transcript_callback',
            clientGeneration: generation,
            transcriptMarker: text,
          })
          handlers.onTranscript(event)
        },
      }
      clients.push(record)
      pushTrace({
        stage: 'client_created',
        clientGeneration: generation,
        readiness: false,
        ttlMs:
          typeof config.expiresAt === 'number'
            ? config.expiresAt - Date.now()
            : null,
      })
      return {
        sendAudio: (audio: ArrayBuffer) => {
          if (clientBuffersUntilReady && !ready) {
            record.clientPending.push(audio)
            pushTrace({
              stage: 'audio_buffered_client',
              clientGeneration: generation,
              payloadSequence: readAudioMarker(audio),
              readiness: false,
            })
            return
          }
          record.sentAudio.push(audio)
          pushTrace({
            stage: 'audio_sent',
            clientGeneration: generation,
            payloadSequence: readAudioMarker(audio),
            readiness: ready,
          })
        },
        close: () => {
          closeSpy()
          pushTrace({
            stage: 'client_close_requested',
            clientGeneration: generation,
            readiness: ready,
          })
          if (closeBehavior === 'sync-close') {
            const info: SttCloseInfo = {
              code: 1000,
              reason: 'synchronous-close',
              wasClean: true,
            }
            pushTrace({
              stage: 'sync_close_callback',
              clientGeneration: generation,
              closeCode: info.code,
              closeReason: info.reason,
            })
            handlers.onClose?.(info)
          }
        },
        isReady: () => ready,
      }
    },
  )

  const reconnectPolicy: SttReconnectPolicy = {
    maxAttempts: 6,
    baseDelayMs: 10,
    maxDelayMs: 10,
    jitterRatio: 0,
    ...options.reconnectPolicy,
  }

  const deps = {
    runtime: {
      createSttSession,
      createSttClient,
      reconnectStrategy: createDefaultSttReconnectStrategy({
        policy: reconnectPolicy,
        random: () => 0,
      }),
      recycleStrategy: createDefaultSttRecycleStrategy(),
      disconnectClassifier: createDefaultSttDisconnectClassifier(),
    },
    state: {
      getActiveSessionId: () => activeSessionId(),
      isStopRequested: () => stopRequested(),
    },
    playback: {
      isPlaybackActive: options.playbackActive ?? (() => false),
      haltPlayback: vi.fn(),
    },
    transcript: {
      onSpeechActivity: ({
        text,
      }: {
        sessionId: Id<'speakingSessions'>
        text: string
      }) => {
        speechActivityEvents.push({ role, text, elapsedMs: elapsed() })
        pushTrace({ stage: 'speech_activity', transcriptMarker: text })
      },
      onTranscript: ({
        text,
      }: {
        sessionId: Id<'speakingSessions'>
        text: string
      }) => {
        transcriptEvents.push({ role, text, elapsedMs: elapsed() })
        pushTrace({ stage: 'transcript_delivered', transcriptMarker: text })
      },
      onTranscriptComplete: vi.fn(),
    },
    lifecycle: {
      onError: (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err)
        errorEvents.push({ message, elapsedMs: elapsed() })
        pushTrace({ stage: 'lifecycle_error' })
      },
      onReady: () => {
        recorderStarts += 1
        readyEvents.push({ elapsedMs: elapsed(), generation: clients.length })
        pushTrace({ stage: 'lifecycle_ready' })
      },
      onRecoveryStateChange: (args: {
        state: string
        reason: string
        attempt: number
        delayMs?: number
      }) => {
        recoveryEvents.push({
          state: args.state,
          reason: args.reason,
          attempt: args.attempt,
          delayMs: args.delayMs ?? null,
          elapsedMs: elapsed(),
        })
        pushTrace({ stage: `recovery_${args.state}` })
      },
      onConnectionLifecycleEvent: (args: {
        stage: string
        provider?: string
        delayMs?: number
        ttlMs?: number | null
        closeInfo?: SttCloseInfo | null
      }) => {
        lifecycleEvents.push({
          stage: args.stage,
          elapsedMs: elapsed(),
          delayMs: args.delayMs ?? null,
          ttlMs: args.ttlMs ?? null,
          provider: args.provider,
          closeCode: args.closeInfo?.code ?? null,
          closeReason: args.closeInfo?.reason ?? null,
        })
        pushTrace({
          stage: `lifecycle_${args.stage}`,
          scheduledDelayMs: args.delayMs ?? null,
          ttlMs: args.ttlMs ?? null,
          closeCode: args.closeInfo?.code ?? null,
          closeReason: args.closeInfo?.reason ?? null,
        })
      },
    },
    contextStore: createRefBackedSttContextStore(contextRef),
  }

  const coordinator = createSttConnectionCoordinator({ getDeps: () => deps })

  return {
    caseId,
    role,
    coordinator,
    deps,
    contextRef,
    clients,
    sessionCalls,
    lifecycleEvents,
    recoveryEvents,
    transcriptEvents,
    speechActivityEvents,
    errorEvents,
    readyEvents,
    trace,
    elapsed,
    now: () => Date.now(),
    lastClient: () => clients.at(-1),
    logTrace: () => {
      console.info(`COLLECTED_TRACE ${caseId} ${JSON.stringify(trace)}`)
    },
    start: async () => {
      await coordinator.startStt({ sessionId: SESSION_ID, sampleRate: 16000 })
      await flushMicrotasks()
    },
    stop: () => {
      executorStop()
    },
    sendMarker: (value: number) => {
      pushTrace({ stage: 'send_called', payloadSequence: value })
      coordinator.sendAudio(audioMarker(value))
    },
    advance: async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms)
    },
    flush: flushMicrotasks,
    setActiveSessionId: (fn: () => Id<'speakingSessions'> | null) => {
      activeSessionId = fn
    },
    setStopRequested: (fn: () => boolean) => {
      stopRequested = fn
    },
    lastRecycleDelayMs: () => {
      const scheduled = lifecycleEvents.filter(
        (event) => event.stage === 'recycle_scheduled',
      )
      return scheduled.at(-1)?.delayMs ?? null
    },
    recycleScheduleRows: () =>
      lifecycleEvents.filter((event) => event.stage === 'recycle_scheduled'),
    recorderStartCount: () => recorderStarts,
    recorderStopCount: () => recorderStops,
    markRecorderStopped: () => {
      recorderStops += 1
      pushTrace({ stage: 'recorder_stopped' })
    },
  }

  function executorStop() {
    recorderStops += 1
    pushTrace({ stage: 'coordinator_stop' })
    coordinator.stopStt()
  }
}

const recycleAt = async (
  harness: ReturnType<typeof createHarness>,
  dueAtMs: number,
) => {
  const delay = harness.lastRecycleDelayMs()
  if (delay === null) {
    throw new Error('no scheduled recycle delay recorded')
  }
  const callsBefore = harness.sessionCalls.length
  const clientsBefore = harness.clients.length
  await harness.advance(Math.max(0, dueAtMs - harness.elapsed() - 1))
  expect(harness.sessionCalls.length).toBe(callsBefore)
  expect(harness.clients.length).toBe(clientsBefore)
  await harness.advance(1)
  await harness.flush()
  expect(harness.sessionCalls.length).toBe(callsBefore + 1)
  expect(harness.clients.length).toBe(clientsBefore + 1)
}

describe('COD-572 session-lifetime investigation (synthetic, source-only)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(INVESTIGATION_CLOCK))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('1a normal renewal — fallback 4-minute recycle survives simulated 12:30', async () => {
    const harness = createHarness({ caseId: '1a' })
    await harness.start()

    const first = harness.lastClient()
    expect(first).toBeDefined()
    first?.becomeReady()
    harness.sendMarker(1)
    first?.emitTranscript('L-final-1')
    expect(first?.sentAudio.map(readAudioMarker)).toEqual([1])

    let generation = 1
    for (;;) {
      const delay = harness.lastRecycleDelayMs()
      if (delay === null || harness.elapsed() + delay > SIMULATION_END_MS) {
        break
      }
      await recycleAt(harness, harness.elapsed() + delay)
      generation += 1
      const client = harness.lastClient()
      const marker = 100 + generation
      client?.becomeReady()
      harness.sendMarker(marker)
      client?.emitTranscript(`L-final-${generation}`)
      expect(client?.sentAudio.map(readAudioMarker)).toEqual([marker])
    }

    await harness.advance(SIMULATION_END_MS - harness.elapsed())
    harness.logTrace()

    expect(harness.clients.length).toBe(4)
    expect(generation).toBe(4)
    expect(harness.sessionCalls.length).toBe(4)
    expect(harness.transcriptEvents.map((event) => event.text)).toEqual([
      'L-final-1',
      'L-final-2',
      'L-final-3',
      'L-final-4',
    ])
    expect(harness.recycleScheduleRows().map((event) => event.delayMs)).toEqual(
      [240_000, 240_000, 240_000, 240_000],
    )
    expect(harness.lastClient()?.sentAudio.map(readAudioMarker)).toEqual([104])
    expect(harness.elapsed()).toBe(SIMULATION_END_MS)
  })

  it('1b normal renewal — per-bootstrap TTL branch schedules a 60-second renewal through 12:30', async () => {
    const harness = createHarness({
      caseId: '1b',
      bootstrap: (call) =>
        Promise.resolve(sonioxConfig(`ttl-${call}`, Date.now() + 70_000)),
    })
    await harness.start()
    harness.lastClient()?.becomeReady()
    harness.sendMarker(1)
    harness.lastClient()?.emitTranscript('L-final-1')

    let generation = 1
    for (;;) {
      const delay = harness.lastRecycleDelayMs()
      if (delay === null || harness.elapsed() + delay > SIMULATION_END_MS) {
        break
      }
      await recycleAt(harness, harness.elapsed() + delay)
      generation += 1
      const client = harness.lastClient()
      const marker = 300 + generation
      client?.becomeReady()
      harness.sendMarker(marker)
      client?.emitTranscript(`L-final-${generation}`)
      expect(client?.sentAudio.map(readAudioMarker)).toEqual([marker])
    }

    await harness.advance(SIMULATION_END_MS - harness.elapsed())
    harness.logTrace()

    expect(harness.clients.length).toBe(13)
    expect(harness.sessionCalls.length).toBe(13)
    expect(harness.transcriptEvents.map((event) => event.text)).toEqual(
      Array.from({ length: 13 }, (_, index) => `L-final-${index + 1}`),
    )
    const schedules = harness.recycleScheduleRows()
    expect(schedules.map((event) => event.delayMs)).toEqual(
      Array.from({ length: 13 }, () => 60_000),
    )
    expect(schedules.map((event) => event.ttlMs)).toEqual(
      Array.from({ length: 13 }, () => 70_000),
    )
    expect(harness.lastClient()?.sentAudio.map(readAudioMarker)).toEqual([313])
    expect(harness.elapsed()).toBe(SIMULATION_END_MS)
  })

  it('1c renewal bootstrap transient failure — the retry path recovers without killing the session', async () => {
    const harness = createHarness({
      caseId: '1c',
      reconnectPolicy: {
        maxAttempts: 6,
        baseDelayMs: 500,
        maxDelayMs: 15_000,
        jitterRatio: 0,
      },
      bootstrap: (call) =>
        call === 2
          ? Promise.reject(new Error('synthetic token refresh failure'))
          : Promise.resolve(sonioxConfig(`renewal-${call}`, null)),
    })
    await harness.start()
    harness.lastClient()?.becomeReady()
    harness.sendMarker(1)

    await harness.advance(240_000)
    await harness.flush()
    expect(harness.recoveryEvents.at(-1)?.state).toBe('reconnecting')
    expect(harness.recoveryEvents.at(-1)?.attempt).toBe(1)
    expect(harness.clients.length).toBe(1)

    await harness.advance(500)
    await harness.flush()
    expect(harness.sessionCalls.length).toBe(3)
    expect(harness.clients.length).toBe(2)
    const replacement = harness.lastClient()
    replacement?.becomeReady()
    harness.sendMarker(2)
    replacement?.emitTranscript('L-final-1c-2')

    await harness.advance(240_000)
    await harness.flush()
    harness.logTrace()

    expect(harness.sessionCalls.length).toBe(4)
    expect(harness.clients.length).toBe(3)
    expect(harness.errorEvents).toEqual([])
    expect(replacement?.sentAudio.map(readAudioMarker)).toEqual([2])
    expect(harness.transcriptEvents.map((event) => event.text)).toEqual([
      'L-final-1c-2',
    ])
  })

  it('1d renewal bootstrap repeated failure — bounded retry window ends in a terminal error about 4m30s in', async () => {
    const harness = createHarness({
      caseId: '1d',
      reconnectPolicy: {
        maxAttempts: 6,
        baseDelayMs: 500,
        maxDelayMs: 15_000,
        jitterRatio: 0,
      },
      bootstrap: (call) =>
        call === 1
          ? Promise.resolve(sonioxConfig('initial', null))
          : Promise.reject(new Error('synthetic renewal bootstrap failure')),
    })
    await harness.start()
    harness.lastClient()?.becomeReady()
    harness.sendMarker(1)

    await harness.advance(240_000)
    await harness.flush()
    expect(harness.recoveryEvents.at(-1)?.state).toBe('reconnecting')

    await harness.advance(30_500)
    await harness.flush()
    await harness.advance(1_000)
    await harness.flush()
    harness.logTrace()

    expect(harness.elapsed()).toBe(271_500)
    expect(harness.sessionCalls.length).toBe(8)
    expect(harness.clients.length).toBe(1)
    expect(harness.errorEvents).toHaveLength(1)
    expect(harness.recoveryEvents.at(-1)?.state).toBe('failed')
    expect(harness.recoveryEvents.at(-1)?.attempt).toBe(7)
    expect(
      harness.recoveryEvents.filter((event) => event.state === 'reconnecting'),
    ).toHaveLength(6)
    const failureElapsed = harness.errorEvents[0]?.elapsedMs ?? 0
    expect(failureElapsed).toBe(270_500)
  })

  it('2a replacement gap — queued markers flush after ready; a created-but-not-ready client accepts audio directly', async () => {
    const replacement = createDeferred<RuntimeSttConfig>()
    const harness = createHarness({
      caseId: '2a',
      bootstrap: (call) =>
        call === 1
          ? Promise.resolve(sonioxConfig('initial', null))
          : replacement.promise,
    })
    await harness.start()
    harness.lastClient()?.becomeReady()
    harness.sendMarker(1)

    const scheduleStartMs = harness.elapsed()
    const delay = harness.lastRecycleDelayMs()
    expect(delay).toBe(240_000)
    await harness.advance(239_999)
    expect(harness.sessionCalls.length).toBe(1)
    await harness.advance(1)
    await harness.flush()

    expect(harness.sessionCalls.length).toBe(2)
    expect(harness.clients.length).toBe(1)
    expect(harness.elapsed()).toBe(scheduleStartMs + 240_000)

    harness.sendMarker(201)
    harness.sendMarker(202)
    expect(harness.clients.length).toBe(1)

    replacement.resolve(sonioxConfig('replacement', null))
    await harness.flush()
    expect(harness.clients.length).toBe(2)
    const replacementClient = harness.lastClient()
    expect(replacementClient?.ready).toBe(false)

    harness.sendMarker(203)
    const beforeReady = replacementClient?.sentAudio.map(readAudioMarker) ?? []
    replacementClient?.becomeReady()
    await harness.flush()
    const afterReady = replacementClient?.sentAudio.map(readAudioMarker) ?? []

    harness.logTrace()

    expect(beforeReady).toEqual([203])
    expect(afterReady).toEqual([203, 201, 202])
    expect(new Set(afterReady)).toEqual(new Set([201, 202, 203]))
    expect(harness.errorEvents).toEqual([])
    expect(harness.sessionCalls.length).toBe(2)
  })

  it('2b pending queue cap — 257 chunks drop the oldest and remain role-local', async () => {
    const learner = createHarness({
      caseId: '2b-learner',
      role: 'learner',
    })
    const teacher = createHarness({
      caseId: '2b-teacher',
      role: 'teacher',
    })

    await learner.start()
    learner.lastClient()?.becomeReady()
    learner.sendMarker(1)

    await teacher.start()
    teacher.lastClient()?.becomeReady()
    teacher.sendMarker(5_000)

    learner.lastClient()?.emitClose({
      code: 1011,
      reason: 'temporary-transport-close',
      wasClean: false,
    })
    await learner.flush()
    expect(learner.recoveryEvents.at(-1)?.state).toBe('reconnecting')
    expect(learner.recoveryEvents.at(-1)?.attempt).toBe(1)

    for (let marker = 0; marker < 257; marker += 1) {
      learner.sendMarker(marker)
    }
    teacher.sendMarker(5_001)

    await learner.advance(10)
    await learner.flush()
    expect(learner.sessionCalls.length).toBe(2)

    const replacement = learner.lastClient()
    replacement?.becomeReady()
    await learner.flush()

    const learnerMarkers = replacement?.sentAudio.map(readAudioMarker) ?? []
    const teacherMarkers =
      teacher.lastClient()?.sentAudio.map(readAudioMarker) ?? []

    learner.logTrace()
    teacher.logTrace()

    expect(learnerMarkers.length).toBe(256)
    expect(learnerMarkers[0]).toBe(1)
    expect(learnerMarkers.at(-1)).toBe(256)
    expect(learnerMarkers).not.toContain(0)
    expect(teacherMarkers).toEqual([5_000, 5_001])
    expect(teacher.clients.length).toBe(1)
    expect(learner.clients.length).toBe(2)
  })

  it('2c created-but-not-ready client with real-client buffering — coordinator and client queues preserve order', async () => {
    const replacement = createDeferred<RuntimeSttConfig>()
    const harness = createHarness({
      caseId: '2c',
      clientBuffersUntilReady: true,
      bootstrap: (call) =>
        call === 1
          ? Promise.resolve(sonioxConfig('initial', null))
          : replacement.promise,
    })
    await harness.start()
    harness.lastClient()?.becomeReady()
    harness.sendMarker(1)

    await harness.advance(240_000)
    await harness.flush()
    expect(harness.sessionCalls.length).toBe(2)
    expect(harness.clients.length).toBe(1)

    harness.sendMarker(201)
    harness.sendMarker(202)
    replacement.resolve(sonioxConfig('replacement', null))
    await harness.flush()
    expect(harness.clients.length).toBe(2)
    harness.sendMarker(203)
    const replacementClient = harness.lastClient()
    expect(replacementClient?.clientPending.map(readAudioMarker)).toEqual([203])

    replacementClient?.becomeReady()
    await harness.flush()
    harness.logTrace()

    expect(replacementClient?.sentAudio.map(readAudioMarker)).toEqual([
      201, 202, 203,
    ])
    expect(replacementClient?.clientPending).toEqual([])
    expect(harness.errorEvents).toEqual([])
  })

  it('3a stale old-client close — desired isolation of active context (diagnostic oracle)', async () => {
    const harness = createHarness({ caseId: '3a' })
    await harness.start()
    harness.lastClient()?.becomeReady()
    await harness.advance(240_000)
    await harness.flush()
    expect(harness.clients.length).toBe(2)
    harness.lastClient()?.becomeReady()

    const oldClient = harness.clients[0]
    expect(oldClient).toBeDefined()
    const readyBefore = harness.recorderStartCount()
    const errorsBefore = harness.errorEvents.length
    const callsBefore = harness.sessionCalls.length

    oldClient.emitClose({
      code: 1006,
      reason: 'stale-old-client-close',
      wasClean: false,
    })
    await harness.flush()
    harness.logTrace()

    expect.soft(harness.contextRef.current.close).toBeNull()
    expect.soft(harness.recorderStartCount()).toBe(readyBefore)
    expect.soft(harness.errorEvents.length).toBe(errorsBefore)
    expect.soft(harness.sessionCalls.length).toBe(callsBefore)
  })

  it('3b stale old-client error — desired isolation of active context', async () => {
    const harness = createHarness({ caseId: '3b' })
    await harness.start()
    harness.lastClient()?.becomeReady()
    await harness.advance(240_000)
    await harness.flush()
    expect(harness.clients.length).toBe(2)
    harness.lastClient()?.becomeReady()

    const readyBefore = harness.recorderStartCount()
    const errorsBefore = harness.errorEvents.length
    const callsBefore = harness.sessionCalls.length
    const contextBefore = harness.contextRef.current

    harness.clients[0]?.emitError(new Error('stale-old-client-error'))
    await harness.flush()
    harness.logTrace()

    expect(harness.contextRef.current).toBe(contextBefore)
    expect(harness.recorderStartCount()).toBe(readyBefore)
    expect(harness.errorEvents.length).toBe(errorsBefore)
    expect(harness.sessionCalls.length).toBe(callsBefore)
  })

  it('3c stale old-client ready — desired isolation of active generation/readiness (diagnostic oracle)', async () => {
    const harness = createHarness({ caseId: '3c' })
    await harness.start()
    harness.lastClient()?.becomeReady()
    await harness.advance(240_000)
    await harness.flush()
    expect(harness.clients.length).toBe(2)
    harness.lastClient()?.becomeReady()

    const readyBefore = harness.recorderStartCount()
    const generationBefore = harness.clients.length
    const callsBefore = harness.sessionCalls.length

    harness.clients[0]?.emitStatus('ready')
    await harness.flush()
    harness.logTrace()

    expect.soft(harness.recorderStartCount()).toBe(readyBefore)
    expect.soft(harness.clients.length).toBe(generationBefore)
    expect.soft(harness.sessionCalls.length).toBe(callsBefore)
    expect
      .soft(harness.contextRef.current.config?.url)
      .toBe('wss://stt.example.test/initial')
  })

  it('3d stale old-client transcript — desired isolation of transcript identity (diagnostic oracle)', async () => {
    const harness = createHarness({ caseId: '3d' })
    await harness.start()
    harness.lastClient()?.becomeReady()
    await harness.advance(240_000)
    await harness.flush()
    expect(harness.clients.length).toBe(2)
    harness.lastClient()?.becomeReady()
    harness.sendMarker(77)
    harness.lastClient()?.emitTranscript('CURRENT-TRANSCRIPT')

    const transcriptsBefore = harness.transcriptEvents.map(
      (event) => event.text,
    )

    harness.clients[0]?.emitTranscript('STALE-OLD-CLIENT-TRANSCRIPT')
    await harness.flush()
    harness.logTrace()

    expect
      .soft(harness.transcriptEvents.map((event) => event.text))
      .toEqual(transcriptsBefore)
  })

  it('3e synchronous close during replacement — stale callback is ignored and replacement stays usable', async () => {
    const harness = createHarness({ caseId: '3e', closeBehavior: 'sync-close' })
    await harness.start()
    harness.lastClient()?.becomeReady()
    harness.sendMarker(1)

    await harness.advance(240_000)
    await harness.flush()
    expect(harness.clients.length).toBe(2)
    expect(harness.sessionCalls.length).toBe(2)

    const replacement = harness.lastClient()
    replacement?.becomeReady()
    harness.sendMarker(2)
    await harness.flush()
    harness.logTrace()

    expect(harness.errorEvents).toEqual([])
    expect(harness.contextRef.current.close).toBeNull()
    expect(replacement?.sentAudio.map(readAudioMarker)).toEqual([2])
    expect(harness.sessionCalls.length).toBe(2)
  })

  it('4a dual-role simultaneous renewals — learner and teacher pipelines do not cross', async () => {
    const learner = createHarness({ caseId: '4a-learner', role: 'learner' })
    const teacher = createHarness({ caseId: '4a-teacher', role: 'teacher' })

    await learner.start()
    learner.lastClient()?.becomeReady()
    learner.sendMarker(11)
    learner.lastClient()?.emitTranscript('LEARNER-T1')

    await teacher.start()
    teacher.lastClient()?.becomeReady()
    teacher.sendMarker(91)
    teacher.lastClient()?.emitTranscript('TEACHER-T1')

    expect(learner.contextRef.current.config?.url).toBe(
      'wss://stt.example.test/initial',
    )
    expect(teacher.contextRef.current.config?.url).toBe(
      'wss://stt.example.test/initial',
    )

    await learner.advance(240_000)
    await learner.flush()
    await teacher.flush()
    expect(learner.clients.length).toBe(2)
    expect(teacher.clients.length).toBe(2)

    learner.lastClient()?.becomeReady()
    teacher.lastClient()?.becomeReady()
    learner.sendMarker(12)
    teacher.sendMarker(92)
    learner.lastClient()?.emitTranscript('LEARNER-T2')
    teacher.lastClient()?.emitTranscript('TEACHER-T2')
    await learner.flush()
    await teacher.flush()

    learner.logTrace()
    teacher.logTrace()

    expect(learner.lastClient()?.sentAudio.map(readAudioMarker)).toEqual([12])
    expect(teacher.lastClient()?.sentAudio.map(readAudioMarker)).toEqual([92])
    expect(learner.transcriptEvents.map((event) => event.text)).toEqual([
      'LEARNER-T1',
      'LEARNER-T2',
    ])
    expect(teacher.transcriptEvents.map((event) => event.text)).toEqual([
      'TEACHER-T1',
      'TEACHER-T2',
    ])
    expect(learner.clients.length).toBe(2)
    expect(teacher.clients.length).toBe(2)
  })

  it('4b dual-role staggered start — one role held in bootstrap does not stall or leak into the other', async () => {
    const learnerReplacement = createDeferred<RuntimeSttConfig>()
    const learner = createHarness({
      caseId: '4b-learner',
      role: 'learner',
      bootstrap: (call) =>
        call === 1
          ? Promise.resolve(sonioxConfig('learner-initial', null))
          : learnerReplacement.promise,
    })
    const teacher = createHarness({
      caseId: '4b-teacher',
      role: 'teacher',
      bootstrap: () => Promise.resolve(sonioxConfig('teacher-initial', null)),
    })

    await learner.start()
    learner.lastClient()?.becomeReady()
    learner.sendMarker(21)
    learner.lastClient()?.emitTranscript('LEARNER-T1')

    await learner.advance(30_000)
    await teacher.start()
    teacher.lastClient()?.becomeReady()
    teacher.sendMarker(81)
    teacher.lastClient()?.emitTranscript('TEACHER-T1')

    await learner.advance(210_000)
    await learner.flush()
    expect(learner.sessionCalls.length).toBe(2)
    expect(learner.clients.length).toBe(1)

    teacher.sendMarker(82)
    teacher.lastClient()?.emitTranscript('TEACHER-T2')
    await teacher.flush()
    expect(teacher.lastClient()?.sentAudio.map(readAudioMarker)).toEqual([
      81, 82,
    ])

    await teacher.advance(30_000)
    await teacher.flush()
    expect(teacher.sessionCalls.length).toBe(2)
    expect(teacher.clients.length).toBe(2)
    teacher.lastClient()?.becomeReady()
    teacher.sendMarker(83)
    teacher.lastClient()?.emitTranscript('TEACHER-T3')

    learner.sendMarker(22)
    expect(learner.clients.length).toBe(1)

    learnerReplacement.resolve(sonioxConfig('learner-replacement', null))
    await learner.flush()
    expect(learner.clients.length).toBe(2)
    learner.lastClient()?.becomeReady()
    learner.sendMarker(23)
    learner.lastClient()?.emitTranscript('LEARNER-T2')
    await learner.flush()
    await teacher.flush()

    learner.logTrace()
    teacher.logTrace()

    expect(learner.lastClient()?.sentAudio.map(readAudioMarker)).toEqual([
      22, 23,
    ])
    expect(teacher.lastClient()?.sentAudio.map(readAudioMarker)).toEqual([83])
    expect(learner.transcriptEvents.map((event) => event.text)).toEqual([
      'LEARNER-T1',
      'LEARNER-T2',
    ])
    expect(teacher.transcriptEvents.map((event) => event.text)).toEqual([
      'TEACHER-T1',
      'TEACHER-T2',
      'TEACHER-T3',
    ])
    expect(learner.contextRef.current.config?.url).toBe(
      'wss://stt.example.test/learner-replacement',
    )
    expect(teacher.contextRef.current.config?.url).toBe(
      'wss://stt.example.test/teacher-initial',
    )
  })

  it('5a stop during pending bootstrap — no client, no capture, no reconnect', async () => {
    const bootstrap = createDeferred<RuntimeSttConfig>()
    const harness = createHarness({
      caseId: '5a',
      bootstrap: () => bootstrap.promise,
    })

    const startPromise = harness.coordinator.startStt({
      sessionId: SESSION_ID,
      sampleRate: 16000,
    })
    await harness.flush()
    expect(harness.sessionCalls.length).toBe(1)
    harness.stop()
    bootstrap.resolve(sonioxConfig('late-bootstrap', null))
    await startPromise
    await harness.flush()
    await harness.advance(1_000)
    await harness.flush()
    harness.logTrace()

    expect(harness.clients.length).toBe(0)
    expect(harness.sessionCalls.length).toBe(1)
    expect(harness.recorderStartCount()).toBe(0)
    expect(harness.errorEvents).toEqual([])
    expect(harness.contextRef.current).toEqual({ config: null, close: null })
  })

  it('5b stop after ready — no post-stop renewal, capture, or audio delivery', async () => {
    const harness = createHarness({ caseId: '5b' })
    await harness.start()
    harness.lastClient()?.becomeReady()
    harness.sendMarker(7)
    expect(harness.lastClient()?.sentAudio.map(readAudioMarker)).toEqual([7])

    harness.stop()
    const sentBefore = harness.lastClient()?.sentAudio.length ?? 0
    await harness.advance(300_000)
    await harness.flush()
    harness.sendMarker(8)
    await harness.flush()
    harness.logTrace()

    expect(harness.sessionCalls.length).toBe(1)
    expect(harness.clients.length).toBe(1)
    expect(harness.recorderStartCount()).toBe(1)
    expect(harness.lastClient()?.sentAudio.length).toBe(sentBefore)
    expect(harness.contextRef.current).toEqual({ config: null, close: null })
    expect(
      harness.recoveryEvents.filter((event) => event.state !== 'stable'),
    ).toEqual([])
  })

  it('5c active-session change — stale recycle and stale bootstrap produce no replacement', async () => {
    const first = createHarness({ caseId: '5c-recycle' })
    await first.start()
    first.lastClient()?.becomeReady()
    first.setActiveSessionId(() => OTHER_SESSION_ID)
    await first.advance(240_000)
    await first.flush()
    first.logTrace()

    expect(first.sessionCalls.length).toBe(1)
    expect(first.clients.length).toBe(1)

    const heldBootstrap = createDeferred<RuntimeSttConfig>()
    const second = createHarness({
      caseId: '5c-bootstrap',
      bootstrap: (call) =>
        call === 1
          ? Promise.resolve(sonioxConfig('initial-b', null))
          : heldBootstrap.promise,
    })
    await second.start()
    second.lastClient()?.becomeReady()
    await second.advance(240_000)
    await second.flush()
    expect(second.sessionCalls.length).toBe(2)
    expect(second.clients.length).toBe(1)
    second.setActiveSessionId(() => OTHER_SESSION_ID)
    heldBootstrap.resolve(sonioxConfig('late-stale', null))
    await second.flush()
    await second.advance(1_000)
    await second.flush()
    second.logTrace()

    expect(second.sessionCalls.length).toBe(2)
    expect(second.clients.length).toBe(1)
  })

  it('5d retryable close then nonretryable bootstrap — labelled expected terminal failure', async () => {
    const configMissing = Object.assign(new Error('missing stt config'), {
      code: 'STT_CONFIG_MISSING',
    })
    const harness = createHarness({
      caseId: '5d',
      bootstrap: (call) =>
        call === 1
          ? Promise.resolve(sonioxConfig('initial', null))
          : Promise.reject(configMissing),
    })
    await harness.start()
    harness.lastClient()?.becomeReady()
    harness.lastClient()?.emitClose({
      code: 1011,
      reason: 'retryable-close',
      wasClean: false,
    })
    await harness.flush()
    expect(harness.recoveryEvents.at(-1)?.state).toBe('reconnecting')

    await harness.advance(10)
    await harness.flush()
    await harness.advance(1_000)
    await harness.flush()
    harness.logTrace()

    const states = harness.recoveryEvents.map((event) => event.state)
    expect(states).toEqual(['reconnecting', 'failed'])
    expect(harness.sessionCalls.length).toBe(2)
    expect(harness.clients.length).toBe(1)
    expect(harness.errorEvents).toHaveLength(1)
    expect(harness.errorEvents[0]?.message).toContain('missing stt config')
    expect(harness.recorderStartCount()).toBe(1)
  })
})
