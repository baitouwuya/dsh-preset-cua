// Context-aware ASR post-correction for desktop-control dictation.
// Uses lightweight in-memory session context (active app/window, recent screen OCR terms,
// and recent user transcripts) plus a fast low-effort DSH LLM call with a strict timeout
// and anti-hallucination guard. Never used for approval decisions.

const SYSTEM_PROMPT = [
  '你是语音识别（ASR）实时纠错器。根据当前桌面操作上下文，仅修正输入语音转写中的同音错字、近音错词、专有名词、应用名和界面术语。',
  '规则：',
  '1. 保持说话人的原意、语气和语序，绝不扩写、绝不回答、绝不解释、绝不添加新指令。',
  '2. 若原文已经正确或无法确定，原样返回。',
  '3. 只输出修正后的纯文本一行，不要加引号、前缀、Markdown 或任何说明。',
].join('\n')

export function normalizeSpeech(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, '')
}

function sanitizeOutput(raw, candidate) {
  if (typeof candidate !== 'string') return raw
  const line = candidate.split(/\r?\n/u).map(s => s.trim()).find(Boolean) ?? ''
  const unwrapped = line.replace(/^[「“"'`]+|[」”"'`]+$/gu, '').trim()
  const clean = normalizeSpeech(unwrapped)
  if (!clean) return raw
  // Reject explanatory/conversational hallucinations that balloon beyond a correction.
  if (clean.length > Math.max(Math.ceil(raw.length * 1.8) + 8, 40)) return raw
  if (/^(?:好的|明白|收到|当然|请问|修正后|纠正后|输出)[:：，, ]/u.test(clean) && !/^(?:好的|明白|收到|当然|请问)/u.test(raw)) {
    return raw
  }
  return clean
}

function selectFastestEffort(modelInfo) {
  const efforts = modelInfo?.reasoning?.efforts ?? []
  const off = efforts.find(e => e.id === 'off' || e.id === 'none')
  return (off ?? efforts[0])?.id
}

async function resolveRoute(ctx, agent) {
  const llm = ctx.get('llm')
  if (!llm?.prepareCall) return
  if (typeof llm.isModelInCatalog === 'function') {
    try {
      if (await llm.isModelInCatalog('deepseek-official', 'deepseek-flash')) {
        return { provider: 'deepseek-official', model: 'deepseek-flash' }
      }
    } catch {}
  }
  const current = agent?.model?.current?.()
  if (current?.provider && current?.model) return { provider: current.provider, model: current.model }
  const defaults = ctx.get('agentDefaultModel')?.currentSelection?.()
  if (defaults?.provider && defaults?.model) return { provider: defaults.provider, model: defaults.model }
}

function extractTerms(result) {
  const items = result?.value?.items ?? result?.value?.ocr
  if (!Array.isArray(items)) return []
  const seen = new Set(), out = []
  for (const item of items) {
    const t = typeof item?.text === 'string' ? item.text.trim() : ''
    if (!t || t.length > 24 || seen.has(t)) continue
    seen.add(t)
    out.push(t)
    if (out.length >= 16) break
  }
  return out
}

export function createAsrCorrector(ctx, settings, { timeoutMs = 900, cooldownMs = 120000 } = {}) {
  const memory = new WeakMap()
  let retryAt = 0

  function stateFor(agent) {
    if (!agent) return
    let entry = memory.get(agent)
    if (!entry) {
      entry = { app: undefined, window: undefined, recent: [], screenTerms: [] }
      memory.set(agent, entry)
    }
    return entry
  }

  ctx.on('cua/operation-submit', event => {
    const agent = event?.sessionId ? ctx.agents?.get?.(event.sessionId) : undefined
    const entry = stateFor(agent)
    if (!entry || !event?.target) return
    if (event.target.appName) entry.app = String(event.target.appName).slice(0, 60)
    else if (event.target.bundleId) entry.app = String(event.target.bundleId).slice(0, 60)
    if (event.target.windowTitle) entry.window = String(event.target.windowTitle).slice(0, 80)
    else if (event.target.title) entry.window = String(event.target.title).slice(0, 80)
  })

  ctx.on('tools/result', (exec, result) => {
    if (!exec?.agent || !['cua_ocr', 'cua_run_plan'].includes(exec.name)) return
    const terms = extractTerms(result)
    if (!terms.length) return
    const entry = stateFor(exec.agent)
    if (entry) entry.screenTerms = terms
  })

  function record(agent, text) {
    const clean = normalizeSpeech(text)
    const entry = stateFor(agent)
    if (!entry || !clean) return
    entry.recent.push(clean.slice(0, 80))
    if (entry.recent.length > 3) entry.recent.shift()
  }

  function contextFor(agent) {
    const entry = agent ? memory.get(agent) : undefined
    const title = typeof agent?.session?.title === 'string' ? agent.session.title.slice(0, 80) : undefined
    return {
      ...entry?.app && { app: entry.app },
      ...entry?.window && { window: entry.window },
      ...title && { session: title },
      ...entry?.recent?.length && { recent: [...entry.recent] },
      ...entry?.screenTerms?.length && { screenTerms: [...entry.screenTerms] },
    }
  }

  async function correct(agent, rawText, signal) {
    const raw = normalizeSpeech(rawText)
    if (!raw || raw.length < 2) return raw
    if (settings().voiceCorrection === false) return raw
    if (retryAt > Date.now()) return raw
    const llm = ctx.get('llm')
    if (!llm?.prepareCall) return raw

    const route = await resolveRoute(ctx, agent)
    if (!route) return raw

    const deadline = AbortSignal.timeout(timeoutMs)
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline
    try {
      const payload = { raw, ...contextFor(agent) }
      const call = await llm.prepareCall(
        { ...route, maxTokens: 120 },
        combined,
        (controls, modelInfo) => {
          const effort = selectFastestEffort(modelInfo)
          return effort === undefined ? controls : { ...controls, reasoningEffort: effort }
        },
      )
      const options = {
        ...call.config,
        messages: [{ role: 'user', content: [{ type: 'text', text: JSON.stringify(payload) }] }],
        system: SYSTEM_PROMPT,
        ...agent?.id && { sessionId: agent.id },
        purpose: 'asr-correction',
        signal: combined,
      }
      let out = '', finishedOk = true
      for await (const chunk of call.stream(options)) {
        combined.throwIfAborted()
        if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') out += chunk.text
        else if (chunk?.type === 'block-end' && chunk.block?.type === 'text' && !out && typeof chunk.block.text === 'string') {
          out = chunk.block.text
        } else if (chunk?.type === 'finish' && !['stop', 'max-tokens'].includes(chunk.reason?.kind)) {
          finishedOk = false
        }
      }
      if (!finishedOk) return raw
      return sanitizeOutput(raw, out)
    } catch (err) {
      if (signal?.aborted) throw err
      if (!deadline.aborted) retryAt = Date.now() + cooldownMs
      return raw
    }
  }

  return { correct, record, contextFor }
}
