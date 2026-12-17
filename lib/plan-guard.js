const mutations = new Set(['cua_run_plan', 'cua_act', 'cua_draw_path', 'cua_run_code'])
const observations = new Set(['getCapabilities', 'listApps', 'findApps', 'listWindows', 'getState', 'getHeldInputs', 'releaseHeldInputs',
  'screenshot', 'listActions', 'getActionSchema'])

export function mutatesDesktop(exec) {
  return mutations.has(exec.name) || (exec.name === 'cua' && !observations.has(exec.arguments?.method))
}

export function installPlanGuard(ctx, isCua) {
  const failed = new WeakSet()
  ctx.tools.guard(exec => {
    if (failed.has(exec.toolStep) && mutatesDesktop(exec)) {
      return 'Desktop input stopped for this tool step. Inspect the prior failure and observe fresh state before further actions.'
    }
  })
  ctx.on('tools/result', (exec, result) => {
    const noopActivate = exec.name === 'cua' && exec.arguments?.method === 'activate' && !result.isError
    if (exec.toolStep && isCua(exec.agent) && mutatesDesktop(exec) &&
        (result.isError || result.value?.ok === false || result.value?.abortedByEscape === true ||
          (!noopActivate && result.value?.dispatched === false))) failed.add(exec.toolStep)
  })
}
