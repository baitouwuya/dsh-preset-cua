import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, stat, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installPlanGuard } from '../lib/plan-guard.js'
import { createPlanService } from '../lib/plan-tool.js'

const steps = [{ action: { op: 'sleep', ms: 0 }, expect: { kind: 'none' } }]
function fixture() {
  const agents = new Map(), listeners = new Map(), guards = [], calls = [], services = {}
  const flags = { blocked: false, paused: false, visible: true, verify: 0, boots: 0 }
  const ctx = {
    inject() {}, agents, agentPresets: { composedPreset: a => a.preset },
    cuaAccess: { systemInputConfiguration: () => ({ blocked: flags.blocked }) },
    get: k => k === 'memoryGuard' ? { isPaused: () => flags.paused } : services[k],
    tools: { guard: fn => guards.push(fn) },
    on(k, fn) { listeners.set(k, [...listeners.get(k) ?? [], fn]) },
  }
  const emit = (k, ...args) => Promise.all((listeners.get(k) ?? []).map(fn => fn(...args)))
  const wrap = (exec, body) => listeners.get('tools/execute').reduceRight((next, fn) => () => fn(exec, next), body)()
  const native = {
    async request(cmd, fields, { signal }) {
      signal.throwIfAborted()
      calls.push([cmd, fields])
      if (cmd === 'owner') return { pid: 41 }
      if (cmd === 'watch') return { generation: 'g', width: 100, height: 50, bounds: {} }
      if (flags.run) return flags.run(signal)
      return { completed: 1, elapsedMs: 38 }
    },
    release(id) { calls.push(['release', id]) }, dispose() { calls.push(['dispose']) },
  }
  installPlanGuard(ctx, a => agents.get(a?.id) === a)
  const plans = createPlanService(ctx, () => { flags.boots++; return native })
  const agent = id => {
    const a = { id, ctx: { preset: 'cua' }, status: 'running', session: { header: {} } }
    agents.set(id, a)
    return a
  }
  const a = agent('A'), b = agent('B')
  const definition = { async execute({ method, params }, exec) {
    assert.equal(method, 'listWindows'); assert.equal(params.appHandle, 'h-' + exec.agent.id)
    flags.verify++
    if (flags.revoked) throw Object.assign(new Error('Revoked by DSH'), { code: 'APP_ACCESS_REVOKED' })
    return [{ windowId: '7', isOnScreen: flags.visible }]
  } }
  async function bind(agent = a, { route = true, success = true, submit = true, def = definition } = {}) {
    const exec = { name: 'cua', agent, definition: def, arguments: { method: 'click', params: { appHandle: 'h-' + agent.id, windowId: '7', useSystemInput: true } } }
    await wrap(exec, async () => {
      if (submit) await emit('cua/operation-submit', { sessionId: agent.id, method: 'click', target: { windowId: '7' }, useSystemInput: route })
      return { isError: false, value: { dispatched: success } }
    })
  }
  const run = (agent = a, args = {}, signal = new AbortController().signal) =>
    plans.tool.execute({ steps, ...args }, { name: 'cua_run_plan', agent, signal, toolStep: {} })
  return { plans, flags, native, ctx, wrap, emit, calls, a, b, bind, run, services, guard: exec => guards[0](exec) }
}

test('plan admission requires an actual completed provider system-input route, live grant and owning PID', async () => {
  const f = fixture()
  const denied = async code => assert.equal((await f.run()).code, code)
  await f.emit('cua/operation-submit', { sessionId: 'A', target: { windowId: '7' }, useSystemInput: true })
  for (const opts of [{ submit: false }, { success: false }, { route: false }]) {
    await f.bind(f.a, opts); await denied('SYSTEM_INPUT_APPROVAL_REQUIRED')
  }
  await f.bind()
  assert.equal((await f.run(f.b)).code, 'SYSTEM_INPUT_APPROVAL_REQUIRED')
  f.flags.blocked = true; await denied('SYSTEM_INPUT_BLOCKED'); f.flags.blocked = false
  f.flags.paused = true; await denied('MEMORY_PAUSED'); f.flags.paused = false
  f.a.session.header.origin = 'subagent'; await denied('SESSION_UNAVAILABLE'); delete f.a.session.header.origin
  f.flags.revoked = true; await denied('APP_ACCESS_REVOKED'); f.flags.revoked = false
  f.flags.visible = false; await denied('WINDOW_UNAUTHORIZED'); f.flags.visible = true
  assert.equal((await f.run(f.a, { windowId: 9, pid: 41 })).code, 'WINDOW_UNAUTHORIZED')
  assert.deepEqual(f.calls, [])
  assert.equal((await f.run(f.a, { windowId: 7, pid: 99 })).code, 'WRONG_TARGET')
  assert.deepEqual(f.calls.map(r => r[0]), ['owner'])
  const result = await f.run()
  assert.deepEqual(result, { ok: true, completedSteps: 1, elapsedMs: 38, watch: { windowId: 7, pid: 41, generation: 'g', width: 100, height: 50, bounds: {} } })
  assert.deepEqual(f.calls.slice(-3).map(r => r[0]), ['watch', 'run_plan', 'release'])
  assert.equal(f.calls.at(-2)[1].generation, 'g')
  assert.equal(f.flags.boots, 1)
  await f.bind(f.a, { def: {}, route: false }); await denied('SYSTEM_INPUT_APPROVAL_REQUIRED')
})

