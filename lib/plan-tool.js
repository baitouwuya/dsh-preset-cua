import { readFile, unlink } from 'node:fs/promises'
import { createCerebellum } from './cerebellum.js'
import { liveCua, paused } from './copilot-session.js'
import { refusal, trackProvider } from './plan-access.js'
import { mutatesDesktop } from './plan-guard.js'
import { planParameters } from './plan-schema.js'

export const name = 'cua-plan-engine'
export const inject = ['tools', 'agents', 'agentPresets', 'cuaAccess', 'cuaPrograms', 'subprocess']

async function diagnostic(ctx, err, started) {
  const { failedStep, dirtyRect, ocr, elapsedMs, jpegPath, evidenceError } = err.details ?? {}
  const code = err.name === 'AbortError' ? 'CANCELLED' : err.code ?? 'PLAN_FAILED'
  const value = { ok: false, code, message: err.message, elapsedMs: elapsedMs ?? Date.now() - started,
    ...failedStep !== undefined && { failedStep }, ...dirtyRect && { dirtyRect }, ...ocr && { ocr }, ...evidenceError && { evidenceError } }
  if (jpegPath) {
    try {
      const store = ctx.get('attachments')
      if (!store) throw new Error('Attachment store unavailable')
      const [image] = await store.saveImages([{ data: await readFile(jpegPath), mediaType: 'image/jpeg' }])
      value.image = image
      const path = store.imageHostPath(image)
      if (path) value.jpegPath = path
    } catch (error) { value.evidenceError = error.message }
    finally { await unlink(jpegPath).catch(error => { value.evidenceError = error.message }) }
  }
  return value
}

export function createPlanService(ctx, makeEngine = createCerebellum) {
  const isCua = agent => liveCua(ctx, agent)
  const provider = trackProvider(ctx, isCua)
  let engine, active, disposed = false, otherInputs = 0
  function check(agent, signal) {
    signal.throwIfAborted()
    if (disposed || !isCua(agent) || agent.status !== 'running' || agent.session.header.origin === 'subagent') {
      throw refusal('SESSION_UNAVAILABLE', 'A running local CUA session with its own input authority is required.')
    }
    if (paused(ctx, agent)) throw refusal('MEMORY_PAUSED', 'Memory Guard paused this session.')
    if (ctx.cuaAccess.systemInputConfiguration().blocked !== false) throw refusal('SYSTEM_INPUT_BLOCKED', 'DSH blocks system input.')
  }
  // A second session may already be past its pre-execute guard. Take the
  // exclusion at dispatch as well; ownership lasts until release settles.
  ctx.on('tools/execute', async (exec, next) => {
    if (!mutatesDesktop(exec) || exec.name === 'cua_run_plan' || exec.host) return next()
    if (active) throw refusal('DESKTOP_BUSY', 'The resident plan owns desktop input.')
    otherInputs++
    try { return await next() } finally { otherInputs-- }
  })

  function stop(agent, reason = 'Host stopped the desktop plan') {
    if (!active || (agent && active.agent !== agent)) return
    active.controller.abort(refusal('CANCELLED', reason))
    return active.done.promise
  }
  async function execute(args, exec) {
    const started = Date.now(), agent = exec.agent
    let job, watch, monitor, result, retire = false
    try {
      check(agent, exec.signal)
      if (active || otherInputs) throw refusal('DESKTOP_BUSY', 'Another call owns desktop input. No plan was queued.')
      if (!args || typeof args !== 'object' || !Array.isArray(args.steps) || args.steps.length < 1 || args.steps.length > 64 ||
          Object.keys(args).some(key => !Object.hasOwn(planParameters.properties, key))) {
        throw refusal('INVALID_ARGUMENT', 'Expected 1–64 steps and only documented plan fields.')
      }
      if (exec.host) throw refusal('HOST_UNSUPPORTED', 'A local desktop is required.')
      const target = provider.bind(exec, args)
      job = active = { agent, controller: new AbortController(), done: Promise.withResolvers() }
      const signal = AbortSignal.any([job.controller.signal, exec.signal])
      const verify = async () => {
        check(agent, signal)
        await target.verify(signal)
        check(agent, signal)
      }
      // Memory Guard cancels the owning turn. Its standalone service exposes
      // isPaused(), but no pause event; also check while a native await is open.
      monitor = setInterval(() => {
        try { check(agent, signal) } catch (err) { job.controller.abort(err) }
      }, 50)
      await verify()
      engine ??= makeEngine(ctx)
      const call = (cmd, fields) => engine.request(cmd, fields, { signal })
      const { windowId } = target
      const { pid } = await call('owner', { windowId })
      if (args.pid !== undefined && args.pid !== pid) throw refusal('WRONG_TARGET', 'The requested PID does not own this window.')
      await verify()
      const { generation, width, height, bounds } = await call('watch', { windowId, pid })
      watch = { windowId, pid, generation, width, height, bounds }
      await verify()
      const { completed, elapsedMs } = await call('run_plan', { windowId, generation, steps: args.steps,
        timeoutMs: args.timeoutMs, saveJPEG: args.saveJPEG !== false })
      signal.throwIfAborted()
      result = { ok: true, completedSteps: completed, elapsedMs, watch }
    } catch (err) {
      retire = err.code === 'TRANSPORT_LOST'
      result = await diagnostic(ctx, err, started)
    } finally {
      clearInterval(monitor)
      if (job) {
        try {
          if (watch && !retire) await engine.release(watch.windowId)
        } catch (err) {
          retire = true
          if (result?.ok) result = await diagnostic(ctx, err, started)
          else result.releaseError = err.message
        } finally {
          try { if (retire) await engine?.dispose() }
          finally { if (retire) engine = undefined; active = undefined; job.done.resolve() }
        }
      }
    }
    return result
  }

  ctx.inject(['cuaInputPreference'], scope => scope.cuaInputPreference.onChange(() => {
    if (ctx.cuaAccess.systemInputConfiguration().blocked !== false) stop(undefined, 'DSH blocked system input')
  }))
  ctx.on('agent/disposed', ({ agent }) => { provider.forget(agent); return stop(agent) })
  ctx.on('agent-preset/selected', id => {
    const agent = ctx.agents.get(id)
    if (agent && !isCua(agent)) { provider.forget(agent); return stop(agent) }
  })
  ctx.on('agent/status', ({ agent, status }) => {
    if (status !== 'running' || paused(ctx, agent)) return stop(agent)
  })
  return { stop, tool: {
    name: 'cua_run_plan', description: 'Run 1–64 sequential guarded system inputs on the current authorized CUA window. Coordinates are full watch pixels, top-left. Use OCR targets when scale is unknown. Stop at the first failed assertion.',
    parameters: planParameters, execute,
    output: { schema: {}, render: (_args, { image, ...value }) => [
      { type: 'text', text: JSON.stringify(value) }, ...image ? [{ type: 'image', attachment: image }] : [],
    ] },
  }, async dispose() {
    disposed = true
    await stop()
    await engine?.dispose()
  } }
}

export function apply(ctx) {
  const plans = createPlanService(ctx)
  ctx.provide('cuaPlans', plans)
  ctx.effect(() => () => plans.dispose())
}
