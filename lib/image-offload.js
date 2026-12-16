export const name = 'cua-preset-image-offload'
export const inject = ['sessions', 'agentPresets', 'cuaCopilotSettings']

export function imageInput(event) {
  if (event.type === 'user/message') return event.data
  if (event.type === 'tool/result') return event.data.message
}

// Count all image positions, but only select occurrences not already projected out.
export function offloadTargets(session, events, maxRetainedImages, keepRecentImages) {
  const targets = []
  let count = 0
  for (const seq of session.surface.nodes) {
    if (seq >= events.length) continue // A newer image schedules its own cut.
    const event = events[seq]
    if (!imageInput(event)) continue
    const imageIndexes = []
    let index = 0
    const message = session.deriveEventMessage(event)
    if (!message) continue
    for (const block of message.content) {
      if (block.type !== 'image') continue
      if (!block.offloaded) imageIndexes.push(index)
      index++
    }
    if (imageIndexes.length) targets.push({ seq, imageIndexes })
    count += imageIndexes.length
  }
  if (count < maxRetainedImages) return []
  let keep = keepRecentImages
  while (keep > 0) {
    const { imageIndexes } = targets.at(-1)
    const n = Math.min(keep, imageIndexes.length)
    imageIndexes.length -= n
    keep -= n
    if (!imageIndexes.length) targets.pop()
  }
  return targets
}

export function apply(ctx, config = {}) {
  const { maxRetainedImages = 10, keepRecentImages = 2 } = { ...ctx.cuaCopilotSettings, ...config }
  if (!Number.isSafeInteger(maxRetainedImages) || !Number.isSafeInteger(keepRecentImages) ||
      keepRecentImages < 0 || maxRetainedImages <= keepRecentImages) {
    throw new TypeError('Expected integer thresholds: 0 <= keepRecentImages < maxRetainedImages')
  }
  const latest = new WeakMap()
  ctx.on('session/event', async (session, event) => {
    if (!imageInput(event)?.content.some(block => block.type === 'image') ||
        ctx.agentPresets.presetForSession(session) !== 'cua') return
    latest.set(session, event)
    // Yield beyond Session.append publication, coalescing a whole batch.
    await Promise.resolve()
    if (latest.get(session) !== event) return
    const events = await session.readEvents()
    if (latest.get(session) !== event || ctx.sessions.get(session.id) !== session ||
        ctx.agentPresets.presetForSession(session) !== 'cua') return
    const targets = offloadTargets(session, events, maxRetainedImages, keepRecentImages)
    if (!targets.length) return
    if (!ctx.sessions.messageProjections.some(p => p.type === 'image/offload')) {
      throw new Error('CUA requires the host dsh-compaction-image-offload projection')
    }
    session.append('image/offload', { targets })
  })
}
