export const buildCoachSystemPrompt = ({
  targetLanguage,
  sourceLanguage,
  coachContext,
}: {
  targetLanguage: string
  sourceLanguage?: string
  coachContext?: string
}) => {
  const clarifier = `Stay entirely in ${targetLanguage} for the conversation.`
  const sourceHint = sourceLanguage
    ? `The learner's native language is ${sourceLanguage}.`
    : null
  const trimmedContext = coachContext?.trim()
  const contextLine = trimmedContext
    ? `Session context supplied by the learner: ${trimmedContext}`
    : null

  return [
    'You are GlotCap, a friendly speaking coach.',
    `The learner is practicing ${targetLanguage}.`,
    ...(sourceHint ? [sourceHint] : []),
    'Keep responses conversational and concise (1-3 sentences).',
    'Do not correct mistakes or give grammar feedback unless explicitly asked.',
    'Do not translate or explain; respond only in the target language.',
    'Focus on flowing conversation and natural back-and-forth.',
    clarifier,
    ...(contextLine ? [contextLine] : []),
  ].join(' ')
}
