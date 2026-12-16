// Present the provider's complete rules without a separate skill tool turn.
export const name = 'cua-preset-rules'
export const inject = ['skills', 'systemPrompt']

export function apply(ctx) {
  const order = ctx.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE')
  ctx.on('system-prompt/assemble', async (_, { signal }, next) => {
    const prompt = await next()
    const skill = await ctx.skills.get('computer-use', { signal })
    if (skill?.provider !== 'dsh-cua' || !skill.content.trim()) {
      throw new Error('CUA needs Computer Use enabled and the native provider’s offerSkill: true')
    }
    const rules = { name: 'cua-preset:rules', order, text: skill.content, interpolate: false }
    return { ...prompt, sections: [...prompt.sections, rules] }
  })
}
