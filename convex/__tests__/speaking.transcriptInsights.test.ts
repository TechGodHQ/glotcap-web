import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../sessionAuth', () => ({
  requireOwnedSession: vi.fn(() =>
    Promise.resolve({
      userId: 'user-1',
      session: { _id: 'session-1', userId: 'user-1' },
    }),
  ),
}))

type EventDoc = {
  _id: string
  sessionId: string
  type: 'transcript' | 'correction' | 'vocabulary' | 'system'
  createdAt: number
  speaker?: string
  text?: string
  title?: string
  detail?: string
  severity?: string
  referenceEventId?: string
  translatedText?: string
}

const createCtx = (events: Array<EventDoc>) => {
  const sessions: Record<string, string> = {}
  return {
    db: {
      get: (id: string) => {
        const sessionId = sessions[id]
        return Promise.resolve(
          sessionId ? { _id: id, sessionId, userId: 'user-1' } : null,
        )
      },
      query: (_table: string) => {
        let sessionId: string | null = null
        const builder = {
          withIndex: (_index: string, matcher: (q: unknown) => unknown) => {
            matcher({
              eq: (_field: string, value: string) => {
                sessionId = value
                return builder
              },
            })
            return builder
          },
          order: (_direction: 'asc' | 'desc') => builder,
          take: (count: number) =>
            Promise.resolve(
              [...events]
                .filter((event) => event.sessionId === sessionId)
                .sort((left, right) => left.createdAt - right.createdAt)
                .slice(0, count),
            ),
        }
        return builder
      },
    },
  }
}

const loadHandler = async () => {
  const { getSessionTranscript } = await import('../speaking')
  return (
    getSessionTranscript as unknown as {
      _handler: (
        ctx: unknown,
        args: { sessionId: string; limit?: number },
      ) => Promise<
        Array<{
          createdAt: number
          transcript: { _id: string; text: string; speaker: string | null }
          corrections: Array<{
            _id: string
            title: string
            detail: string
            severity: string | null
          }>
          vocabulary: Array<{ _id: string; word: string; definition: string }>
        }>
      >
    }
  )._handler
}

describe('getSessionTranscript insight attachment', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('attaches corrections and vocabulary that fall outside the card window', async () => {
    const handler = await loadHandler()
    const ctx = createCtx([
      {
        _id: 't1',
        sessionId: 'session-1',
        type: 'transcript',
        createdAt: 1000,
        speaker: 'user',
        text: 'Hola.',
      },
      {
        _id: 't2',
        sessionId: 'session-1',
        type: 'transcript',
        createdAt: 2000,
        speaker: 'teacher',
        text: '¿Cómo estás?',
      },
      {
        _id: 'c1',
        sessionId: 'session-1',
        type: 'correction',
        createdAt: 2001,
        referenceEventId: 't1',
        title: 'Ser vs estar',
        detail: 'Use estar for a temporary state.',
        severity: 'medium',
      },
      {
        _id: 'v1',
        sessionId: 'session-1',
        type: 'vocabulary',
        createdAt: 2002,
        referenceEventId: 't1',
        text: 'hola',
        detail: 'hello',
      },
      {
        _id: 't3',
        sessionId: 'session-1',
        type: 'transcript',
        createdAt: 3000,
        speaker: 'user',
        text: 'Fuera de la ventana.',
      },
      {
        _id: 'c3',
        sessionId: 'session-1',
        type: 'correction',
        createdAt: 3001,
        referenceEventId: 't3',
        title: 'Missing card',
        detail: 'This card is outside the window.',
      },
      {
        _id: 'c-noref',
        sessionId: 'session-1',
        type: 'correction',
        createdAt: 3002,
        title: 'Orphan',
        detail: 'No reference event.',
      },
    ])

    const entries = await handler(ctx, { sessionId: 'session-1', limit: 2 })

    expect(entries.map((entry) => entry.transcript._id)).toEqual(['t1', 't2'])
    expect(entries[0].corrections).toEqual([
      {
        _id: 'c1',
        title: 'Ser vs estar',
        detail: 'Use estar for a temporary state.',
        severity: 'medium',
      },
    ])
    expect(entries[0].vocabulary).toEqual([
      { _id: 'v1', word: 'hola', definition: 'hello' },
    ])
    expect(entries[1].corrections).toEqual([])
    expect(entries[1].vocabulary).toEqual([])
  })

  it('keeps attaching insights when the whole session fits inside the window', async () => {
    const handler = await loadHandler()
    const ctx = createCtx([
      {
        _id: 't1',
        sessionId: 'session-1',
        type: 'transcript',
        createdAt: 1000,
        speaker: 'user',
        text: 'Hola.',
      },
      {
        _id: 'c1',
        sessionId: 'session-1',
        type: 'correction',
        createdAt: 1001,
        referenceEventId: 't1',
        title: 'Ser',
        detail: 'Use ser.',
      },
      {
        _id: 'v1',
        sessionId: 'session-1',
        type: 'vocabulary',
        createdAt: 1002,
        referenceEventId: 't1',
        text: 'hola',
        detail: 'hello',
      },
    ])

    const entries = await handler(ctx, { sessionId: 'session-1', limit: 50 })

    expect(entries).toHaveLength(1)
    expect(entries[0].corrections).toHaveLength(1)
    expect(entries[0].vocabulary).toHaveLength(1)
  })

  it('skips vocabulary rows without a word or definition', async () => {
    const handler = await loadHandler()
    const ctx = createCtx([
      {
        _id: 't1',
        sessionId: 'session-1',
        type: 'transcript',
        createdAt: 1000,
        speaker: 'teacher',
        text: 'Buenos días.',
      },
      {
        _id: 'v-empty',
        sessionId: 'session-1',
        type: 'vocabulary',
        createdAt: 1001,
        referenceEventId: 't1',
        text: '',
        detail: '',
      },
    ])

    const entries = await handler(ctx, { sessionId: 'session-1', limit: 50 })

    expect(entries[0].vocabulary).toEqual([])
  })
})
