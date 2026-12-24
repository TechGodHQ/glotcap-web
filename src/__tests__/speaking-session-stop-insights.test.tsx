import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Id } from '../../convex/_generated/dataModel'
import { useSpeakingSession } from '@/lib/speaking-session'

const requestCorrectionsSpy = vi.hoisted(() => vi.fn())
const requestVocabularySpy = vi.hoisted(() => vi.fn())
const sttPipelineArgs = vi.hoisted(() => [] as Array<Record<string, unknown>>)
const transcriptUpserts = vi.hoisted(() => [] as Array<Record<string, unknown>>)
const actionCalls = vi.hoisted(() => [] as Array<Record<string, unknown>>)
const eventSequence = vi.hoisted(() => ({ value: 0 }))
const coachResponseGapMs = vi.hoisted(() => ({ value: 5000 }))

const flushMicrotasks = async () => {
  for (let i = 0; i < 12; i += 1) {
    await Promise.resolve()
  }
}

vi.mock('convex/react', () => ({
  useAction: () =>
    vi.fn((args: Record<string, unknown>) => {
      actionCalls.push(args)
      return Promise.resolve({})
    }),
  useMutation: () =>
    vi.fn((args: Record<string, unknown>) => {
      if ('speaker' in args) {
        transcriptUpserts.push(args)
        if (typeof args.eventId === 'string') {
          return Promise.resolve({ eventId: args.eventId })
        }
        eventSequence.value += 1
        return Promise.resolve({ eventId: `event_${eventSequence.value}` })
      }
      return Promise.resolve({})
    }),
  useQuery: () => undefined,
}))

vi.mock('ts-common/logging/latency-batcher', () => ({
  createLatencyTelemetryBatcher: () => ({
    emit: vi.fn(),
    dispose: vi.fn(),
  }),
}))

vi.mock('@/lib/speaking-session-audio-support', () => ({
  useAudioSupport: () => ({
    micPermission: 'granted',
    isSupported: true,
    detectAudioSupport: vi.fn(() => true),
    setMicPermission: vi.fn(),
    setSupportStatus: vi.fn(),
  }),
}))

vi.mock('@/lib/speaking-session-coach-playback', () => ({
  useCoachPlayback: () => ({
    initPlayback: vi.fn(),
    haltPlayback: vi.fn(),
    interruptPlayback: vi.fn(),
    resetPlayback: vi.fn(),
    isPlaying: vi.fn(() => false),
    speakCoachText: vi.fn(),
  }),
}))

vi.mock('@/lib/speaking-session-config', () => ({
  getCoachInterruptionHoldMs: () => 0,
  getCoachResponseGapMs: () => coachResponseGapMs.value,
}))

vi.mock('@/lib/speaking-session-corrections', () => ({
  useCorrectionsPipeline: () => ({
    requestCorrections: requestCorrectionsSpy,
  }),
}))

vi.mock('@/lib/speaking-session-vocabulary', () => ({
  useVocabularyPipeline: () => ({
    requestVocabulary: requestVocabularySpy,
  }),
}))

vi.mock('@/lib/speaking-session-lifecycle', () => ({
  useSessionLifecycle: (params: {
    sessionIdRef: { current: Id<'speakingSessions'> | null }
    setStatus: (status: string) => void
    stopMedia: () => void
    onBeforeStop?: () => Promise<void>
  }) => {
    const start = vi.fn(() => {
      params.sessionIdRef.current = 'session_test' as Id<'speakingSessions'>
      params.setStatus('active')
      return Promise.resolve()
    })
    // Mirrors the real stop ordering: flush the open turn while the session id
    // is still bound, then tear the media down.
    const stop = vi.fn(async () => {
      await params.onBeforeStop?.()
      params.stopMedia()
    })
    const reset = vi.fn(() => {})
    return { start, stop, reset }
  },
}))

vi.mock('@/lib/speaking-session-turn-coordinator', () => ({
  useTurnCoordinator: () => ({
    getTurnId: vi.fn(() => 'turn_1'),
    markActive: vi.fn(),
    markFinalized: vi.fn(),
    invalidateTurn: vi.fn(() => 'turn_2'),
    advanceTurn: vi.fn(() => 'turn_2'),
    reset: vi.fn(),
    isFinalized: vi.fn(() => true),
  }),
}))

vi.mock('@/lib/speaking-session-usage', () => ({
  useUsageTracker: () => ({
    queueUsage: vi.fn(),
    reset: vi.fn(),
  }),
}))

vi.mock('@/lib/speaking-session-stt', () => ({
  useSttPipeline: (args: Record<string, unknown>) => {
    sttPipelineArgs.push(args)
    return {
      startStt: vi.fn(async () => {}),
      stopStt: vi.fn(),
      sendAudio: vi.fn(),
      isReady: vi.fn(() => false),
    }
  },
}))

