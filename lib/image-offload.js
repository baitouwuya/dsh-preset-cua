/** Batched, durable image offload for active CUA preset sessions. */
export const name = 'dsh-preset-cua-image-offload'
export const inject = ['agents', 'agentPresets', 'sessionQuery']

const MESSAGE_EVENTS = new Set(['user/message', 'tool/result'])

export function resolveImageOffloadConfig(config = {}) {
  const maxRetainedImages = config.maxRetainedImages ?? 10
  const keepRecentImages = config.keepRecentImages ?? 2
  if (!Number.isSafeInteger(maxRetainedImages) || maxRetainedImages < 1) {
    throw new TypeError('maxRetainedImages must be a positive safe integer')
  }
  if (!Number.isSafeInteger(keepRecentImages) || keepRecentImages < 0 || keepRecentImages >= maxRetainedImages) {
    throw new TypeError('keepRecentImages must be a non-negative safe integer smaller than maxRetainedImages')
  }
  return { maxRetainedImages, keepRecentImages }
}

/** Return non-offloaded image occurrences in model-visible surface order. */
export function retainedImageOccurrences(nodes, events, deriveMessage = event => event?.data?.message ?? event?.data) {
  const bySeq = new Map(events.map(event => [event.seq, event]))
  const occurrences = []
  for (const seq of nodes) {
    const event = bySeq.get(seq)
    if (!event || !MESSAGE_EVENTS.has(event.type)) continue
    const message = deriveMessage(event)
    let imageIndex = 0
    for (const block of message?.content ?? []) {
      if (block?.type !== 'image') continue
      if (block.offloaded !== true) occurrences.push({ seq, imageIndex })
      imageIndex += 1
    }
  }
  return occurrences
}

/** Select the oldest occurrences for one atomic image/offload event. */
export function buildOffloadTargets(occurrences, keepRecentImages) {
  const count = Math.max(0, occurrences.length - keepRecentImages)
  const targets = []
  const bySeq = new Map()
  for (const { seq, imageIndex } of occurrences.slice(0, count)) {
    let indexes = bySeq.get(seq)
    if (!indexes) bySeq.set(seq, indexes = [])
    indexes.push(imageIndex)
  }
  for (const [seq, imageIndexes] of bySeq) targets.push({ seq, imageIndexes })
  return targets
}

function isCuaSession(ctx, session) {
  const agent = ctx.agents.get(session.id)
  return agent !== undefined && ctx.agentPresets.composedPreset(agent.ctx) === 'cua'
}

export function apply(ctx, rawConfig = {}) {
  const config = resolveImageOffloadConfig(rawConfig)
  const queued = new Set()

  ctx.on('session/event', (session, event) => {
    if (!MESSAGE_EVENTS.has(event.type) || queued.has(session.id) || !isCuaSession(ctx, session)) return
    scheduleOffload(ctx, session, config, queued)
  })
}

function scheduleOffload(ctx, session, config, queued) {
  if (queued.has(session.id)) return
  queued.add(session.id)
  // Session observers execute inside append's publication boundary. Defer all
  // reads and the image/offload append until that boundary has returned.
  queueMicrotask(() => {
    let observedCursor = -1
    void offloadIfNeeded(ctx, session, config).then(cursor => {
      observedCursor = cursor
    }).catch(error => {
      ctx.logger.warn(`dsh-preset-cua: image offload failed for ${session.id}: ${String(error)}`)
    }).finally(() => {
      queued.delete(session.id)
      // Another message may have arrived while the immutable observation was
      // being prepared. Its callback saw this session queued; consume that tail.
      if (session.surface.nodes.some(seq => seq > observedCursor)) {
        scheduleOffload(ctx, session, config, queued)
      }
    })
  })
}

async function offloadIfNeeded(ctx, session, config) {
  if (!isCuaSession(ctx, session)) return -1
  const observation = await ctx.sessionQuery.observeSession(session.id)
  try {
    const events = observation.events
    const nodes = session.surface.nodes.filter(seq => seq <= observation.cursor)
    const occurrences = retainedImageOccurrences(nodes, events, event => session.deriveEventMessage(event))
    if (occurrences.length >= config.maxRetainedImages) {
      const targets = buildOffloadTargets(occurrences, config.keepRecentImages)
      if (targets.length > 0) session.append('image/offload', { targets })
    }
    return observation.cursor
  } finally {
    observation[Symbol.dispose]()
  }
}