test('stop, caller abort, pause and owner disposal retain the desktop lease until terminal settlement', async () => {
  for (const cause of ['stop', 'signal', 'pause', 'disposed', 'unload']) {
    const f = fixture(), entered = Promise.withResolvers(), abort = Promise.withResolvers(), terminal = Promise.withResolvers()
    const controller = new AbortController()
    await f.bind(); await f.bind(f.b)
    f.flags.run = async signal => {
      entered.resolve()
      signal.addEventListener('abort', () => abort.resolve(), { once: true })
      await terminal.promise
      throw Object.assign(new Error('Cancelled'), { code: 'CANCELLED' })
    }
    const outcome = f.run(f.a, {}, controller.signal)
    await entered.promise
    assert.equal((await f.run(f.b)).code, 'DESKTOP_BUSY')
    await assert.rejects(f.wrap({ name: 'cua_act', agent: f.b }, () => assert.fail('blind input')), /owns desktop/)
    assert.equal(f.plans.stop(f.b), undefined)
    let settled = false, cleanup
    if (cause === 'stop') cleanup = f.plans.stop()
    if (cause === 'signal') controller.abort()
    if (cause === 'pause') f.flags.paused = true
    if (cause === 'disposed') cleanup = f.emit('agent/disposed', { agent: f.a })
    if (cause === 'unload') cleanup = f.plans.dispose()
    outcome.then(() => { settled = true })
    await abort.promise
    assert.equal(settled, false)
    assert.equal(f.calls.some(([c]) => c === 'release'), false)
    terminal.resolve()
    assert.equal((await outcome).code, 'CANCELLED')
    await cleanup
    assert.equal(f.calls.filter(([c]) => c === 'run_plan').length, 1)
    assert.equal(f.calls.filter(([c]) => c === 'release').length, 1)
  }
})

test('an in-flight legacy mutation prevents admission even across tool steps', async () => {
  const f = fixture(), end = Promise.withResolvers()
  await f.bind()
  const legacy = f.wrap({ name: 'cua_draw_path', agent: f.b }, () => end.promise)
  assert.equal((await f.run()).code, 'DESKTOP_BUSY')
  assert.deepEqual(f.calls, [])
  end.resolve(); await legacy
})

test('transport loss retires that engine, returns a terminal diagnostic and never replays input', async () => {
  const f = fixture()
  await f.bind()
  f.flags.run = () => { throw Object.assign(new Error('unknown effects'), { code: 'TRANSPORT_LOST' }) }
  assert.equal((await f.run()).code, 'TRANSPORT_LOST')
  assert.deepEqual(f.calls.map(r => r[0]), ['owner', 'watch', 'run_plan', 'dispose'])
  assert.equal(f.flags.boots, 1)
})

test('failure includes native diagnostics and admitted image, and unlinks its temporary crop', async t => {
  const f = fixture(), dir = await mkdtemp(join(tmpdir(), 'plan-test-')), jpegPath = join(dir, 'roi.jpg')
  t.after(() => rm(dir, { recursive: true }))
  const rect = { x: 1, y: 2, width: 8, height: 9 }
  await writeFile(jpegPath, 'crop')
  await f.bind()
  f.flags.run = () => { throw Object.assign(new Error('missing expected text'), { code: 'EXPECT_FAILED',
    details: { failedStep: 1, elapsedMs: 75, dirtyRect: rect, ocr: [{ text: 'Cancel' }], jpegPath } }) }
  f.services.attachments = { saveImages: async ([image]) => { assert.equal(image.data.toString(), 'crop'); return [{ id: 'img' }] },
    imageHostPath: () => '/attachments/img' }
  const result = await f.run()
  assert.deepEqual(result, { ok: false, code: 'EXPECT_FAILED', message: 'missing expected text', failedStep: 1,
    elapsedMs: 75, dirtyRect: rect, ocr: [{ text: 'Cancel' }], image: { id: 'img' }, jpegPath: '/attachments/img' })
  assert.equal(f.plans.tool.output.render({}, result)[1].attachment.id, 'img')
  await assert.rejects(stat(jpegPath), { code: 'ENOENT' })
})

test('same ToolStep barrier recognizes physical failures, including legacy Escape-success replies', async () => {
  const f = fixture()
  for (const [name, result] of [['cua_act', { value: { abortedByEscape: true, ok: true } }],
    ['cua_run_plan', { value: { ok: false } }], ['cua_run_code', { isError: true }], ['cua_draw_path', { value: { ok: false } }]]) {
    const toolStep = {}
    await f.emit('tools/result', { toolStep, name, agent: f.a }, result)
    for (const next of ['cua_act', 'cua_run_code', 'cua_run_plan', 'cua_draw_path']) {
      assert.match(f.guard({ name: next, toolStep }), /Inspect the prior failure/)
      assert.equal(f.guard({ name: next, toolStep: {} }), undefined)
    }
    assert.equal(f.guard({ name: 'cua_ocr', toolStep }), undefined)
  }
  const alreadyFrontStep = {}
  await f.emit('tools/result', { toolStep: alreadyFrontStep, name: 'cua', arguments: { method: 'activate' }, agent: f.a },
    { isError: false, value: { dispatched: false, foregroundChanged: false } })
  assert.equal(f.guard({ name: 'cua', arguments: { method: 'pressKey' }, toolStep: alreadyFrontStep }), undefined)
})

test('a grant lost after watch releases capture without posting a plan', async () => {
  const f = fixture(), request = f.native.request.bind(f.native)
  f.native.request = (...args) => {
    if (args[0] === 'watch') f.flags.revoked = true
    return request(...args)
  }
  await f.bind()
  assert.equal((await f.run()).code, 'APP_ACCESS_REVOKED')
  assert.deepEqual(f.calls.map(([cmd]) => cmd), ['owner', 'watch', 'release'])
})
