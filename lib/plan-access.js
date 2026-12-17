import { AsyncLocalStorage } from 'node:async_hooks'

export function refusal(code, message) { return Object.assign(new Error(message), { code }) }

// SystemInputControl is private and scoped to a live Agent/provider instance.
// Bind a successful real provider call to its actual input route. Submit by
// itself (also emitted for failed native calls) and app-cast rows cannot grant access.
export function trackProvider(ctx, isCua) {
  const agents = new WeakMap(), calls = new AsyncLocalStorage()
  ctx.on('cua/operation-submit', event => {
    const call = calls.getStore()
    if (call && call.exec.agent.id === event.sessionId && event.method === call.exec.arguments.method && event.target) {
      call.submitted = event
    }
  })
  ctx.on('tools/execute', (exec, next) => {
    if (exec.name !== 'cua' || exec.host || !exec.definition || !isCua(exec.agent)) return next()
    const call = { exec }
    return calls.run(call, async () => {
      const result = await next()
      const evt = call.submitted, params = exec.arguments.params
      if (result.isError || result.value?.dispatched === false) {
        if (exec.arguments.method === 'getApp') agents.delete(exec.agent)
        return result
      }
      const selected = exec.arguments.method === 'getApp' && result.value?.appHandle
      if (!selected && (!evt || !params?.appHandle)) return result
      const prior = agents.get(exec.agent)
      const same = prior?.definition === exec.definition
      const appHandle = selected || params.appHandle
      const visible = exec.arguments.method === 'listWindows' && Array.isArray(result.value)
        ? result.value.filter(w => w.isOnScreen) : []
      const observed = evt?.target.windowId ?? result.value?.focusedWindowId ?? (visible.length === 1 ? visible[0].windowId : undefined)
      agents.set(exec.agent, { definition: exec.definition, appHandle,
        inputApproved: (evt?.useSystemInput === true && result.value?.dispatched === true) || (same && prior.inputApproved),
        windowId: observed ?? (same && prior.appHandle === appHandle ? prior.windowId : undefined) })
      return result
    })
  })
  return {
    forget: agent => agents.delete(agent),
    bind(exec, args) {
      const binding = agents.get(exec.agent)
      if (!binding?.inputApproved) throw refusal('SYSTEM_INPUT_APPROVAL_REQUIRED',
        'This session needs a successful DSH window operation with useSystemInput:true on the provider’s approved system-input route.')
      const windowId = args.windowId ?? Number(binding.windowId)
      if (!Number.isSafeInteger(windowId) || windowId <= 0 || (args.pid !== undefined && (!Number.isSafeInteger(args.pid) || args.pid <= 0))) {
        throw refusal('WINDOW_REQUIRED', 'Select an authorized window in cua_run_code or supply its numeric windowId and pid.')
      }
      return { windowId, async verify(signal) {
        if (agents.get(exec.agent) !== binding) throw refusal('TARGET_CHANGED', 'CUA target changed during admission')
        // Same provider revalidation used by dsh-cua-macos/recent-activity.ts.
        const request = { method: 'listWindows', params: { appHandle: binding.appHandle } }
        const windows = await binding.definition.execute(request, { ...exec, name: 'cua', arguments: request, signal })
        signal.throwIfAborted()
        if (agents.get(exec.agent) !== binding) throw refusal('TARGET_CHANGED', 'CUA target changed during admission')
        if (!windows.some(w => w.windowId === String(windowId) && w.isOnScreen)) {
          throw refusal('WINDOW_UNAUTHORIZED', 'Window is not visible on the current authorized application handle.')
        }
      } }
    },
  }
}
