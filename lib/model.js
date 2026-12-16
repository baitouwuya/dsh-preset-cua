/** Per-Agent model default for a newly created CUA preset session. */
export const name = 'dsh-preset-cua-model'
export const inject = ['llm', 'sessionProjections']

const VALID_EFFORTS = new Set(['off', 'low', 'medium'])

export function resolveModelConfig(config = {}) {
  const enabled = config.enabled !== false
  const provider = config.provider ?? 'deepseek-official'
  const model = config.model ?? 'deepseek-flash'
  const reasoningEffort = config.reasoningEffort ?? 'low'
  if (typeof provider !== 'string' || provider.length === 0) throw new TypeError('provider must be a non-empty string')
  if (typeof model !== 'string' || model.length === 0) throw new TypeError('model must be a non-empty string')
  if (!VALID_EFFORTS.has(reasoningEffort)) throw new TypeError('reasoningEffort must be off, low, or medium')
  return { enabled, provider, model, reasoningEffort }
}

/** A durable pending choice or previous request belongs to the user/session. */
export function hasExplicitModelChoice(agent, projections) {
  if (agent.session.requestHeader() !== undefined) return true
  const state = projections?.stateOf(agent.session, 'modelSelection')
  return state === undefined || state.pending !== null
}

export function modelSelection(config) {
  return {
    provider: config.provider,
    model: config.model,
    ...(config.reasoningEffort === 'off' ? {} : { reasoningEffort: config.reasoningEffort }),
  }
}

export function apply(ctx, rawConfig = {}) {
  const config = resolveModelConfig(rawConfig)
  if (!config.enabled) return

  ctx.on('agent/created', async ({ agent, source }) => {
    if (source !== 'startup' || hasExplicitModelChoice(agent, ctx.sessionProjections)) return

    try {
      await ctx.llm.resolveModelInfo(config.provider, config.model)
    } catch (error) {
      ctx.logger.warn(`dsh-preset-cua: model ${config.provider}/${config.model} is unavailable; keeping the session route: ${String(error)}`)
      return
    }

    // The availability check yields. Re-read the durable selection before writing
    // so an explicit caller choice made during that check wins.
    if (hasExplicitModelChoice(agent, ctx.sessionProjections)) return
    agent.model.select(modelSelection(config))
  })
}
