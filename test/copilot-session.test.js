import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessions } from '../lib/copilot-session.js'

function fixture() {
  const calls = [], agents = new Map(), listeners = {}
  const add = (id, preset = 'cua') => {
    const agent = { id, ctx: { preset }, status: 'idle' }
    agents.set(id, agent)
    return agent
  }
  const guard = { isPaused: () => false }
  const sessions = createSessions({
    agents, agentPresets: { composedPreset: c => c.preset }, get: () => guard,
    on: (name, fn) => { listeners[name] = fn },
    sessionController: {
      create: async opts => { calls.push(opts); return { sessionId: add(String(calls.length)).id } },
      prompt: async (req, signal) => { calls.push({ ...req, signal }); return { accepted: true } },
      cancel: req => calls.push(req),
    },
  })
  return { sessions, calls, add, guard, listeners }
}

test('coalesces launch, reuses pin, ignores other presets and creates fresh on request', async () => {
  const { sessions: s, calls, add } = fixture()
  assert.deepEqual(await Promise.all([s.start(), s.start()]), ['1', '1'])
  s.pin(add('code', 'default').id)
  assert.equal(await s.start(), '1')
  assert.equal(await s.start(true), '2')
  assert.deepEqual(calls, [{ agentPreset: 'cua' }, { agentPreset: 'cua' }])
})

test('controller receives user prompts with unique ids, steer only while running; Stop keeps inbox semantics', async () => {
  const { sessions: s, calls, add } = fixture()
  const a = s.pin(add('a').id), signal = new AbortController().signal
  s.stop()
  await s.send(a, 'go', signal)
  a.status = 'running'
  await s.send(a, 'change', signal)
  s.stop()
  assert.deepEqual(calls.map(c => c.mode), ['queue', 'steer', undefined])
  assert.notEqual(calls[0].requestId, calls[1].requestId)
  assert.equal(calls[0].signal, signal)
  assert.deepEqual(calls[1].content, [{ type: 'text', text: 'change' }])
  assert.deepEqual(calls[2], { sessionId: 'a' })
})

test('rejects paused, replaced, disposed, switched and cancelled targets without dispatch', async () => {
  const { sessions: s, calls, add, guard, listeners } = fixture()
  const a = s.pin(add('a').id), signal = new AbortController().signal
  guard.isPaused = () => true
  await assert.rejects(s.send(a, 'x', signal), /Memory Guard/)
  guard.isPaused = () => false
  await assert.rejects(s.send(a, 'x', AbortSignal.abort()), /abort/i)
  add('a')
  await assert.rejects(s.send(a, 'x', signal), /live/)
  const b = s.pin('a')
  b.ctx.preset = 'default'
  listeners['agent-preset/selected']('a')
  assert.equal(s.current(), undefined)
  s.pin(add('c').id)
  listeners['agent/disposed']({ agent: s.current() })
  assert.equal(s.current(), undefined)
  assert.deepEqual(calls, [])
})
