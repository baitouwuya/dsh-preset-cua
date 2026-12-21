import { createSessions, paused } from './copilot-session.js'
import { createContextPolicy } from './context-policy.js'
import { controlRoute } from './copilot-http.js'
import { saveSettings } from './copilot-settings.js'

export const name = 'cua-copilot'
export const inject = ['agents', 'agentPresets', 'sessionController', 'tokenMeter', 'configEditor', 'webServer']

export function apply(ctx) {
  const lifetime = new AbortController()
  const settings = () => {
    const value = ctx.get('cuaCopilotSettings')
    if (!value) throw new Error('CUA settings are not active')
    return value
  }
  const sessions = createSessions(ctx)
  const policy = createContextPolicy(ctx, settings, lifetime.signal)
  let unregisterVoice, voiceRef
  function syncVoiceHotkey(readyVoice) {
    if (readyVoice?.registerHotkey) voiceRef = readyVoice
    unregisterVoice?.()
    unregisterVoice = undefined
    const liveVoice = ctx.get?.('voiceEnhance')
    const voice = readyVoice?.registerHotkey ? readyVoice : liveVoice?.registerHotkey ? liveVoice : voiceRef
    if (!voice?.registerHotkey) return
    const current = settings()
    if (!current.enabled || !current.voiceHotkey || current.voiceHotkey === 'off') return
    unregisterVoice = voice.registerHotkey({
      id: name,
      label: '操控电脑',
      hotkey: current.voiceHotkey,
      triggerMode: current.voiceTriggerMode || 'hold',
      action: 'agent',
    })
  }
  const copilot = {
    settings,
    pin: sessions.pin,
    startOrFocusCua: sessions.start,
    triggerStop: sessions.stop,
    async configure(patch) {
      await saveSettings(ctx, patch)
      syncVoiceHotkey()
    },
    compact: () => policy.compact(sessions.target(), true),
    async getStatus() {
      const agent = sessions.current()
      const context = agent && await policy.stats(agent)
      return { settings: settings(), sessionId: agent?.id, paused: !!agent && paused(ctx, agent),
        context, state: agent?.status === 'running' ? 'executing' : 'idle' }
    },
  }
  ctx.provide('cuaCopilot', copilot)
  ctx.on?.('voice-enhance/ready', voice => syncVoiceHotkey(voice))
  ctx.on?.('internal/service', serviceName => { if (serviceName === 'voiceEnhance') syncVoiceHotkey() })
  ctx.on?.('cua-copilot/settings', () => syncVoiceHotkey())
  syncVoiceHotkey()
  ctx.effect(() => ctx.webServer.register(controlRoute(copilot)))
  ctx.effect(() => () => {
    lifetime.abort()
    unregisterVoice?.()
    unregisterVoice = undefined
    voiceRef = undefined
    return ctx.get('cuaPlans')?.stop()
  })
}
