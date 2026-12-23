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
const deferVocabularyAnalyses = vi.hoisted(() => ({ value: false }))
const deferredVocabularyResolvers = vi.hoisted(() => [] as Array<() => void>)

const flushMicrotasks = async () => {
  for (let i = 0; i < 12; i += 1) {
    await Promise.resolve()
  }
}

vi.mock('convex/react', () => ({
  useAction: () =>
    vi.fn((args: Record<string, unknown>) => {
      actionCalls.push(args)
      if (deferVocabularyAnalyses.value && 'excludeText' in args) {
        return new Promise((resolve) => {
          deferredVocabularyResolvers.push(() => resolve({}))
        })
      }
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
  }) => {
    const start = vi.fn(() => {
      params.sessionIdRef.current = 'session_test' as Id<'speakingSessions'>
      params.setStatus('active')
      return Promise.resolve()
    })
    const stop = vi.fn(() => {
      params.stopMedia()
      return Promise.resolve()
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

describe('dual-stream speaker-change transcript ordering', () => {
  beforeEach(() => {
    requestCorrectionsSpy.mockReset()
    requestVocabularySpy.mockReset()
    sttPipelineArgs.length = 0
    transcriptUpserts.length = 0
    actionCalls.length = 0
    eventSequence.value = 0
    coachResponseGapMs.value = 5000
    deferVocabularyAnalyses.value = false
    deferredVocabularyResolvers.length = 0
  })

  it('closes the other speaker card so T, L, T yields three time-ordered cards', async () => {
    const { learnerPipeline, teacherPipeline, unmount } =
      await renderDualStreamSession()

    act(() => {
      teacherPipeline.onTranscript({
        sessionId: 'session_test' as Id<'speakingSessions'>,
        text: '¿Cómo estás?',
      })
      teacherPipeline.onTranscriptComplete()
      learnerPipeline.onTranscript({
        sessionId: 'session_test' as Id<'speakingSessions'>,
        text: 'Muy bien.',
      })
      learnerPipeline.onTranscriptComplete()
      teacherPipeline.onTranscript({
        sessionId: 'session_test' as Id<'speakingSessions'>,
        text: 'Perfecto.',
      })
      teacherPipeline.onTranscriptComplete()
    })

    await act(async () => {
      await flushMicrotasks()
    })

    expect(transcriptUpserts).toHaveLength(3)
    expect(transcriptUpserts.map((upsert) => upsert.speaker)).toEqual([
      'teacher',
      'user',
      'teacher',
    ])
    expect(transcriptUpserts.map((upsert) => upsert.text)).toEqual([
      '¿Cómo estás?',
      'Muy bien.',
      'Perfecto.',
    ])
    for (const upsert of transcriptUpserts) {
      expect(upsert.eventId).toBeUndefined()
    }

    const teacherAnalyses = actionCalls.filter((call) => 'excludeText' in call)
    expect(teacherAnalyses).toHaveLength(1)
    expect(teacherAnalyses[0]).toEqual(
      expect.objectContaining({
        sessionId: 'session_test',
        text: '¿Cómo estás?',
        transcriptEventId: 'event_1',
      }),
    )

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

    await act(async () => {
      await unmount()
    })
  })

  it('keeps consecutive same-speaker finals in one card before the speaker change', async () => {
    const { learnerPipeline, teacherPipeline, unmount } =
      await renderDualStreamSession()

    act(() => {
      teacherPipeline.onTranscript({
        sessionId: 'session_test' as Id<'speakingSessions'>,
        text: 'Primera parte.',
      })
      teacherPipeline.onTranscript({
        sessionId: 'session_test' as Id<'speakingSessions'>,
        text: 'Segunda parte.',
      })
      learnerPipeline.onTranscript({
        sessionId: 'session_test' as Id<'speakingSessions'>,
        text: 'Entendido.',
      })
    })

    await act(async () => {
      await flushMicrotasks()
    })

    expect(transcriptUpserts).toHaveLength(3)
    expect(transcriptUpserts[0]).toEqual(
      expect.objectContaining({
        speaker: 'teacher',
        text: 'Primera parte.',
        eventId: undefined,
      }),
    )
    expect(transcriptUpserts[1]).toEqual(
      expect.objectContaining({
        speaker: 'teacher',
        text: 'Primera parte. Segunda parte.',
        eventId: 'event_1',
      }),
    )
    expect(transcriptUpserts[2]).toEqual(
      expect.objectContaining({
        speaker: 'user',
        text: 'Entendido.',
        eventId: undefined,
      }),
    )

    const teacherAnalyses = actionCalls.filter((call) => 'excludeText' in call)
    expect(teacherAnalyses).toHaveLength(1)
    expect(teacherAnalyses[0]).toEqual(
      expect.objectContaining({
        text: 'Primera parte. Segunda parte.',
        transcriptEventId: 'event_1',
      }),
    )

    await act(async () => {
      await unmount()
    })
  })

  it('analyzes the teacher card once and does not block the learner card when the idle flush and speaker change overlap', async () => {
    coachResponseGapMs.value = 25
    deferVocabularyAnalyses.value = true

    const { learnerPipeline, teacherPipeline, unmount } =
      await renderDualStreamSession()

    act(() => {
      teacherPipeline.onTranscript({
        sessionId: 'session_test' as Id<'speakingSessions'>,
        text: 'Una pregunta.',
      })
      teacherPipeline.onTranscriptComplete()
    })

    // Let the idle-gap timer fire so the flush starts its vocabulary action
    // and leaves it pending.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60))
    })

    const analysesBeforeLearner = actionCalls.filter(
      (call) => 'excludeText' in call,
    )
    expect(analysesBeforeLearner).toHaveLength(1)
    expect(deferredVocabularyResolvers).toHaveLength(1)
    expect(transcriptUpserts).toHaveLength(1)

    // The learner final arrives while the teacher analysis is still pending
    // and must not wait on it.
    act(() => {
      learnerPipeline.onTranscript({
        sessionId: 'session_test' as Id<'speakingSessions'>,
        text: 'Muy bien.',
      })
    })

    await act(async () => {
      await flushMicrotasks()
    })

    const learnerUpserts = transcriptUpserts.filter(
      (upsert) => upsert.speaker === 'user',
    )
    expect(learnerUpserts).toHaveLength(1)
    expect(learnerUpserts[0]).toEqual(
      expect.objectContaining({
        text: 'Muy bien.',
        eventId: undefined,
      }),
    )

    // Resolving the pending analysis must not produce a second analysis of
    // the same teacher card.
    await act(async () => {
      for (const resolve of deferredVocabularyResolvers) {
        resolve()
      }
      await flushMicrotasks()
    })

    const analysesAfterResolve = actionCalls.filter(
      (call) => 'excludeText' in call,
    )
    expect(analysesAfterResolve).toHaveLength(1)
    expect(analysesAfterResolve[0]).toEqual(
      expect.objectContaining({
        sessionId: 'session_test',
        text: 'Una pregunta.',
        transcriptEventId: 'event_1',
      }),
    )

    await act(async () => {
      await unmount()
    })
  })
})
