import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { apply } from '../lib/copilot.js'
import { apply as installSettings, defaults, validateSettings } from '../lib/copilot-settings.js'
import { apply as applyImages } from '../lib/image-offload.js'
import { apply as applyModel } from '../lib/model.js'

function host() {
  const services = {}, effects = [], listeners = {}, agents = new Map()
  const entry = { options: { id: 'cua-copilot-settings', config: {} } }
  const agent = { id: 'A', ctx: {}, status: 'idle', inbox: { nextStep: [], nextTurn: [] },
    session: { seq: 0, readEvents: async () => [] } }
  const ctx = {
    provide(k, v) { services[k] = v }, get: k => services[k], on(k, fn) { listeners[k] = fn },
    effect(fn) { effects.push(fn()) }, agents,
    configEditor: { entries: () => [entry], async edit(row, change) {
      assert.equal(row, entry); row.options.config = change(row.options.config); installSettings(ctx, row.options.config)
    } },
    agentPresets: { composedPreset: () => 'cua', serviceFor: () => ({ compactNow: async () => null }) },
    sessionController: {
      async create() { agents.set(agent.id, agent); return { sessionId: agent.id } },
      cancel() { agent.status = 'idle' },
    },
    tokenMeter: { measure: () => ({ totalTokens: 43 }) },
    webServer: { register(route) { services.route = route; return () => { delete services.route } } },
  }
  installSettings(ctx, {})
  apply(ctx)
  async function request(data, opts = {}) {
    const req = Readable.from([Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data ?? {}))])
    req.method = opts.method ?? (data ? 'POST' : 'GET')
    req.socket = { remoteAddress: opts.address ?? '::1' }
    req.headers = { host: 'localhost:123', 'content-type': 'application/json', ...opts.headers }
    const res = { writeHead(code) { this.code = code }, end(body) { this.data = JSON.parse(body) } }
    await services.route.handler(req, res, { principal: { kind: opts.role ?? 'owner' } })
    return res
  }
  return { request, services, agent, entry, listeners, dispose: () => effects.reverse().forEach(fn => fn()) }
}

test('settings reject invalid types, ranges and unknown fields before persistence', () => {
  assert.deepEqual(validateSettings({}), defaults)
  for (const patch of [{ enabled: 1 }, { defaultEffort: 'medium' }, { voiceHotkey: 'cmd+k' }, { voiceTriggerMode: 'tap' },
    { compactTokenThreshold: 0 }, { keepRecentImages: 10 }, { maxRetainedImages: 1.5 }, { maxTurnsSinceCompact: -1 }, { maxTurnsSinceCompact: 1 },
    { other: 1 }]) assert.throws(() => validateSettings(patch), TypeError)
})

test('exact owner-only poll/control route permits desktop forwarding and same origin, refuses foreign requests', async () => {
  const { request, services } = host()
  assert.equal(services.route.kind, 'exact'); assert.equal(services.route.auth, 'required')
  assert.equal((await request()).data.settings.enabled, true)
  assert.equal((await request({ action: 'start' }, { headers: { origin: 'http://localhost:123' } })).code, 200)
  for (const opts of [{ role: 'guest' }, { address: '192.168.0.1' }, { headers: { origin: 'https://foreign.example' } }]) {
    assert.equal((await request({ action: 'stop' }, opts)).code, 403)
  }
  assert.equal((await request({}, { method: 'DELETE' })).code, 405)
  assert.equal((await request({}, { headers: { 'content-type': 'text/plain' } })).code, 415)
  assert.equal((await request({ action: 'x' })).code, 400)
  assert.equal((await request(Buffer.from('{'))).code, 400)
  assert.equal((await request(Buffer.alloc(8193))).code, 413)
})

test('status follows the active CUA turn, exposes context and respects Memory Guard', async () => {
  const { request, services, agent } = host()
  assert.equal(services.route.path, '/cua-copilot')
  assert.equal((await request({ action: 'start' })).data.sessionId, 'A')
  agent.status = 'running'
  const status = (await request()).data
  assert.equal(status.state, 'executing'); assert.equal(status.context.tokens, 43)
  assert.deepEqual(Object.keys(status).sort(), ['context', 'paused', 'sessionId', 'settings', 'state'])
  await request({ action: 'stop' })
  assert.equal((await request()).data.state, 'idle')
  assert.equal((await request({ action: 'compact' })).data.compacted, false)
  services.memoryGuard = { isPaused: () => true }
  assert.equal((await request()).data.paused, true)
  assert.equal((await request({ action: 'compact' })).code, 409)
})

