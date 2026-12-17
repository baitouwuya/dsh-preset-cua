import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { apply } from '../lib/copilot.js'
import { apply as installSettings, defaults, validateSettings } from '../lib/copilot-settings.js'
import { apply as applyImages } from '../lib/image-offload.js'
import { apply as applyModel } from '../lib/model.js'

function host() {
  const services = {}, effects = [], prompts = [], listeners = {}, agents = new Map(), emitted = []
  const entry = { options: { id: 'cua-copilot-settings', config: {} } }
  const agent = { id: 'A', ctx: {}, status: 'idle', inbox: { nextStep: [], nextTurn: [] },
    session: { seq: 0, readEvents: async () => [] } }
  const ctx = {
    emit(...args) { emitted.push(args) },
    provide(k, v) { services[k] = v }, get: k => services[k], on(k, fn) { listeners[k] = fn },
    effect(fn) { effects.push(fn()) }, agents,
    configEditor: { entries: () => [entry], async edit(row, change) {
      assert.equal(row, entry); row.options.config = change(row.options.config); installSettings(ctx, row.options.config)
    } },
    agentPresets: { composedPreset: () => 'cua', serviceFor: () => ({ compactNow: async () => null }) },
    sessionController: {
      async create() { agents.set(agent.id, agent); return { sessionId: agent.id } },
      async prompt(req) { prompts.push(req); agent.status = 'running' },
      cancel() { agent.status = 'idle' },
    },
    tokenMeter: { measure: () => ({ totalTokens: 43 }) },
    speechController: {
      catalog: () => ({ providers: [{ id: 'sensevoice-local', preparation: { phase: 'ready' } }], maxAudioBytes: 64 }),
      transcribe: async () => ({ text: 'test' }),
    },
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
  return { request, services, agent, prompts, entry, emitted, dispose: () => effects.reverse().forEach(fn => fn()) }
}

test('settings reject invalid types, ranges, provider changes and unknown fields before persistence', () => {
  assert.deepEqual(validateSettings({}), defaults)
  assert.equal(validateSettings({ pttHotkey: 'off' }).pttHotkey, 'off')
  for (const patch of [{ voiceApproval: 1 }, { enabled: 1 }, { micWarmMode: 'sometimes' }, { defaultEffort: 'medium' }, { sttProvider: 'invalid-asr' }, { floatingWidget: 1 },
    { compactTokenThreshold: 0 }, { keepRecentImages: 10 }, { maxRetainedImages: 1.5 }, { maxTurnsSinceCompact: -1 }, { maxTurnsSinceCompact: 1 },
    { pttHotkey: 'x' }, { other: 1 }]) assert.throws(() => validateSettings(patch), TypeError)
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
  assert.equal((await request(Buffer.alloc(65), { headers: { 'content-type': 'audio/wav' } })).code, 413)
})

test('WAV upload, native PCM and Stop use the same coordinator; disabling invalidates capture', async () => {
  const { request, services, prompts, emitted, dispose } = host()
  const c = services.cuaCopilot
  assert.equal((await request({ action: 'start' })).data.sessionId, 'A')
  const { captureId } = (await request({ action: 'listen' })).data
  await request(Buffer.from('wav'), { headers: { 'content-type': 'audio/wav', 'x-cua-capture': captureId } })
  assert.equal(prompts[0].mode, 'queue')
  const id = c.setHelperState('listening')
  c.setHelperState('idle', captureId)
  await c.submitAudioBuffer(id, Buffer.alloc(2), 'pcm')
  assert.equal(prompts[1].mode, 'steer')
  await request({ action: 'stop' })
  const status = await c.getStatus()
  assert.equal(status.state, 'idle'); assert.equal(status.context.tokens, 43)
  assert.equal((await request({ action: 'compact' })).data.compacted, false)
  const late = c.setHelperState('listening')
  await request({ action: 'settings', settings: { enabled: false } })
  await c.submitAudioBuffer(late, Buffer.alloc(2), 'pcm')
  assert.equal(prompts.length, 2)
  const updates = emitted.filter(([name]) => name === 'cua-copilot/status').map(([, status]) => status)
  assert.deepEqual(updates.map(s => s.state), ['listening', 'transcribing', 'executing', 'listening',
    'transcribing', 'steering', 'idle', 'listening', 'idle'])
  assert.equal(updates[2].lastTranscript, 'test')
  const controls = emitted.filter(([name]) => name !== 'cua-copilot/status')
  assert.deepEqual(controls.map(e => e[0]), ['cua-copilot/stop', 'cua-copilot/settings'])
  assert.equal(controls[1][1].enabled, false)
  assert.equal((await request({ action: 'listen' })).code, 409)
  dispose(); assert.equal(services.route, undefined)
})

test('config editor saves the settings row, preserves pin, feeds actual model and image consumers', async () => {
  const { request, services, entry } = host()
  const c = services.cuaCopilot
  await c.startOrFocusCua()
  const settings = { voiceApproval: false, micWarmMode: 'off', defaultEffort: 'off', maxRetainedImages: 3, keepRecentImages: 1 }
  assert.equal((await request({ action: 'settings', settings })).code, 200)
  assert.equal((await request({ action: 'settings', settings: { keepRecentImages: 3 } })).code, 400)
  assert.equal(entry.options.config.keepRecentImages, 1)
  assert.equal(entry.options.config.micWarmMode, 'off')
  assert.equal(entry.options.config.voiceApproval, false)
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

test('voice steer enqueues during plan cancellation; Stop and plugin disposal drain the owner', async () => {
  const { services, agent, prompts, dispose } = host()
  const c = services.cuaCopilot, stops = [], settled = Promise.withResolvers()
  services.cuaPlans = { stop(owner) { stops.push(owner); return settled.promise } }
  await c.startOrFocusCua()
  agent.status = 'running'
  const job = c.submitAudioBuffer(c.setHelperState('listening'), Buffer.alloc(2), 'pcm')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(stops, [agent])
  assert.equal(prompts[0].mode, 'steer')
  assert.equal(c.triggerStop(), settled.promise)
  assert.equal(agent.status, 'idle')
  settled.resolve(); await job; dispose()
  assert.deepEqual(stops, [agent, undefined, undefined])
})
