export const name = 'cua-copilot-settings'
export const defaults = Object.freeze({
  enabled: true, floatingWidget: true, pttHotkey: 'right_option', micWarmMode: 'smart', autoSendVoice: true, voiceApproval: true,
  voiceCorrection: true, defaultEffort: 'low', maxRetainedImages: 10, keepRecentImages: 2,
  compactTokenThreshold: 70000, maxTurnsSinceCompact: 12, sttProvider: 'auto',
  qwenAsrModel: 'mlx-community/Qwen3-ASR-1.7B-8bit', customSttUrl: '', customSttModel: '', customSttApiKey: '',
})

export function validateSettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Expected settings object')
  const values = { ...defaults, ...input }
  for (const [key, value] of Object.entries(values)) {
    if (!Object.hasOwn(defaults, key) || typeof value !== typeof defaults[key]) throw new TypeError(`Invalid setting: ${key}`)
    if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < (key === 'keepRecentImages' ? 0 : 1))) {
      throw new TypeError(`Invalid threshold: ${key}`)
    }
  }
  if (values.maxTurnsSinceCompact < 2) throw new TypeError('Turn threshold must be at least two')
  if (values.keepRecentImages >= values.maxRetainedImages) throw new TypeError('keepRecentImages must be less than maxRetainedImages')
  if (!['smart', 'always', 'off'].includes(values.micWarmMode)) throw new TypeError('Invalid micWarmMode')
  if (!['low', 'off'].includes(values.defaultEffort)) throw new TypeError('Invalid defaultEffort')
  if (!['right_option', 'option+space', 'f5', 'off'].includes(values.pttHotkey)) throw new TypeError('Invalid pttHotkey')
  if (!['auto', 'qwen3-asr-local', 'custom-openai-stt', 'deepseek-asr', 'sensevoice-local'].includes(values.sttProvider)) {
    throw new TypeError('Invalid sttProvider: expected auto, qwen3-asr-local, custom-openai-stt, deepseek-asr or sensevoice-local')
  }
  if (!values.qwenAsrModel.trim()) throw new TypeError('Invalid qwenAsrModel')
  if (values.customSttUrl.trim()) {
    let parsed
    try { parsed = new URL(values.customSttUrl.trim()) } catch {}
    if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
      throw new TypeError('Invalid customSttUrl: expected http:// or https:// URL')
    }
  }
  return Object.freeze(values)
}

// Only this row and its model/image consumers reload on edits. The coordinator keeps its pin.
export function apply(ctx, config) {
  ctx.provide('cuaCopilotSettings', validateSettings(config))
}

export async function saveSettings(ctx, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new TypeError('Expected settings object')
  const entry = ctx.configEditor.entries().find(row => row.options.id === name)
  if (!entry) throw new Error('CUA settings row unavailable')
  await ctx.configEditor.edit(entry, current => validateSettings({ ...current, ...patch }))
}