test('config editor saves the settings row, preserves pin, feeds actual model and image consumers', async () => {
  const { request, services, entry } = host()
  const c = services.cuaCopilot
  await c.startOrFocusCua()
  const settings = { defaultEffort: 'off', maxRetainedImages: 3, keepRecentImages: 1 }
  assert.equal((await request({ action: 'settings', settings })).code, 200)
  assert.equal((await request({ action: 'settings', settings: { keepRecentImages: 3 } })).code, 400)
  assert.equal(entry.options.config.keepRecentImages, 1)
  assert.equal((await c.getStatus()).sessionId, 'A')
  let startup, selection, image, cut
  const message = { content: Array(3).fill({ type: 'image' }) }
  const event = { seq: 0, type: 'user/message', data: message }
  const session = { header: {}, seq: 1, readEvents: async () => [event], requestHeader: () => undefined,
    surface: { nodes: [0] }, deriveEventMessage: () => message, append: (_, data) => { cut = data } }
  const ctx = { cuaCopilotSettings: c.settings(), agentPresets: { composedPreset: () => 'cua', presetForSession: () => 'cua' },
    agentDefaultModel: { currentSelection: () => ({}) }, llm: { isModelInCatalog: () => true, resolveCallConfig() {} },
    sessions: { get: () => session, messageProjections: [{ type: 'image/offload' }] } }
  applyModel({ ...ctx, on: (_, fn) => { startup = fn } })
  await startup({ source: 'startup', agent: { options: {}, session, model: { current() {}, select: s => { selection = s } } } })
  assert.equal(selection.reasoningEffort, 'off')
  applyImages({ ...ctx, on: (_, fn) => { image = fn } })
  await image(session, event)
  assert.deepEqual(cut.targets, [{ seq: 0, imageIndexes: [0, 1] }])
})

test('Stop cancels the pinned CUA turn immediately and waits for plan release', async () => {
  const { services, agent, dispose } = host()
  const c = services.cuaCopilot, stops = [], settled = Promise.withResolvers()
  services.cuaPlans = { stop(owner) { stops.push(owner); return settled.promise } }
  await c.startOrFocusCua()
  agent.status = 'running'
  const job = c.triggerStop()
  assert.deepEqual(stops, [agent])
  assert.equal(agent.status, 'idle')
  settled.resolve(); await job; dispose()
  assert.deepEqual(stops, [agent, undefined])
  assert.equal(services.route, undefined)
})

test('cua-copilot registers and unregisters its hotkey through the optional voiceEnhance interface', async () => {
  const { services, listeners, dispose } = host()
  const registered = []
  let disposedCount = 0
  services.voiceEnhance = {
    registerHotkey(binding) {
      registered.push(binding)
      return () => { disposedCount++ }
    },
  }
  listeners['voice-enhance/ready']?.()
  assert.deepEqual(registered, [{ id: 'cua-copilot', label: '操控电脑', hotkey: 'right_option', triggerMode: 'hold', action: 'agent' }])

  await services.cuaCopilot.configure({ voiceHotkey: 'option+space', voiceTriggerMode: 'hybrid' })
  assert.equal(disposedCount, 1)
  assert.deepEqual(registered.at(-1), { id: 'cua-copilot', label: '操控电脑', hotkey: 'option+space', triggerMode: 'hybrid', action: 'agent' })

  await services.cuaCopilot.configure({ voiceHotkey: 'off' })
  assert.equal(disposedCount, 2)
  assert.equal(registered.length, 2)

  // Also works when Cordis emits voice-enhance/ready with the service payload before ctx.get sees it.
  delete services.voiceEnhance
  listeners['voice-enhance/ready']?.({
    registerHotkey(binding) {
      registered.push(binding)
      return () => { disposedCount++ }
    },
  })
  await services.cuaCopilot.configure({ voiceHotkey: 'right_option', voiceTriggerMode: 'hold' })
  assert.deepEqual(registered.at(-1), { id: 'cua-copilot', label: '操控电脑', hotkey: 'right_option', triggerMode: 'hold', action: 'agent' })

  dispose()
})
