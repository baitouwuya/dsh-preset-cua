import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, hasExplicitModelChoice, modelSelection, resolveModelConfig } from '../lib/model.js'

function makeAgent({ pending = null, requestHeader, selected = [], source = 'startup' } = {}) {
  const session = {
    requestHeader: () => requestHeader,
  }
  const agent = {
    session,
    ctx: {},
    model: { select: value => selected.push(value) },
  }
  const projections = { stateOf: () => ({ pending }) }
  return { agent, projections, selected, source }
}

test('defaults to the configured fast low-reasoning model', () => {
  assert.deepEqual(resolveModelConfig(), {
    enabled: true, provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'low',
  })
  assert.deepEqual(modelSelection(resolveModelConfig()), {
    provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'low',
  })
  assert.deepEqual(modelSelection(resolveModelConfig({ reasoningEffort: 'off' })), {
    provider: 'deepseek-official', model: 'deepseek-flash',
  })
})

test('respects pending and already-started explicit session routes', () => {
  const explicit = { provider: 'other', model: 'chosen' }
  const pending = makeAgent({ pending: explicit })
  assert.equal(hasExplicitModelChoice(pending.agent, { stateOf: () => ({ pending: explicit }) }), true)
  assert.equal(hasExplicitModelChoice(makeAgent({ requestHeader: { config: explicit } }).agent, { stateOf: () => ({ pending: null }) }), true)
})

test('applies only to fresh CUA preset agents and leaves non-CUA lifecycle events alone', async () => {
  const handlers = []
  const ctx = {
    llm: { resolveModelInfo: async () => ({}) },
    sessionProjections: { stateOf: () => ({ pending: null }) },
    on: (_name, handler) => handlers.push(handler),
  }
  apply(ctx)
  const fresh = makeAgent()
  await handlers[0]({ agent: fresh.agent, source: 'startup' })
  assert.deepEqual(fresh.selected, [{ provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'low' }])
  const resumed = makeAgent()
  await handlers[0]({ agent: resumed.agent, source: 'resume' })
  assert.deepEqual(resumed.selected, [])
})

test('rechecks user selection after asynchronous model availability check', async () => {
  const handlers = []
  let pending = null
  let release
  const ctx = {
    llm: { resolveModelInfo: () => new Promise(resolve => { release = resolve }) },
    sessionProjections: { stateOf: () => ({ pending }) },
    on: (_name, handler) => handlers.push(handler),
  }
  apply(ctx)
  const current = makeAgent()
  const work = handlers[0]({ agent: current.agent, source: 'startup' })
  await Promise.resolve()
  pending = { provider: 'caller', model: 'selected' }
  release({})
  await work
  assert.deepEqual(current.selected, [])
})

test('unavailable routes no-op and disabled configuration does not register a listener', async () => {
  const handlers = []
  const warnings = []
  const ctx = {
    llm: { resolveModelInfo: async () => { throw new Error('not available') } },
    sessionProjections: { stateOf: () => ({ pending: null }) },
    logger: { warn: message => warnings.push(message) },
    on: (_name, handler) => handlers.push(handler),
  }
  apply(ctx)
  const candidate = makeAgent()
  await handlers[0]({ agent: candidate.agent, source: 'startup' })
  assert.deepEqual(candidate.selected, [])
  assert.match(warnings[0], /unavailable/)
  const disabled = []
  apply({ ...ctx, on: (_name, handler) => disabled.push(handler) }, { enabled: false })
  assert.deepEqual(disabled, [])
})
