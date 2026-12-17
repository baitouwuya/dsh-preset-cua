import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const executable = fileURLToPath(new URL('../bin/cua-cerebellum-macos', import.meta.url))

// One handle is one execution epoch. A broken transport permanently poisons that
// epoch: even if no reply arrived, input might already have reached the desktop.
export function createCerebellum(ctx, { binary = executable, spawn = spec => ctx.subprocess.spawn(spec), graceMs = 500 } = {}) {
  const handle = spawn({ argv: [binary], cwd: dirname(binary), graceMs,
    stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' } })
  const boot = Promise.withResolvers(), pending = new Map()
  let sequence = 0, ready = false, fault, closing, buffer = '', kill
  const startup = setTimeout(() => fail('Missing ready handshake'), 10000)
  // Consumers can either await ready or use request() directly.
  boot.promise.catch(() => {})

  function fail(reason, terminate = true) {
    if (fault) return
    clearTimeout(startup)
    fault = Object.assign(new Error(`Cerebellum transport closed: ${reason}`), { code: 'TRANSPORT_LOST' })
    boot.reject(fault)
    for (const slot of pending.values()) { slot.clean(); slot.reject(fault) }
    pending.clear()
    if (terminate) handle.terminate()
  }
  function receive(line) {
    let msg
    try { msg = JSON.parse(line) } catch { return fail('Malformed JSON') }
    if (!ready) {
      if (msg?.type !== 'ready' || !Number.isInteger(msg.pid) || msg.pid <= 0) return fail('Invalid ready handshake')
      clearTimeout(startup)
      ready = true
      boot.resolve(msg)
      return
    }
    const slot = pending.get(msg?.id)
    if (!slot || typeof msg.ok !== 'boolean') return fail('Unexpected response')
    pending.delete(msg.id)
    slot.clean()
    if (msg.ok) slot.resolve(msg)
    else slot.reject(Object.assign(new Error(msg.reason), { code: msg.code, details: msg }))
  }
  function read(chunk) {
    buffer += chunk
    let end
    while (!fault && (end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end)
      buffer = buffer.slice(end + 1)
      if (line.length > 2 ** 22) return fail('Oversized response')
      receive(line)
    }
    if (buffer.length > 2 ** 22) fail('Unterminated response')
  }
  function send(cmd, fields, signal) {
    const id = String(++sequence)
    const result = boot.promise.then(() => {
      if (fault) throw fault
      if (closing && cmd !== 'quit') throw new Error('Cerebellum disposing')
      signal?.throwIfAborted()
      const line = JSON.stringify({ ...fields, id, cmd }) + '\n'
      const slot = Promise.withResolvers()
      const abort = () => { void cancel(id).catch(() => {}) }
      const deadline = Number.isInteger(fields.timeoutMs) && fields.timeoutMs <= 120000 && fields.timeoutMs > 0
        ? fields.timeoutMs : 30000
      let timer = setTimeout(() => fail(`No terminal reply to ${cmd}`), deadline + 3000)
      slot.stopping = () => {
        clearTimeout(timer)
        timer = setTimeout(() => fail(`No cancellation settlement for ${cmd}`), 2000)
      }
      if (cmd === 'cancel') {
        slot.stopping()
        pending.get(fields.requestId)?.stopping()
      }
      slot.clean = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort) }
      pending.set(id, slot)
      signal?.addEventListener('abort', abort, { once: true })
      try { handle.stdin.write(line) } catch (error) { fail(error.message) }
      return slot.promise
    })
    return Object.assign(result, { id })
  }
  function request(cmd, fields = {}, { signal } = {}) {
    if (['cancel', 'release', 'quit'].includes(cmd)) throw new TypeError('Use cancel(), release() or dispose()')
    return send(cmd, fields, signal)
  }
  // Never wait behind the action. The cancel ack is NOT the terminal result of the action.
  function cancel(requestId) { return send('cancel', { requestId }) }
  function release(windowId) { return send('release', { windowId }) }
  function exit() { handle.terminate() }
  const done = handle.done.then(outcome => fail(`exit ${outcome.signal ?? outcome.exitCode}`, false),
    error => fail(error.message, false)).finally(() => {
    clearTimeout(kill)
    process.off('exit', exit)
  })
  process.once('exit', exit)
  if (!handle.stdin || !handle.stdout) fail('Missing managed pipes')
  else {
    handle.stdin.on('error', error => fail(error.message))
    handle.stdout.on('error', error => fail(error.message))
    handle.stdout.setEncoding('utf8').on('data', read)
    handle.stdout.on('end', () => { if (!closing) fail('Unexpected EOF') })
  }
  function dispose() {
    if (closing) return closing
    closing = done
    if (!fault) {
      kill = setTimeout(() => handle.terminate(), graceMs)
      void send('quit', {}).then(() => handle.stdin.end(), () => {})
    }
    return closing
  }
  return { ready: boot.promise, request, cancel, release, dispose }
}
