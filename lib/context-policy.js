import { liveCua, paused } from './copilot-session.js'
import { imageInput } from './image-offload.js'

// Replay only the unobserved suffix. Keep counts, never screenshot data or messages.
function fold(state, event) {
  const { data, type, seq } = event
  const images = imageInput(event)?.content.filter(b => b.type === 'image' && !b.offloaded).length
  if (images) state.images.set(seq, images)
  if (type === 'image/offload') {
    for (const { seq, imageIndexes } of data.targets) {
      const count = state.images.get(seq) - imageIndexes.length
      if (count > 0) state.images.set(seq, count)
      else state.images.delete(seq)
    }
  }
  if (type === 'assistant/message' && data.usage) {
    const { inputTokens, cacheReadTokens, cacheWriteTokens = 0 } = data.usage
    const total = inputTokens + cacheReadTokens + cacheWriteTokens
    state.cacheHitPct = total > 0 ? Math.round(cacheReadTokens * 100 / total) : undefined
  }
  if (type === 'turn/end' && data.reason.kind === 'completed') state.turns++
  if (type === 'compaction/summary') {
    state.turns = 0
    state.summaries++
    state.turnHigh = false
    for (const seq of data.shadowedSeqs) state.images.delete(seq)
  }
}

export function createContextPolicy(ctx, settings, signal) {
  const states = new WeakMap(), active = new WeakSet()
  async function stats(agent) {
    const { session } = agent
    let state = states.get(session)
    if (!state) {
      state = { offset: 0, images: new Map(), turns: 0, summaries: 0 }
      states.set(session, state)
    }
    const end = session.seq
    if (state.offset < end) {
      const events = await session.readEvents(state.offset, end)
      for (const event of events) {
        if (event.seq < state.offset) continue // concurrent poll already folded this prefix
        fold(state, event)
        state.offset = event.seq + 1
      }
    }
    if (state.measuredAt !== state.offset) {
      state.tokens = ctx.tokenMeter.measure(session).totalTokens
      state.measuredAt = state.offset
    }
    let retainedImages = 0
    for (const count of state.images.values()) retainedImages += count
    return { tokens: state.tokens, retainedImages, turnsSinceCompact: state.turns,
      compactionsCount: state.summaries, cacheHitPct: state.cacheHitPct, compacting: active.has(session) }
  }
  function eligible(agent) {
    return !signal.aborted && settings().enabled && liveCua(ctx, agent) && agent.status === 'idle' &&
      !agent.inbox.nextStep.length && !agent.inbox.nextTurn.length && !paused(ctx, agent)
  }
  async function compact(agent, manual = false) {
    const { session } = agent
    if (!eligible(agent) || active.has(session)) {
      if (manual) throw new Error('CUA needs an idle, unpaused session with an empty inbox')
      return
    }
    active.add(session)
    try {
      const before = await stats(agent)
      if (!eligible(agent)) {
        if (manual) throw new Error('CUA session no longer idle')
        return
      }
      const state = states.get(session)
      const { compactTokenThreshold, maxTurnsSinceCompact } = settings()
      function mark(stats) {
        const tokenHigh = stats.tokens >= compactTokenThreshold
        const turnHigh = stats.turnsSinceCompact >= maxTurnsSinceCompact
        const crossed = (tokenHigh && !state.tokenHigh) || (turnHigh && !state.turnHigh)
        Object.assign(state, { tokenHigh, turnHigh })
        return crossed
      }
      if (!manual && (!mark(before) || !before.turnsSinceCompact)) return
      // The engine owns runMaintenance, range safety, event pairing and persistence.
      const result = await ctx.agentPresets.serviceFor(agent, 'compaction').compactNow(agent, signal)
      mark(await stats(agent))
      return result !== null
    } finally { active.delete(session) }
  }
  ctx.on('agent/status', ({ agent, status }) => {
    if (status !== 'idle' || !liveCua(ctx, agent)) return
    // Let the driver service a latched wake before attempting maintenance.
    queueMicrotask(() => compact(agent).catch(error => {
      if (!signal.aborted) ctx.logger.error(`CUA idle compaction (${agent.id}): ${error}`)
    }))
  })
  return { stats, compact }
}
