export const name = 'cua-copilot-settings'
export const defaults = Object.freeze({
  enabled: true, defaultEffort: 'low', maxRetainedImages: 10, keepRecentImages: 2,
  compactTokenThreshold: 70000, maxTurnsSinceCompact: 12,
  voiceHotkey: 'right_option', voiceTriggerMode: 'hold',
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
  if (!['low', 'off'].includes(values.defaultEffort)) throw new TypeError('Invalid defaultEffort')
  if (!['right_option', 'option+space', 'f5', 'off'].includes(values.voiceHotkey)) throw new TypeError('Invalid voiceHotkey')
  if (!['hold', 'toggle', 'hybrid'].includes(values.voiceTriggerMode)) throw new TypeError('Invalid voiceTriggerMode')
  return Object.freeze(values)
}

// Only this row and its model/image consumers reload on edits. The coordinator keeps its pin.
export function apply(ctx, config) {
  const validated = validateSettings(config)
  ctx.provide('cuaCopilotSettings', validated)
  ctx.emit?.('cua-copilot/settings', validated)
}

export async function saveSettings(ctx, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new TypeError('Expected settings object')
  const entry = ctx.configEditor.entries().find(row => row.options.id === name)
  if (!entry) throw new Error('CUA settings row unavailable')
  await ctx.configEditor.edit(entry, current => validateSettings({ ...current, ...patch }))
}
