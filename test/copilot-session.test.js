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

test('target rejects paused, disposed, replaced or no longer CUA agents', () => {
  const { sessions: s, add, guard, listeners } = fixture()
  s.pin(add('a').id)
  guard.isPaused = () => true
  assert.throws(s.target, /Memory Guard/)
  guard.isPaused = () => false
  add('a')
  assert.throws(s.target, /live/)
  s.pin('a').ctx.preset = 'default'
  listeners['agent-preset/selected']('a')
  assert.equal(s.current(), undefined)
  s.pin(add('c').id)
  listeners['agent/disposed']({ agent: s.current() })
  assert.equal(s.current(), undefined)
})

test('main-view selection can precede activation or preset choice; superseded activations never steal the pin', () => {
  const { sessions: s, add, listeners } = fixture()
  s.pin('cold')
  const a = add('cold')
  listeners['agent/created']({ agent: a })
  assert.equal(s.current(), a)
  s.pin('slow')
  const b = add('blank', 'default')
  s.pin(b.id)
  listeners['agent/created']({ agent: add('slow') })
  assert.equal(s.current(), a)
  b.ctx.preset = 'cua'
  listeners['agent-preset/selected']('blank')
  assert.equal(s.current(), b)
})
