import { createSessions, paused } from './copilot-session.js'
import { createVoice } from './copilot-voice.js'
import { createContextPolicy } from './context-policy.js'
import { controlRoute } from './copilot-http.js'
import { saveSettings } from './copilot-settings.js'

export const name = 'cua-copilot'
export const inject = ['agents', 'agentPresets', 'sessionController', 'speechController', 'tokenMeter', 'configEditor', 'webServer']

export function apply(ctx) {
  const lifetime = new AbortController()
  const settings = () => {
    const value = ctx.get('cuaCopilotSettings')
    if (!value) throw new Error('CUA settings are not active')
    return value
  }
  const sessions = createSessions(ctx)
  const voice = createVoice(ctx, sessions, settings)
  const policy = createContextPolicy(ctx, settings, lifetime.signal)
  const copilot = {
    settings,
    pin: sessions.pin,
    startOrFocusCua: sessions.start,
    submitAudioBuffer: voice.submitAudioBuffer,
    triggerStop() {
      voice.stop()
      ctx.emit('cua-copilot/stop')
    },
    async configure(patch) {
      await saveSettings(ctx, patch)
      const next = settings()
      if (!next.enabled) voice.discard()
      ctx.emit('cua-copilot/settings', next)
    },
    sendReview: voice.sendReview,
    compact: () => policy.compact(sessions.target(), true),
    setHelperState(state, captureId, error) {
      if (state === 'listening') return voice.begin()
      if (state === 'error') return voice.fail(captureId, error)
      if (state !== 'idle') throw new Error('Unknown capture state')
      voice.discard(captureId)
    },
    async getStatus() {
      const agent = sessions.current()
      const context = agent && await policy.stats(agent)
      return { settings: settings(), sessionId: agent?.id, paused: !!agent && paused(ctx, agent),
        context, ...voice.snapshot() }
    },
  }
  ctx.provide('cuaCopilot', copilot)
  ctx.effect(() => ctx.webServer.register(controlRoute(ctx, copilot)))
  ctx.effect(() => () => { lifetime.abort(); voice.discard() })
}
