import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import { readFile } from 'node:fs/promises'
import { setImmediate as tick } from 'node:timers/promises'
import { defaults } from '../lib/copilot-settings.js'

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url)))
const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')

// Run the actual browser artifact with one mounted component and DSH's loader/slot boundaries.
function desktop() {
  const slots = {}, effects = [], calls = [], opened = [], hooks = [], events = {}, mounted = []
  const status = { settings: defaults,
    sessionId: 'desk', state: 'idle', context: { tokens: 345, retainedImages: 2, turnsSinceCompact: 4, compactionsCount: 1, cacheHitPct: 90 } }
  let plugin, cursor, selection = 'desk', active = 'zh', subscriber, style
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState(initial) {
      const pos = cursor++
      if (!(pos in hooks)) hooks[pos] = initial
      return [hooks[pos], value => { hooks[pos] = typeof value === 'function' ? value(hooks[pos]) : value }]
    },
    useEffect(fn) { const i = cursor++; if (!hooks[i]) { hooks[i] = true; mounted.push(fn()) } },
    useRef(initial) { return hooks[cursor++] ??= { current: initial } },
  }
  const sandbox = {
    window: { __ModuleLoader__: { load: entry => { assert.equal(entry.id, pkg.name); plugin = entry.factory(id => {
      assert.equal(id, 'react'); return react
    }) } } },
    document: { createElement: () => ({ remove() { style = undefined } }), head: { appendChild: s => { style = s } } },
    setInterval: fn => { events.poll = fn }, clearInterval: () => { delete events.poll },
    console,
    async fetch(path, opts) {
      assert.equal(path, '/cua-copilot')
      const body = opts.body && JSON.parse(opts.body)
      if (body) calls.push(body)
      return { ok: true, json: async () => body ? { sessionId: 'launch', compacted: true } : status }
    },
  }
  vm.runInNewContext(source, sandbox)
  const services = {
    slots: { inject: (_, fn) => fn(), register(options, component) {
      slots[options.name] = { options, component }; return () => { delete slots[options.name] }
    } },
    locale: { getLocale: () => ({ active }) }, uiWorkspace: { openSession: id => opened.push(id) },
    uiSession: { adapter: { current: { getSnapshot: () => ({ key: selection }), subscribe: fn => {
      subscriber = fn; return () => { subscriber = undefined }
    } } } },
  }
  plugin.apply({ get: key => services[key], effect: fn => { effects.push(fn()) } })
  function render() {
    cursor = 0
    const tree = slots.main.component(slots.main.options.inject()), all = []
    function walk(node) { if (node?.children) { all.push(node); node.children.forEach(walk) } }
    walk(tree)
    return { all, text: all.flatMap(el => el.children.filter(x => typeof x === 'string')).join(' '),
      button: text => all.find(el => el.type === 'button' && el.children.includes(text)).props }
  }
  return { slots, events, calls, opened, status, render, style: () => style,
    select: id => { selection = id; subscriber() }, english: () => { active = 'en' },
    dispose() { for (const fn of [...effects, ...mounted].reverse()) fn() } }
}

test('manifest, bilingual main/sidebar pairing, main-view pinning and disposal', () => {
  assert.equal(pkg.exports['./client'], './lib/client.js'); assert.equal(pkg.dsh.client.platform, 'web')
  const f = desktop(), row = f.slots['sidebar.panellist']
  assert.equal(row.options.id, f.slots.main.options.key)
  assert.equal(row.component({ size: 16 }).type, 'svg')
  assert.equal(row.options.label(), '操控电脑'); f.english(); assert.equal(row.options.label(), 'Desktop Control')
  f.select('desk'); f.select('next')
  assert.deepEqual(f.calls, [{ action: 'pin', sessionId: 'desk' }, { action: 'pin', sessionId: 'next' }])
  assert.match(f.style().textContent, /--dsw-alias/)
  f.dispose(); assert.equal(f.style(), undefined); assert.deepEqual(f.slots, {})
})

test('renders telemetry, controls, configuration edits and actual GUI navigation', async () => {
  const f = desktop(); f.render(); await tick()
  const view = f.render()
  assert.match(view.text, /就绪/); assert.match(view.text, /345/); assert.match(view.text, /90%/)
  const controls = view.all.filter(x => x.props.name)
  assert.deepEqual(controls.map(c => c.props.name).sort(), Object.keys(defaults).sort())
  controls.find(x => x.props.name === 'compactTokenThreshold').props.onChange({ target: { value: '52000' } })
  f.render().all.find(x => x.type === 'form').props.onSubmit({ preventDefault() {} }); await tick()
  assert.deepEqual(f.calls.at(-1), { action: 'settings', settings: { compactTokenThreshold: 52000 } })
  await view.button('打开操控会话').onClick(); await view.button('desk').onClick()
  assert.deepEqual(f.opened, ['launch', 'desk'])
  await view.button('立即压缩').onClick(); assert.equal(f.calls.at(-1).action, 'compact')
  await view.button('新建会话').onClick(); assert.equal(f.calls.at(-1).fresh, true)
  f.status.state = 'executing'
  assert.match(f.render().text, /执行中/); await f.render().button('立即停止').onClick()
  assert.equal(f.calls.at(-1).action, 'stop'); f.dispose()
})
