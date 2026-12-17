import { randomUUID } from 'node:crypto'

export function liveCua(ctx, agent) {
  return !!agent && ctx.agents.get(agent.id) === agent && ctx.agentPresets.composedPreset(agent.ctx) === 'cua'
}

export function paused(ctx, agent) {
  return ctx.get('memoryGuard')?.isPaused(agent.id) === true
}

export function createSessions(ctx, cancelPlan = () => {}) {
  let pinned, creating, selected
  function current() {
    if (!liveCua(ctx, pinned)) pinned = undefined
    return pinned
  }
  function pin(id) {
    selected = id
    const agent = id == null ? undefined : ctx.agents.get(id)
    // Leaving the conversation for the settings page or another app doesn't unpin it.
    if (liveCua(ctx, agent)) pinned = agent
    return current()
  }
  ctx.on('agent/disposed', ({ agent }) => { if (agent === pinned) pinned = undefined })
  // Main-view retention can precede the controller's asynchronous background activation.
  ctx.on('agent/created', ({ agent }) => { if (agent.id === selected) pin(selected) })
  ctx.on('agent-preset/selected', id => {
    if (id === selected) pin(id)
    else if (id === pinned?.id) current()
  })

  async function start(fresh = false) {
    if (creating) return creating
    if (!fresh && current()) return pinned.id
    creating = ctx.sessionController.create({ agentPreset: 'cua' }).then(({ sessionId }) => {
      if (pin(sessionId)?.id !== sessionId) throw new Error('CUA session unavailable after creation')
      return sessionId
    })
    try { return await creating } finally { creating = undefined }
  }
  function target(agent = current()) {
    if (!agent || agent !== current()) throw new Error('Select a live CUA session first')
    if (paused(ctx, agent)) throw new Error('Memory Guard paused this session')
    return agent
  }
  async function send(agent, text, signal, requestId = randomUUID()) {
    signal.throwIfAborted()
    target(agent)
    if (!text.trim()) throw new Error('Empty transcript')
    const running = agent.status === 'running'
    // Enqueue steer while the interrupted step is still settling.
    const settled = running && cancelPlan(agent)
    try {
      return await ctx.sessionController.prompt({
        sessionId: agent.id, requestId, mode: running ? 'steer' : 'queue',
        content: [{ type: 'text', text }],
      }, signal)
    } finally { await settled }
  }
  function stop() {
    const agent = current()
    if (agent?.status === 'running') ctx.sessionController.cancel({ sessionId: agent.id })
  }
  return { current, focused: () => selected === current()?.id ? pinned : undefined, pin, start, target, send, stop }
}
