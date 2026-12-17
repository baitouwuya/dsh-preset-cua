import { installPlanGuard } from './plan-guard.js'
import { liveCua } from './copilot-session.js'

// rc.2 has no native-root allow filter. Restrict inherited entries on the
// Agent (not its parent preset); the CUA program is an Agent-local inclusion.
export const name = 'cua-preset-tools'
export const inject = ['agents', 'agentPresets', 'tools']

export function apply(ctx) {
  installPlanGuard(ctx, agent => liveCua(ctx, agent))
  const restrictions = new Map()
  function release(agent) {
    restrictions.get(agent)?.()
    restrictions.delete(agent)
  }
  function sync(agent) {
    if (ctx.agentPresets.composedPreset(agent.ctx) !== 'cua') return release(agent)
    if (!restrictions.has(agent)) {
      const dispose = agent.ctx.get('tools').restrict({
        allow: ['ask_user_question', 'cua_draw_path', 'cua_find_color', 'cua_ocr', 'cua_act', 'cua_wait_settle', 'cua_run_plan'],
      })
      restrictions.set(agent, dispose)
    }
  }
  ctx.effect(() => () => { for (const agent of restrictions.keys()) release(agent) })
  ctx.on('agent/created', ({ agent }) => sync(agent))
  ctx.on('agent/disposed', ({ agent }) => release(agent))
  ctx.on('agent-preset/selected', id => {
    const agent = ctx.agents.get(id)
    if (agent) sync(agent)
  })
  for (const agent of ctx.agents.list()) sync(agent)
}
