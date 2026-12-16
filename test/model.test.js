import test from 'node:test'
import assert from 'node:assert/strict'
import { apply } from '../lib/model.js'

const host = { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' }
const fast = { ...host, reasoningEffort: 'low' }

function fixture(config, preset = 'cua') {
  const log = [], warnings = [], validations = []
  const agent = {
    ctx: { preset },
    options: {
      get provider() { return host.provider }, get model() { return host.model },
      get reasoningEffort() { return host.reasoningEffort },
    },
    session: { header: {}, get seq() { return log.length }, readEvents: async () => log.slice(), requestHeader() {} },
    model: {
      current: () => log.at(-1)?.data ?? host,
      select: data => { log.push({ type: 'model/selection', data }) },
    },
  }
  const llm = {
    isModelInCatalog: async () => true,
    resolveCallConfig: async choice => { validations.push(choice) },
  }
  let create
  apply({
    llm, agentPresets: { composedPreset: ctx => ctx.preset },
    agentDefaultModel: { currentSelection: () => host }, logger: { warn: s => warnings.push(s) },
    on(event, listener) { assert.equal(event, 'agent/created'); create = listener },
  }, config)
  return { agent, llm, log, warnings, validations, create,
    start: (source = 'startup') => create({ agent, source }) }
}

test('selects low for a fresh CUA session; validates off and medium as explicit effort IDs', async () => {
  for (const config of [undefined, { reasoningEffort: 'off' }, { provider: 'other', model: 'vision', reasoningEffort: 'medium' }]) {
    const f = fixture(config)
    await f.start()
    assert.deepEqual(f.validations, [{ ...fast, ...config }])
    assert.deepEqual(f.log, [{ type: 'model/selection', data: { ...fast, ...config } }])
  }
})

test('does not install when disabled or select for other presets or lifecycle sources', async () => {
  assert.equal(fixture({ enabled: false }).create, undefined)
  for (const [preset, source] of [['standard', 'startup'], ['ptc', 'startup'], ['cua', 'resume'], ['cua', 'compact'], ['cua', 'clear']]) {
    const f = fixture({}, preset)
    await f.start(source)
    assert.deepEqual(f.log, [])
    assert.deepEqual(f.validations, [])
  }
})

test('preserves fixed options, recorded choices equal to defaults, past requests, and child routes', async () => {
  for (const setup of [
    a => { a.options = { ...host } }, a => { a.options = { reasoningEffort: 'off' } },
    a => a.model.select(host), a => a.model.select({ ...host, model: 'chosen' }),
    a => { a.session.requestHeader = () => ({ config: host }) },
    a => { a.session.header.isSeeded = true }, a => { a.session.header.origin = 'subagent' },
  ]) {
    const f = fixture()
    setup(f.agent)
    const before = f.log.slice()
    await f.start()
    assert.deepEqual(f.log, before)
    assert.deepEqual(f.validations, [])
  }
})

test('selection during validation wins even when identical to global default', async () => {
  const f = fixture()
  f.llm.resolveCallConfig = async () => f.agent.model.select(host)
  await f.start()
  assert.deepEqual(f.log.map(x => x.data), [host])
})

test('unlisted model, catalog outage or unsupported effort leaves host route intact', async () => {
  for (const override of [
    { isModelInCatalog: async () => false }, { isModelInCatalog: async () => { throw Error('offline') } },
    { resolveCallConfig: async () => { throw Error('UNSUPPORTED_REASONING_EFFORT') } },
  ]) {
    const f = fixture({ reasoningEffort: 'medium' })
    Object.assign(f.llm, override)
    await f.start()
    assert.deepEqual(f.log, [])
    assert.equal(f.warnings.length, 1)
  }
})
