import test from 'node:test'
import assert from 'node:assert/strict'
import {
  apply, buildOffloadTargets, resolveImageOffloadConfig, retainedImageOccurrences,
} from '../lib/image-offload.js'

function messageEvent(seq, count, offloaded = new Set()) {
  return {
    seq,
    type: 'user/message',
    data: { content: Array.from({ length: count }, (_, i) => ({
      type: 'image', attachmentId: `${seq}-${i}`, ...(offloaded.has(i) ? { offloaded: true } : {}),
    })) },
  }
}

test('does not offload below threshold and atomically selects oldest images at threshold', () => {
  const events = [messageEvent(1, 5), messageEvent(2, 4)]
  const occurrences = retainedImageOccurrences([1, 2], events)
  assert.equal(occurrences.length, 9)
  assert.deepEqual(buildOffloadTargets(occurrences, 2), [
    { seq: 1, imageIndexes: [0, 1, 2, 3, 4] },
    { seq: 2, imageIndexes: [0, 1] },
  ])
  const atThreshold = retainedImageOccurrences([1, 2, 3], [...events, messageEvent(3, 1)])
  assert.equal(atThreshold.length, 10)
  assert.deepEqual(buildOffloadTargets(atThreshold, 2), [
    { seq: 1, imageIndexes: [0, 1, 2, 3, 4] },
    { seq: 2, imageIndexes: [0, 1, 2] },
  ])
})

test('skips already-offloaded occurrences while retaining absolute image indexes', () => {
  const event = messageEvent(8, 5, new Set([0, 2]))
  assert.deepEqual(retainedImageOccurrences([8], [event]), [
    { seq: 8, imageIndex: 1 }, { seq: 8, imageIndex: 3 }, { seq: 8, imageIndex: 4 },
  ])
  assert.deepEqual(buildOffloadTargets(retainedImageOccurrences([8], [event]), 1), [
    { seq: 8, imageIndexes: [1, 3] },
  ])
})

test('keeps recent image count and rejects invalid threshold configuration', () => {
  assert.deepEqual(resolveImageOffloadConfig(), { maxRetainedImages: 10, keepRecentImages: 2 })
  assert.deepEqual(buildOffloadTargets(Array.from({ length: 12 }, (_, imageIndex) => ({ seq: 1, imageIndex })), 2), [
    { seq: 1, imageIndexes: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] },
  ])
  assert.throws(() => resolveImageOffloadConfig({ keepRecentImages: 10 }), /smaller than/)
})

test('schedules append after the session/event callback returns', async () => {
  const handlers = []
  const events = [messageEvent(1, 10)]
  let appending = false
  let appendCount = 0
  const session = {
    id: 's1',
    surface: { nodes: [1] },
    deriveEventMessage: event => event.data,
    append(type, data) {
      assert.equal(appending, false, 'append must be outside session publication')
      assert.equal(type, 'image/offload')
      assert.equal(data.targets.length, 1)
      appendCount++
    },
  }
  const agent = { ctx: {} }
  const ctx = {
    agents: { get: () => agent },
    agentPresets: { composedPreset: () => 'cua' },
    sessionQuery: { observeSession: async () => ({ events, cursor: 1, [Symbol.dispose]() {} }) },
    logger: { warn: error => { throw new Error(String(error)) } },
    on: (_name, handler) => handlers.push(handler),
  }
  apply(ctx)
  appending = true
  handlers[0](session, { type: 'user/message', seq: 1 })
  assert.equal(appendCount, 0)
  appending = false
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(appendCount, 1)
})
