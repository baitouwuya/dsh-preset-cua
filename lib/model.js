export const name = 'cua-preset-model'
export const inject = ['agents', 'agentPresets', 'agentDefaultModel', 'llm', 'cuaCopilotSettings']

function followsDefault(ctx, agent) {
  // AgentOptions supports live accessors. Never replace a concrete caller
  // option, even if its value happens to equal today's Desktop default.
  for (const key of ['provider', 'model', 'reasoningEffort']) {
    if (Object.getOwnPropertyDescriptor(agent.options, key)?.value !== undefined) return false
  }
  const current = agent.model.current()
  const defaults = ctx.agentDefaultModel.currentSelection()
  return current === undefined || (current.provider === defaults.provider &&
    current.model === defaults.model && current.reasoningEffort === defaults.reasoningEffort)
}

export function apply(ctx, {
  enabled = true, provider = 'deepseek-official', model = 'deepseek-flash', reasoningEffort = ctx.cuaCopilotSettings?.defaultEffort ?? 'low',
} = {}) {
  if (!enabled) return
  if (!['off', 'low', 'medium'].includes(reasoningEffort)) {
    throw new TypeError('reasoningEffort must be off, low or medium')
  }
  const selection = { provider, model, reasoningEffort }
  ctx.on('agent/created', async ({ agent, source, signal }) => {
    const { session } = agent
    if (source !== 'startup' || session.header.isSeeded || session.header.origin !== undefined ||
        ctx.agentPresets.composedPreset(agent.ctx) !== 'cua' || session.requestHeader() ||
        !followsDefault(ctx, agent)) return

    // current() alone cannot distinguish a recorded choice equal to the host
    // default. An append during validation invalidates this startup snapshot.
    const events = await session.readEvents()
    if (events.some(e => e.type === 'model/selection')) return
    try {
      if (!await ctx.llm.isModelInCatalog(provider, model)) {
        ctx.logger.warn(`CUA default not advertised: ${provider}/${model}`)
        return
      }
      await ctx.llm.resolveCallConfig(selection, signal)
    } catch (error) {
      signal?.throwIfAborted()
      ctx.logger.warn(`CUA default unavailable: ${String(error)}`)
      return
    }
    signal?.throwIfAborted()
    if (events.length !== session.seq || ctx.agentPresets.composedPreset(agent.ctx) !== 'cua' ||
        !followsDefault(ctx, agent)) return
    agent.model.select(selection)
  })
}
