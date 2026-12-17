// Present the provider's complete rules without a separate skill tool turn.
export const name = 'cua-preset-rules'
export const inject = ['skills', 'systemPrompt']

const planRules = `
Use cua_run_plan for predictable foreground sequences on a window observed through cua_run_code. DSH system input must already be approved in this session. Use before.ocr to check a branch and expect.ocr or colorMatch before the next dependent input. Settled alone only verifies quiet pixels. Prefer clickOcr when screenshot scale differs from watch pixels.
On failure inspect failedStep, dirtyRect, OCR and any attached crop. Observe again before replanning. Earlier steps may have taken effect, including on transport loss. Never replay blindly or switch helpers to bypass a refusal.
User instructions may arrive from speech recognition (ASR); silently resolve obvious homophones or app/UI name typos against the active window and conversation context.`

export function apply(ctx) {
  const order = ctx.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE')
  ctx.on('system-prompt/assemble', async (_, { signal }, next) => {
    const prompt = await next()
    const skill = await ctx.skills.get('computer-use', { signal })
    if (skill?.provider !== 'dsh-cua' || !skill.content.trim()) {
      throw new Error('CUA needs Computer Use enabled and the native provider’s offerSkill: true')
    }
    const rules = { name: 'cua-preset:rules', order, text: skill.content + planRules, interpolate: false }
    return { ...prompt, sections: [...prompt.sections, rules] }
  })
}
