import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../lib/image-offload.js'

function fixture(config, preset = 'cua') {
  const events = [], writes = [], projected = new Map()
  let observer, publishing = false, reads = 0
  const session = {
    id: 'test', surface: { nodes: [] },
    readEvents: async () => { reads++; return events.slice() },
    deriveEventMessage: e => projected.get(e.seq),
    append(type, data) {
      assert.equal(publishing, false)
      assert.equal(type, 'image/offload')
      writes.push(data.targets)
      events.push({ type, data, seq: events.length })
      for (const { seq, imageIndexes } of data.targets) {
        const images = projected.get(seq).content.filter(b => b.type === 'image')
        for (const i of imageIndexes) {
          assert.ok(!images[i].offloaded)
          images[i].offloaded = true
        }
      }
    },
  }
  const sessions = { get: () => session, messageProjections: [{ type: 'image/offload' }] }
  apply({ sessions, agentPresets: { presetForSession: () => preset },
    on(name, handler) { assert.equal(name, 'session/event'); observer = handler },
  }, config)
  function emit(count, type = 'tool/result') {
    const seq = events.length
    const message = { content: [{ type: 'text', text: 'AX' }, ...Array.from({ length: count }, () => ({ type: 'image' }))] }
    const event = { type, seq, data: type === 'user/message' ? message : { message } }
    projected.set(seq, structuredClone(message))
    events.push(event)
    session.surface.nodes.push(seq)
    publishing = true
    const done = observer(session, event)
    publishing = false
    return done
  }
  return { session, sessions, emit, projected, writes, reads: () => reads }
}

test('nine images preserve prefix; tenth schedules one non-reentrant append, then waits for eight more', async () => {
  const f = fixture()
  await f.emit(5, 'user/message')
  await f.emit(4)
  assert.deepEqual(f.writes, [])
  const done = f.emit(1)
  assert.deepEqual(f.writes, [])
  await done
  assert.deepEqual(f.writes, [[{ seq: 0, imageIndexes: [0, 1, 2, 3, 4] }, { seq: 1, imageIndexes: [0, 1, 2] }]])
  await f.emit(7)
  assert.equal(f.writes.length, 1)
  await f.emit(1)
  assert.deepEqual(f.writes[1], [{ seq: 1, imageIndexes: [3] }, { seq: 2, imageIndexes: [0] },
    { seq: 4, imageIndexes: [0, 1, 2, 3, 4, 5] }])
})

test('uses projected indexes and surface order, not raw event order or shadowed nodes', async () => {
  const f = fixture({ maxRetainedImages: 4, keepRecentImages: 1 })
  const calls = [f.emit(10), f.emit(3), f.emit(2)]
  f.session.surface.nodes = [2, 1]
  f.projected.get(1).content[1].offloaded = true
  await Promise.all(calls)
  assert.equal(f.reads(), 1)
  assert.deepEqual(f.writes, [[{ seq: 2, imageIndexes: [0, 1] }, { seq: 1, imageIndexes: [1] }]])
})

test('ignores text, assistant images and non-CUA sessions; supports keep zero and threshold overshoot', async () => {
  const other = fixture({}, 'ptc')
  await other.emit(12)
  assert.equal(other.reads(), 0)
  const f = fixture({ maxRetainedImages: 2, keepRecentImages: 0 })
  await f.emit(0)
  await f.emit(3, 'assistant/message')
  assert.equal(f.reads(), 0)
  await f.emit(3)
  assert.deepEqual(f.writes, [[{ seq: 2, imageIndexes: [0, 1, 2] }]])
})

test('no stale append after detach; missing projection surfaces an error without retrying', async () => {
  const f = fixture()
  f.sessions.get = () => undefined
  await f.emit(10)
  assert.deepEqual(f.writes, [])
  const missing = fixture()
  missing.sessions.messageProjections = []
  await assert.rejects(missing.emit(10), /projection/)
  assert.equal(missing.reads(), 1)
  assert.deepEqual(missing.writes, [])
})

test('skips projected message nodes whose public derivation is null', async () => {
  const f = fixture({ maxRetainedImages: 2, keepRecentImages: 0 })
  const first = f.emit(2)
  f.projected.set(0, null)
  await first
  assert.deepEqual(f.writes, [])
  await f.emit(2)
  assert.deepEqual(f.writes, [[{ seq: 1, imageIndexes: [0, 1] }]])
})

test('rejects invalid image thresholds', () => {
  for (const keepRecentImages of [-1, 10, 2.5]) assert.throws(() => fixture({ keepRecentImages }), TypeError)
})
