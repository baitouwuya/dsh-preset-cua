// Present the provider's complete rules without a separate skill tool turn.
export const name = 'cua-preset-rules'
export const inject = ['skills', 'systemPrompt']

const planRules = `
Tool boundaries: cua_ocr, cua_find_color, cua_act, cua_draw_path, cua_wait_settle and cua_run_plan are top-level tools — NEVER call them as globals inside cua_run_code. List windows via app.getWindows() (there is no cua.listWindows()).
Fast drawing workflow on macOS: for generic drawing requests ("画图软件" / "draw"), open Apple Freeform (com.apple.freeform) directly without searching app lists. Batch setup (activate -> create board -> toggle drawing tools -> select pen) in ONE cua_run_code call instead of taking a screenshot after every single button click. For multi-color drawings, open the color palette ONCE, record all needed swatch coordinates in one pass, and reuse them instead of taking a screenshot for every color switch. For curves or dashed trails, pass shapes:[{ kind:"bezier", controlPoints:[...], dashed:true }] directly inside cua_draw_path instead of writing a separate JS script to compute coordinates.
Local media and files: when inspecting a local video file, extract 4-6 keyframes (or use a quick preview) instead of taking 15+ sequential playback screenshots and OCR calls. To locate or open local files/screen recordings (e.g. ~/Desktop, ~/Library/ScreenRecordings, or recent temp recordings), use fast Node/shell checks (fs/mdfind) and \`open -a "QuickTime Player" <path>\` directly instead of repeatedly triggering Finder AXOpen. Never close, hide, or minimize unrelated user windows unless explicitly asked.
Stay fast in long sessions: even after compaction, continue using cua_act directly for simple scrolling, keys, and clicks, and cua_wait_settle instead of blind setTimeout waits in cua_run_code.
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
