import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createCerebellum } from '../lib/cerebellum.js'

// Real child and pipes. IPC is only a witness for dispatch order, never the command transport.
const fake = `
 const readline = require('node:readline')
 const write = data => process.stdout.write(JSON.stringify(data) + '\\n')
 const held = new Map()
 process.stdout.write('{"type":"rea')
 setImmediate(() => process.stdout.write('dy","pid":' + process.pid + '}\\n'))
 readline.createInterface({input:process.stdin}).on('line', line => {
   const m=JSON.parse(line), {id,cmd}=m
   process.send(m)
   switch(cmd) {
     case 'run_plan': case 'ocr': case 'wait_settle': held.set(id,m); return
     case 'cancel':
       write({id,ok:true,cancelled:held.has(m.requestId)})
       if(held.delete(m.requestId)) write({id:m.requestId,ok:false,code:'CANCELLED',failedStep:1,reason:'停止'})
       return
     case 'release':
       for(const key of held.keys()) write({id:key,ok:false,code:'CANCELLED',reason:'released'})
       held.clear(); write({id,ok:true,windowId:m.windowId});return
     case 'act': process.exit(9);return
     case 'bad': process.stdout.write('oops\\n');return
     case 'unknown':write({id:'bogus',ok:true});return
     case 'quit':
       if (process.env.STUCK) return
       write({id,ok:true}); process.exitCode=0; process.disconnect();return
     case 'unicode': {
       const buf=Buffer.from(JSON.stringify({id,ok:true,text:'开始'})+'\\n')
       const cut=buf.indexOf('开')+1
       process.stdout.write(buf.subarray(0,cut));setTimeout(()=>process.stdout.write(buf.subarray(cut)),15);return
     }
     default:write({id,ok:true,cmd})
   }
 })
`
function fixture(t, stuck = false) {
  let child, starts = 0, terminated = 0
  const messages = []
  const service = createCerebellum(null, { binary: process.execPath, graceMs: stuck ? 80 : 500,
    spawn(spec) {
      starts++
      assert.deepEqual(spec.argv, [process.execPath])
      assert.deepEqual(spec.stdio, { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' })
      child = spawn(process.execPath, ['-e', fake], { stdio: ['pipe', 'pipe', 'inherit', 'ipc'], env: stuck ? { STUCK: '1' } : {} })
      child.on('message', msg => messages.push(msg))
      const done = once(child, 'close').then(([exitCode, signal]) => ({ exitCode, signal }))
      return { stdin: child.stdin, stdout: child.stdout, done, terminate() { terminated++; child.kill('SIGTERM') } }
    } })
  t.after(() => service.dispose())
  return { service, messages, child, starts: () => starts, terminated: () => terminated }
}

test('split handshake and UTF-8 data, ping ahead of held request, correlated fail-fast cancellation', async t => {
  const { service: c, child, messages } = fixture(t)
  const plan = c.request('run_plan', { steps: [] })
  const failed = assert.rejects(plan, e => e.code === 'CANCELLED' && e.details.failedStep === 1 && e.message === '停止')
  assert.equal((await c.ready).pid, child.pid)
  assert.equal((await c.request('ping')).cmd, 'ping')
  assert.equal((await c.request('unicode')).text, '开始')
  assert.equal((await c.cancel(plan.id)).cancelled, true)
  await failed
  assert.equal((await c.cancel(plan.id)).cancelled, false)
  await c.dispose()
  assert.deepEqual(messages.map(x => x.cmd), ['run_plan', 'ping', 'unicode', 'cancel', 'cancel', 'quit'])
})

test('AbortSignal before dispatch posts nothing; during OCR sends a separate cancel and waits for terminal reply', async t => {
  const { service: c, child, messages } = fixture(t)
  await assert.rejects(c.request('act', {}, { signal: AbortSignal.abort() }), { name: 'AbortError' })
  const controller = new AbortController()
  const received = once(child, 'message')
  const op = c.request('ocr', {}, { signal: controller.signal })
  await received
  controller.abort()
  await assert.rejects(op, { code: 'CANCELLED' })
  assert.deepEqual(messages.map(m => m.cmd), ['ocr', 'cancel'])
  assert.equal(messages[1].requestId, op.id)
})

test('release interrupts a settle and preserves window identity', async t => {
  const { service: c } = fixture(t)
  const cancelled = assert.rejects(c.request('wait_settle', { windowId: 7 }), { code: 'CANCELLED' })
  assert.equal((await c.release(7)).windowId, 7)
  await cancelled
})

for (const cmd of ['act', 'bad', 'unknown']) {
  test(`${cmd}: exit, invalid framing or unknown correlation fails every pending operation without replay`, async t => {
    const { service: c, starts, messages } = fixture(t)
    const failed = { code: 'TRANSPORT_LOST' }
    await Promise.all([assert.rejects(c.request('run_plan'), failed), assert.rejects(c.request(cmd), failed)])
    await assert.rejects(c.request('act'), failed)
    await c.dispose()
    assert.equal(starts(), 1)
    assert.equal(messages.filter(m => m.cmd === 'run_plan').length, 1)
  })
}

test('dispose escalates ignored quit to SIGTERM once and rejects unconfirmed work', async t => {
  const { service: c, child, terminated } = fixture(t, true)
  await c.ready
  const rejected = assert.rejects(c.request('run_plan'), { code: 'TRANSPORT_LOST' })
  await once(child, 'message')
  await Promise.all([c.dispose(), c.dispose(), rejected])
  assert.equal(child.signalCode, 'SIGTERM')
  assert.equal(terminated(), 1)
})

test('shipped native executable: real handshake, ping, unbound refusal and graceful shutdown',
  { skip: process.platform !== 'darwin' || process.arch !== 'arm64' }, async t => {
    let proc, done
    const c = createCerebellum(null, { spawn({ argv, cwd }) {
      proc = spawn(argv[0], [], { cwd, stdio: ['pipe', 'pipe', 'inherit'] })
      done = once(proc, 'close').then(([exitCode, signal]) => ({ exitCode, signal }))
      return { stdin: proc.stdin, stdout: proc.stdout, done, terminate: () => proc.kill('SIGTERM') }
    } })
    t.after(() => c.dispose())
    assert.equal((await c.ready).pid, proc.pid)
    assert.equal((await c.request('ping')).pong, true)
    await assert.rejects(c.request('run_plan', { windowId: 1, generation: 'missing', steps: [] }), { code: 'WRONG_TARGET' })
    await assert.rejects(c.request('run_plan', { windowId: 1, generation: 'missing',
      steps: [{ action: { op: 'sleep', ms: 1 }, exepct: { kind: 'settled' } }] }), { code: 'INVALID_ARGUMENT' })
    await assert.rejects(c.request('watch', { windowId: 0, pid: 0 }), { code: 'INVALID_ARGUMENT' })
    assert.equal((await c.release(1)).ok, true)
    await c.dispose()
    assert.deepEqual(await done, { exitCode: 0, signal: null })
  })
