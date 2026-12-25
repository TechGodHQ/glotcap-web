// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConvexError } from 'convex/values'
import { buildCoachSystemPrompt } from '../coach/prompt'
import { startSession } from '../speaking'

const streamMock = vi.hoisted(() => vi.fn())
const fetchCoachHistoryMock = vi.hoisted(() => vi.fn())
const getAuthUserIdMock = vi.hoisted(() => vi.fn())

vi.mock('ts-common/llm', () => ({
  createLlmClient: () => ({
    stream: (...args: Array<unknown>) => streamMock(...args),
  }),
}))

vi.mock('../_generated/api', () => ({
  api: {},
  components: { persistentTextStreaming: {} },
  internal: {
    speaking: {
      updateStreamEvent: 'internal.speaking.updateStreamEvent',
    },
    vocabulary: {
      analyzeCoachTurn: 'internal.vocabulary.analyzeCoachTurn',
    },
  },
}))

vi.mock('@convex-dev/auth/server', () => ({
  getAuthUserId: (...args: Array<unknown>) => getAuthUserIdMock(...args),
}))

vi.mock('../costs', () => ({
  createCostRuntime: () => ({
    toolUsageCostService: {
      recordLlmStreamCost: vi.fn(() => Promise.resolve(undefined)),
    },
  }),
}))

vi.mock('../coach/history', () => ({
  fetchCoachHistory: (...args: Array<unknown>) =>
    fetchCoachHistoryMock(...args),
}))

const BASELINE_PROMPT = buildCoachSystemPrompt({ targetLanguage: 'en' })

const createStartSessionCtx = () => {
  const inserts: Array<{ table: string; value: Record<string, unknown> }> = []
  const ctx = {
    db: {
      query: (table: string) => {
        if (table === 'demoUsage') {
          return {
            withIndex: () => ({ unique: () => Promise.resolve(null) }),
          }
        }
        throw new Error(`Unexpected table query: ${table}`)
      },
      insert: (table: string, value: Record<string, unknown>) => {
        inserts.push({ table, value })
        return Promise.resolve(`id-${inserts.length}`)
      },
    },
  }
  return { ctx: ctx as any, inserts }
}

const startDemoSession = (ctx: any, coachContext?: string) =>
  (startSession as any)._handler(ctx, {
    mode: 'demo',
    demoId: 'demo-1',
    targetLanguage: 'en',
    limitMs: 0,
    coachContext,
  })

describe('coach context prompt plumbing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('OPENROUTER_COACH_MODEL', 'test-model')
    vi.stubEnv('OPENROUTER_API_KEY', 'test-key')
    getAuthUserIdMock.mockResolvedValue(null)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('keeps the prompt byte-identical for absent, empty and whitespace-only context', () => {
    expect(
      buildCoachSystemPrompt({ targetLanguage: 'en', coachContext: undefined }),
    ).toBe(BASELINE_PROMPT)
    expect(
      buildCoachSystemPrompt({ targetLanguage: 'en', coachContext: '' }),
    ).toBe(BASELINE_PROMPT)
    expect(
      buildCoachSystemPrompt({ targetLanguage: 'en', coachContext: '   ' }),
    ).toBe(BASELINE_PROMPT)
  })

  it('appends exactly one learner-context line for a non-empty context', () => {
    expect(
      buildCoachSystemPrompt({
        targetLanguage: 'en',
        coachContext: '  episode three  ',
      }),
    ).toBe(
      `${BASELINE_PROMPT} Session context supplied by the learner: episode three`,
    )
  })

  it('stores the trimmed coachContext on the speaking session', async () => {
    const { ctx, inserts } = createStartSessionCtx()

    await startDemoSession(ctx, '  episode three  ')

    const sessionInsert = inserts.find(
      (entry) => entry.table === 'speakingSessions',
    )
    expect(sessionInsert?.value.coachContext).toBe('episode three')
  })

  it('leaves coachContext undefined when it is not supplied', async () => {
    const { ctx, inserts } = createStartSessionCtx()

    await startDemoSession(ctx)

    const sessionInsert = inserts.find(
      (entry) => entry.table === 'speakingSessions',
    )
    expect(sessionInsert?.value.coachContext).toBeUndefined()
  })

  it.each(['', '   ', 'a'.repeat(2001)])(
    'rejects an invalid coachContext before any insert',
    async (coachContext) => {
      const { ctx, inserts } = createStartSessionCtx()

      const error = await startDemoSession(ctx, coachContext).catch(
        (err: unknown) => err,
      )

      expect(error).toBeInstanceOf(ConvexError)
      expect((error as ConvexError<{ code: string }>).data).toMatchObject({
        code: 'INVALID_INPUT',
      })
      expect(inserts).toHaveLength(0)
    },
  )

  it('forwards the stored context through runCoachStream into the system prompt', async () => {
    streamMock.mockImplementation(async function* () {
      await Promise.resolve()
      yield 'hola'
    })
    fetchCoachHistoryMock.mockResolvedValueOnce([])

    const { runCoachStream } = await import('../coach/stream')
    const ctx = {
      runMutation: vi.fn(() => Promise.resolve(null)),
      runAction: vi.fn(() => Promise.resolve(null)),
    } as any
    const recordLlmStreamCost = vi.fn(() => Promise.resolve(undefined))

    await runCoachStream(
      {
        ctx,
        sessionId: 'session_1' as any,
        eventId: 'event_1' as any,
        streamId: 'stream_1',
        targetLanguage: 'en',
        coachContext: 'episode three',
        append: vi.fn(() => Promise.resolve(undefined)),
        model: 'test-model',
      },
      { toolUsageCostService: { recordLlmStreamCost } as any },
    )

    expect(streamMock).toHaveBeenCalledTimes(1)
    const request = streamMock.mock.calls[0][0] as {
      messages: Array<{ role: string; content: string }>
    }
    expect(request.messages[0]).toEqual({
      role: 'system',
      content: `${BASELINE_PROMPT} Session context supplied by the learner: episode three`,
    })
  })
})
