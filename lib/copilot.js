import { createSessions, paused } from './copilot-session.js'
import { createApprovals } from './copilot-approvals.js'
import { createAsrCorrector } from './copilot-asr-correct.js'
import { createSttProviders } from './copilot-stt-providers.js'
import { createVoice } from './copilot-voice.js'
import { createContextPolicy } from './context-policy.js'
import { controlRoute } from './copilot-http.js'
import { saveSettings } from './copilot-settings.js'

export const name = 'cua-copilot'
export const inject = ['agents', 'agentPresets', 'sessionController', 'speechController', 'tokenMeter', 'configEditor', 'webServer', 'typertGateway', 'connection']

export function apply(ctx) {
  const lifetime = new AbortController()
  const settings = () => {
    const value = ctx.get('cuaCopilotSettings')
    if (!value) throw new Error('CUA settings are not active')
    return value
  }
  const cancelPlan = agent => ctx.get('cuaPlans')?.stop(agent)
  const sessions = createSessions(ctx, cancelPlan)
  const approvals = createApprovals(ctx, sessions, () => ctx.get('cuaCopilotSettings'), lifetime.signal)
  const corrector = createAsrCorrector(ctx, settings)
  const sttProviders = createSttProviders(ctx, settings)
  const voice = createVoice(ctx, sessions, settings, approvals, corrector, sttProviders)
  const policy = createContextPolicy(ctx, settings, lifetime.signal)
  // Keep the widget independent of history scans and token metering.
  let last = voice.liveStatus()
  function publish() {
    approvals.refresh()
    const next = voice.liveStatus()
    if (last.state === next.state && last.error === next.error && last.lastTranscript === next.lastTranscript) return
    last = next
    ctx.emit('cua-copilot/status', next)
  }
  for (const event of ['agent/status', 'agent/inbox/claimed', 'agent/created', 'agent/disposed', 'agent-preset/selected']) {
    ctx.on(event, publish)
  }
  async function track(job) {
    publish()
    try { return await job } finally { publish() }
  }
  const copilot = {
    settings,
    currentApproval: approvals.current,
    answerApproval: approvals.answer,
    beginWidgetCapture: displayedId => { try { return voice.begin(displayedId) } finally { publish() } },
    liveStatus: voice.liveStatus,
    pin(id) { const result = sessions.pin(id); publish(); return result },
    startOrFocusCua: fresh => track(sessions.start(fresh)),
    submitAudioBuffer: (...args) => track(voice.submitAudioBuffer(...args)),
    triggerStop() {
      const settled = cancelPlan()
      voice.stop()
      ctx.emit('cua-copilot/stop')
      publish()
      return settled
    },
    async configure(patch) {
      await saveSettings(ctx, patch)
      const next = settings()
      sttProviders.notify()
      if (!next.enabled || (!next.voiceApproval && approvals.current())) voice.discard()
      approvals.refresh(true)
      ctx.emit('cua-copilot/settings', next)
      publish()
    },
    sendReview: () => track(voice.sendReview()),
    compact: () => policy.compact(sessions.target(), true),
    setHelperState(state, captureId, error) {
      try {
        if (state === 'listening') return voice.begin()
        if (state === 'error') return voice.fail(captureId, error)
        if (state !== 'idle') throw new Error('Unknown capture state')
        voice.discard(captureId)
      } finally { publish() }
    },
    async getStatus() {
      const agent = sessions.current()
      const context = agent && await policy.stats(agent)
      return { settings: settings(), sessionId: agent?.id, paused: !!agent && paused(ctx, agent),
        context, approval: approvals.forSidebar(), ...voice.snapshot() }
    },
  }
  ctx.provide('cuaCopilot', copilot)
  ctx.effect(() => sttProviders.registerWithHost())
  ctx.effect(() => ctx.webServer.register(controlRoute(ctx, copilot)))
  ctx.effect(() => async () => { lifetime.abort(); voice.discard(); await Promise.allSettled([cancelPlan(), sttProviders.dispose()]) })
}