vi.mock('@/lib/speaking-session-single-stream-turn', () => ({
  createSpeakingSessionSingleStreamTurnController: () => ({
    start: vi.fn(() => true),
    cancel: vi.fn(),
    dispose: vi.fn(),
    onSpeechActivity: vi.fn(),
    onFinalTranscript: vi.fn(),
    onTranscriptComplete: vi.fn(),
    setCallbacks: vi.fn(),
  }),
}))

type SttCallbacks = {
  onTranscript: (args: {
    sessionId: Id<'speakingSessions'>
    text: string
  }) => void
  onTranscriptComplete: () => void
}

const renderDualStreamSession = async () => {
  const rendered = renderHook(() =>
    useSpeakingSession({
      mode: 'standard',
      conversationMode: 'dual_stream',
      targetLanguage: 'Spanish',
      sourceLanguage: 'English',
    }),
  )

  await act(async () => {
    await rendered.result.current.start()
  })

  return {
    ...rendered,
    learnerPipeline: sttPipelineArgs[0] as unknown as SttCallbacks,
    teacherPipeline: sttPipelineArgs[1] as unknown as SttCallbacks,
  }
}

describe('dual-stream stop flushes the open turn', () => {
  beforeEach(() => {
    requestCorrectionsSpy.mockReset()
    requestVocabularySpy.mockReset()
    sttPipelineArgs.length = 0
    transcriptUpserts.length = 0
    actionCalls.length = 0
    eventSequence.value = 0
    coachResponseGapMs.value = 5000
  })

  it('analyses the learner card that was still open when the session stopped', async () => {
    const { learnerPipeline, teacherPipeline, result, unmount } =
      await renderDualStreamSession()

    act(() => {
      teacherPipeline.onTranscript({
        sessionId: 'session_test' as Id<'speakingSessions'>,
        text: '¿Cómo estás?',
      })
      learnerPipeline.onTranscript({
        sessionId: 'session_test' as Id<'speakingSessions'>,
        text: 'Muy bien.',
      })
    })

    await act(async () => {
      await flushMicrotasks()
    })

    // The learner speaker change already closed and analysed the teacher card;
    // the learner card is still open because the idle gap has not elapsed.
    const teacherAnalysesBeforeStop = actionCalls.filter(
      (call) => 'excludeText' in call,
    )
    expect(teacherAnalysesBeforeStop).toHaveLength(1)
    expect(teacherAnalysesBeforeStop[0]).toEqual(
      expect.objectContaining({
        sessionId: 'session_test',
        text: '¿Cómo estás?',
        transcriptEventId: 'event_1',
        excludeText: '',
      }),
    )
    expect(requestCorrectionsSpy).not.toHaveBeenCalled()
    expect(requestVocabularySpy).not.toHaveBeenCalled()

    await act(async () => {
      await result.current.stop()
    })

    await act(async () => {
      await flushMicrotasks()
    })

    expect(requestCorrectionsSpy).toHaveBeenCalledTimes(1)
    expect(requestCorrectionsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'session_test',
        text: 'Muy bien.',
        transcriptEventId: 'event_2',
      }),
    )
    expect(requestVocabularySpy).toHaveBeenCalledTimes(1)
    expect(requestVocabularySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'session_test',
        text: 'Muy bien.',
        transcriptEventId: 'event_2',
      }),
    )
    // The already-closed teacher card is not analysed a second time.
    expect(actionCalls.filter((call) => 'excludeText' in call)).toHaveLength(1)

    // A second stop must not analyse the same learner card again.
    await act(async () => {
      await result.current.stop()
    })
    await act(async () => {
      await flushMicrotasks()
    })
    expect(requestCorrectionsSpy).toHaveBeenCalledTimes(1)

    await act(async () => {
      await unmount()
    })
  })

  it('analyses the teacher card that was still open when the session stopped', async () => {
    const { teacherPipeline, result, unmount } = await renderDualStreamSession()

    act(() => {
      teacherPipeline.onTranscript({
        sessionId: 'session_test' as Id<'speakingSessions'>,
        text: '¿Cómo estás?',
      })
    })

    await act(async () => {
      await flushMicrotasks()
    })

    expect(transcriptUpserts).toHaveLength(1)
    expect(actionCalls.filter((call) => 'excludeText' in call)).toHaveLength(0)

    await act(async () => {
      await result.current.stop()
    })

    await act(async () => {
      await flushMicrotasks()
    })

    const teacherAnalyses = actionCalls.filter((call) => 'excludeText' in call)
    expect(teacherAnalyses).toHaveLength(1)
    expect(teacherAnalyses[0]).toEqual(
      expect.objectContaining({
        sessionId: 'session_test',
        text: '¿Cómo estás?',
        transcriptEventId: 'event_1',
        excludeText: '',
      }),
    )

    await act(async () => {
      await unmount()
    })
  })
})
