import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { createContextPolicy } from '../lib/context-policy.js'

function fixture() {
  const events = [], calls = [], reads = [], errors = []
  const config = { enabled: true, compactTokenThreshold: 70000, maxTurnsSinceCompact: 12 }
  const session = { get seq() { return events.length }, async readEvents(from, end) { reads.push([from, end]); return events.slice(from, end) } }
  const agent = { id: 'a', ctx: { preset: 'cua' }, session, status: 'idle', inbox: { nextStep: [], nextTurn: [] } }
  const agents = new Map([['a', agent]]), controller = new AbortController()
  const host = { tokens: 1, paused: false, run: async () => {
    append('compaction/summary', { shadowedSeqs: [] }); host.tokens = 50; return {}
  } }
  function append(type, data) { events.push({ type, data, seq: events.length }) }
  function turn(kind = 'completed') { append('turn/end', { reason: { kind } }) }
  const policy = createContextPolicy({ agents, logger: { error: e => errors.push(e) },
    tokenMeter: { measure: () => ({ totalTokens: host.tokens }) },
    get: () => ({ isPaused: () => host.paused }), on: (k, fn) => { host[k] = fn },
    agentPresets: { composedPreset: c => c.preset, serviceFor(a, name) {
      assert.equal(a, agent); assert.equal(name, 'compaction')
      return { compactNow: (...args) => { calls.push(args); return host.run() } }
    } },
  }, () => config, controller.signal)
  const idle = () => host['agent/status']({ agent, status: 'idle' })
  return { policy, agent, agents, calls, reads, errors, host, config, turn, append, controller, idle }
}

test('twelve completed turns cross once, including restored history, reset on any summary', async () => {
  const { policy, agent, turn, calls, append, idle, controller } = fixture()
  turn('aborted'); turn('blocked'); turn('error')
  for (let i = 0; i < 11; i++) turn()
  idle(); await tick(); assert.equal(calls.length, 0)
  turn(); idle(); idle(); await tick()
  assert.deepEqual(calls, [[agent, controller.signal]])
  turn(); append('compaction/summary', { shadowedSeqs: [] }); turn()
  const stats = await policy.stats(agent)
  assert.equal(stats.turnsSinceCompact, 1)
  assert.equal(stats.compactionsCount, 2)
  idle(); await tick(); assert.equal(calls.length, 1)
})

test('no-op high-water and errors do not loop; manual bypass still requires idle', async () => {
  const { policy, agent, host, calls, errors, turn, idle } = fixture()
  host.tokens = 70000; host.run = async () => null
  turn(); idle(); await tick(); idle(); await tick(); turn(); idle(); await tick()
  assert.equal(calls.length, 1)
  host.tokens = 100; turn(); idle(); await tick()
  assert.equal(await policy.compact(agent, true), false)
  host.run = async () => { throw new Error('summary failed') }
  host.tokens = 70001; turn(); idle(); await tick(); idle(); await tick()
  assert.equal(calls.length, 3); assert.match(errors[0], /summary failed/)
  agent.status = 'running'; await assert.rejects(policy.compact(agent, true), /idle/)
})

test('skip paused, queued, running, disabled, stale, cancelled and wrong-preset sessions', async () => {
  for (const change of [f => f.host.paused = true, f => f.agent.inbox.nextStep.push(1), f => f.agent.inbox.nextTurn.push(1),
    f => f.agent.status = 'running', f => f.config.enabled = false, f => f.agents.delete('a'),
    f => f.agent.ctx.preset = 'other', f => f.controller.abort()]) {
    const f = fixture(); f.turn(); f.host.tokens = 90000; f.idle(); change(f); await tick()
    assert.equal(f.calls.length, 0)
  }
})

test('rechecks after asynchronous history reads and refuses overlapping maintenance', async () => {
  const f = fixture(); f.turn(); f.host.tokens = 90000
  const attempt = f.policy.compact(f.agent)
  f.agent.status = 'running'; await attempt; assert.equal(f.calls.length, 0)
  f.agent.status = 'idle'
  const gate = Promise.withResolvers(); f.host.run = () => gate.promise
  f.idle(); await tick(); f.idle(); await tick()
  await assert.rejects(f.policy.compact(f.agent, true), /idle/)
  assert.equal(f.calls.length, 1); gate.resolve(null); await tick()
})

test('incremental telemetry counts image cuts, summaries and disjoint cache usage once', async () => {
  const { append, policy, reads, agent } = fixture()
  const content = Array.from({ length: 10 }, () => ({ type: 'image' }))
  append('tool/result', { message: { content } })
  append('image/offload', { targets: [{ seq: 0, imageIndexes: [0,1,2,3,4,5,6,7] }] })
  append('assistant/message', { usage: { inputTokens: 15, cacheReadTokens: 80, cacheWriteTokens: 5, outputTokens: 500 } })
  const stats = await policy.stats(agent)
  assert.equal(stats.cacheHitPct, 80); assert.equal(stats.retainedImages, 2)
  await policy.stats(agent); assert.deepEqual(reads, [[0, 3]])
  append('compaction/summary', { shadowedSeqs: [0] })
  const [a, b] = await Promise.all([policy.stats(agent), policy.stats(agent)])
  assert.deepEqual(a, b); assert.equal(a.compactionsCount, 1); assert.equal(a.retainedImages, 0)
  assert.deepEqual(reads[1], [3, 4])
})
