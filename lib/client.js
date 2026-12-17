// DSH's zero-build web entry. React and the session binding belong to the desktop client.
window.__ModuleLoader__.load({
  id: '@local/dsh-preset-cua',
  factory(require) {
    const { createElement: h, useEffect, useRef, useState } = require('react')
    const panel = 'cua-copilot', route = '/cua-copilot'
    const phases = {
      idle: ['就绪', 'Ready'], listening: ['聆听中', 'Listening'], transcribing: ['转写中', 'Transcribing'],
      executing: ['执行中', 'Executing'], steering: ['纠偏中', 'Steering'], error: ['出错', 'Error'],
    }
    async function request(data, captureId) {
      const response = await fetch(route, data === undefined ? {} : {
        method: 'POST', headers: captureId ? { 'content-type': 'audio/wav', 'x-cua-capture': captureId }
          : { 'content-type': 'application/json' }, body: captureId ? data : JSON.stringify(data),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error)
      return result
    }

    function encodeWave(samples) {
      const buffer = new ArrayBuffer(44 + samples.length * 2), view = new DataView(buffer)
      function ascii(at, value) { for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i)) }
      ascii(0, 'RIFF'); ascii(8, 'WAVEfmt '); ascii(36, 'data')
      for (const [at, n] of [[4, buffer.byteLength - 8], [16, 16], [24, 16000], [28, 32000], [40, buffer.byteLength - 44]]) {
        view.setUint32(at, n, true)
      }
      for (const [at, n] of [[20, 1], [22, 1], [32, 2], [34, 16]]) view.setUint16(at, n, true)
      samples.forEach((v, i) => view.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, v * 32768)), true))
      return buffer
    }
    async function toWave(blob, limit) {
      const decoder = new OfflineAudioContext(1, 1, 16000)
      const decoded = await decoder.decodeAudioData(await blob.arrayBuffer())
      const output = new OfflineAudioContext(1, Math.min(decoded.length, limit * 16000), 16000)
      const source = output.createBufferSource()
      source.buffer = decoded
      source.connect(output.destination)
      source.start()
      return encodeWave((await output.startRendering()).getChannelData(0))
    }

    // A hold owns one capture id. Release before permission, blur, Stop and unmount must not leak a mic.
    function recorder(report, refresh) {
      let held
      function clean(job) {
        clearTimeout(job.timer)
        if (job.rec?.state === 'recording') job.rec.stop()
        job.stream?.getTracks().forEach(track => track.stop())
      }
      function cancel(job = held) {
        if (!job) return
        job.cancelled = true
        if (held === job) held = undefined
        clean(job)
        if (job.id) request({ action: 'discard', captureId: job.id }).then(refresh, report)
      }
      async function begin(limit) {
        if (held) return
        const job = held = {}
        try {
          job.id = (await request({ action: 'listen' })).captureId
          if (job.cancelled) return cancel(job)
          refresh()
          job.stream = await navigator.mediaDevices.getUserMedia({ audio: true })
          if (job.cancelled) return clean(job)
          const chunks = [], rec = job.rec = new MediaRecorder(job.stream)
          rec.ondataavailable = e => chunks.push(e.data)
          rec.onerror = e => { cancel(job); report(e.error) }
          rec.onstop = async () => {
            if (job.cancelled) return
            try {
              const wav = await toWave(new Blob(chunks, { type: rec.mimeType }), limit)
              if (!job.cancelled) await request(wav, job.id)
            } catch (e) { if (!job.cancelled) { cancel(job); report(e) } }
            finally { if (held === job) held = undefined; refresh() }
          }
          rec.start()
          job.timer = setTimeout(release, limit * 1000)
        } catch (e) { if (!job.cancelled) { cancel(job); report(e) } }
      }
      function release() {
        if (!held || held.released) return
        held.released = true
        if (!held.rec) cancel()
        else clean(held)
      }
      function blur() { if (held && !held.released) cancel() }
      return { begin, release, blur, cancel: () => cancel() }
    }

    function Icon({ size = 20 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
      h('path', { d: 'M3 9a9.3 9.3 0 0 1 18 0c-3-1.6-5.8-1.6-9 0-3.2-1.6-6-1.6-9 0Zm0 0 7 8m11-8-7 8M12 9v5' }),
      h('circle', { cx: 12, cy: 19, r: 2 }))
    }
    const css = `
    .cua-page{height:100%;min-height:0;overflow:auto;box-sizing:border-box;color:var(--dsw-alias-label-primary,#edf0f4);background:var(--dsw-alias-bg-layer-1,#15171a);font:14px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;--line:var(--dsw-alias-border-l1,#32363b);--muted:var(--dsw-alias-label-secondary,#a7afb9);--tint:color-mix(in srgb,currentColor 5%,transparent);--accent:#8be4c4}
    .cua-page *{box-sizing:border-box}.cua-page main{max-width:900px;margin:auto;padding:clamp(20px,5vw,56px) clamp(18px,4vw,48px) 60px}
    .cua-page header,.cua-row,.cua-actions,.cua-page label,.cua-mark{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
    .cua-page h1,.cua-page h2,.cua-page p{margin:0}.cua-page h1{font-size:26px;letter-spacing:-.7px;font-weight:650}.cua-page h2{font-size:15px;font-weight:620}
    .cua-page small,.cua-dim{color:var(--muted);font-size:12px}.cua-page button,.cua-page input,.cua-page select{font:inherit;color:inherit;background:transparent;border:1px solid var(--line);border-radius:8px;padding:7px 12px}
    .cua-page button,.cua-page select,.cua-page input[type=checkbox]{cursor:pointer}.cua-page button:hover:not(:disabled){background:var(--tint)}.cua-page :disabled{opacity:.42;cursor:default}
    .cua-page button:focus-visible,.cua-page input:focus-visible,.cua-page select:focus-visible{outline:2px solid #50b99c;outline-offset:3px}
    .cua-page .cua-pill{font-size:12px;display:inline-flex;align-items:center;gap:7px;padding:5px 10px;background:var(--tint);border-radius:20px}.cua-pill:before{content:'';width:7px;height:7px;border-radius:50%;background:#48bc95}.cua-pill[data-warn=true]:before{background:#e6a14c}
    .cua-actions{margin:26px 0 18px;justify-content:flex-start}.cua-actions button{min-height:43px;font-weight:550}.cua-page .cua-ptt{flex:1;min-width:170px;touch-action:none;user-select:none;background:var(--accent);color:#10372e;border:0;display:flex;align-items:center;gap:10px;justify-content:center}.cua-page .cua-ptt:hover:not(:disabled){background:#a2eed4}.cua-page .cua-ptt[aria-pressed=true]{background:#f6cb82}
    .cua-page .cua-stop,.cua-alert{color:var(--dsw-alias-state-error-primary,#ed7777)}.cua-page .cua-link{color:inherit;text-decoration:underline;text-underline-offset:3px;padding:0;border:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .cua-log{padding:18px 20px;border:1px solid var(--line);border-radius:12px;background:var(--tint);overflow-wrap:anywhere}.cua-log p{font-size:16px;margin-top:12px;white-space:pre-wrap}
    .cua-page section{margin-top:28px}.cua-metrics,.cua-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(116px,1fr));gap:16px;margin-top:12px}.cua-metrics{padding:15px 0;border-block:1px solid var(--line)}.cua-metrics b{display:block;font:550 20px/1.5 ui-monospace,monospace;font-variant-numeric:tabular-nums}
    .cua-fields{grid-template-columns:repeat(auto-fit,minmax(min(100%,290px),1fr));gap:0 30px}.cua-page label{padding:12px 0;border-bottom:1px solid var(--line);min-height:58px}.cua-page select,.cua-page input[type=number],.cua-page input[type=text],.cua-page input[type=url],.cua-page input[type=password]{background:var(--dsw-alias-bg-layer-1,#15171a);font-size:13px;padding:5px 8px;max-width:190px}.cua-page input[type=text],.cua-page input[type=url],.cua-page input[type=password]{width:190px}.cua-page input[type=number]{width:100px;text-align:right}.cua-page input[type=checkbox]{appearance:none;width:34px;height:20px;padding:2px;border-radius:20px;background:#757b85;border:0}.cua-page input[type=checkbox]:before{content:'';display:block;width:16px;height:16px;border-radius:50%;background:white}.cua-page input:checked{background:#299875}.cua-page input:checked:before{transform:translateX(14px)}.cua-page footer{margin-top:20px}.cua-alert{margin-top:10px;overflow-wrap:anywhere}
    `
    function Panel({ t, open }) {
      const [status, setStatus] = useState(), [draft, setDraft] = useState({})
      const [error, setError] = useState(''), [notice, setNotice] = useState('')
      const serial = useRef(0), mic = useRef(null)
      function report(e) { setError(e.message) }
      async function refresh() {
        const n = ++serial.current
        try {
          const next = await request()
          if (serial.current === n) setStatus(next)
        } catch (e) { if (serial.current === n) report(e) }
      }
      useEffect(() => {
        mic.current = recorder(report, refresh)
        const stop = mic.current.blur
        window.addEventListener('blur', stop)
        refresh()
        const timer = setInterval(refresh, 1200)
        return () => { clearInterval(timer); window.removeEventListener('blur', stop); stop(); serial.current++ }
      }, [])
      async function action(run) {
        setError(''); setNotice('')
        try { await run() } catch (e) { report(e) }
        await refresh()
      }
      if (!status) return h('div', { className: 'cua-page' }, h('main', null, error || t('正在连接…', 'Connecting…')))
      const { state, sessionId, context: c, stt, settings, paused } = status
      const values = { ...settings, ...draft }
      const listening = state === 'listening'
      const ready = !status.approval && settings.enabled && sessionId && !paused && stt.ready && state !== 'transcribing'
      const label = paused ? t('内存守护已暂停', 'Memory Guard paused') : !settings.enabled ? t('已关闭', 'Disabled') : t(...phases[state])
      const button = (text, run, opts) => h('button', { type: 'button', onClick: () => action(run), ...opts }, text)
      const enter = async fresh => {
        if (!settings.enabled) await request({ action: 'settings', settings: { enabled: true } })
        const result = await request({ action: 'start', fresh })
        open(result.sessionId)
      }
      const field = (key, title, options, extra = {}) => {
        const value = values[key]
        const type = extra.inputType ?? (typeof settings[key] === 'boolean' ? 'checkbox' : typeof settings[key] === 'number' ? 'number' : 'text')
        const change = e => {
          const next = options ? e.target.value : type === 'checkbox' ? e.target.checked : e.target.value
          setDraft(prev => ({ ...prev, [key]: next }))
        }
        return h('label', null, title, options ? h('select', { value, onChange: change, name: key },
          ...options.map(([id, name]) => h('option', { key: id, value: id }, name))) :
          h('input', { type, onChange: change, name: key, ...(type === 'checkbox' ? { checked: value } :
            type === 'number' ? { value, required: true, min: key === 'keepRecentImages' ? 0 : key === 'maxTurnsSinceCompact' ? 2 : 1 } :
            { value: value ?? '', placeholder: extra.placeholder ?? '' }) }))
      }
      const metric = (title, value) => h('div', null, h('small', null, title), h('b', null, value ?? '—'))
      function begin() { setError(''); mic.current.begin(stt.maxDurationSeconds) }
      function release() { mic.current.release() }
      return h('div', { className: 'cua-page' }, h('main', null,
        h('header', null, h('div', { className: 'cua-mark' }, h(Icon, { size: 29 }), h('h1', null, t('操控电脑', 'Desktop Control'))),
          h('span', { className: 'cua-pill', role: 'status', 'data-warn': paused || !settings.enabled || state === 'error' }, label)),
        h('div', { className: 'cua-actions' },
          button(sessionId ? t('打开操控会话', 'Open control session') : t('开始操控电脑', 'Start desktop control'), () => enter(false)),
          h('button', { type: 'button', className: 'cua-ptt', disabled: !ready, 'aria-pressed': listening,
            onPointerDown(e) { if (e.button === 0 && e.isPrimary) { e.currentTarget.setPointerCapture(e.pointerId); begin() } },
            onPointerUp: release, onPointerCancel: () => mic.current.cancel(),
            onKeyDown(e) { if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) begin() } },
            onKeyUp(e) { if (e.code === 'Space') { e.preventDefault(); release() } },
            onBlur: () => mic.current.blur(),
          }, h('svg', { width: 20, height: 20, viewBox: '0 0 20 20', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', 'aria-hidden': true },
            h('path', { d: 'M2 9v2m4-6v10m4-13v16m4-12v8m4-5v2' })),
          listening ? t('松开转写', 'Release to transcribe') : t('按住说话', 'Hold to talk')),
          button(t('立即停止', 'Stop now'), async () => { mic.current.cancel(); await request({ action: 'stop' }) }, { className: 'cua-stop' })),
        h('div', { className: 'cua-row' }, h('small', null, t('语音识别', 'Voice'), ' · ', stt.providerId || 'auto', ' (', stt.phase, ') · ', t('聚焦后按住空格', 'Hold Space when focused')),
          sessionId && button(t('新建会话', 'New session'), () => enter(true), { className: 'cua-link' })),
        (error || status.error) && h('div', { role: 'alert', className: 'cua-alert' }, error || status.error),
        status.approval && h('section', { className: 'cua-log', role: 'status' },
          h('small', null, t('需要授权 · 请在悬浮窗或会话中处理', 'Approval needed · use the widget or conversation')),
          h('h2', null, status.approval.target || status.approval.title), h('p', null, status.approval.detail)),
        h('section', { className: 'cua-log' }, h('div', { className: 'cua-row' },
          h('small', null, t('上次转写', 'Last transcript'), status.lastTranscriptAt && `  ${new Date(status.lastTranscriptAt).toLocaleTimeString()}`),
          status.awaitingSend && button(t('发送', 'Send'), () => request({ action: 'send' }))),
          h('p', null, status.lastTranscript || t('尚无语音记录', 'No voice input yet'))),
        h('section', null, h('div', { className: 'cua-row' }, h('h2', null, t('会话上下文', 'Session context')),
          button(t('立即压缩', 'Compact now'), async () => {
            const result = await request({ action: 'compact' })
            setNotice(result.compacted ? t('已压缩', 'Compacted') : t('暂无可压缩历史', 'No compactable history'))
          }, { disabled: !c || c.compacting || paused || !settings.enabled || state !== 'idle' })),
          sessionId && button(sessionId, () => open(sessionId), { className: 'cua-link' }),
          h('div', { className: 'cua-metrics' }, metric('Tokens', c?.tokens.toLocaleString()),
            metric(t('保留截图', 'Screenshots'), c?.retainedImages), metric(t('压缩后轮次', 'Turns since'), c?.turnsSinceCompact),
            metric(t('压缩次数', 'Compactions'), c?.compactionsCount), metric(t('缓存命中', 'Cache hits'), c?.cacheHitPct == null ? null : `${c.cacheHitPct}%`)),
          notice && h('small', { role: 'status' }, notice)),
        h('section', null, h('form', { onSubmit(e) {
          e.preventDefault()
          action(async () => {
            const patch = Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, typeof settings[k] === 'number' ? Number(v) : v]))
            await request({ action: 'settings', settings: patch })
            setDraft({})
          })
        } }, h('div', { className: 'cua-row' }, h('h2', null, t('操控设置', 'Control settings')),
          h('button', { type: 'submit', disabled: !Object.keys(draft).length }, t('保存设置', 'Save settings'))),
        h('div', { className: 'cua-fields' }, field('enabled', t('启用桌面操控', 'Enable desktop control')),
          field('defaultEffort', t('新会话推理强度', 'New session effort'), [['low', 'Low'], ['off', 'Off']]),
          field('autoSendVoice', t('松开自动发送', 'Auto-send on release')),
          field('sttProvider', t('语音识别', 'Transcription'), [
            ['qwen3-asr-local', t('本机 Qwen3-ASR (MLX 推荐)', 'Local Qwen3-ASR (MLX)')],
            ['custom-openai-stt', t('自定义 OpenAI 兼容接口', 'Custom OpenAI-compatible STT')],
            ['auto', t('跟随 DSH 默认', 'Follow DSH default')],
            ['sensevoice-local', t('本机 SenseVoice', 'Local SenseVoice')],
            ['deepseek-asr', t('DeepSeek 云端', 'DeepSeek Cloud')],
          ]),
          field('qwenAsrModel', t('Qwen3-ASR 模型', 'Qwen3-ASR model'), [
            ['mlx-community/Qwen3-ASR-1.7B-8bit', t('1.7B-8bit（推荐精度）', '1.7B-8bit (recommended)')],
            ['mlx-community/Qwen3-ASR-0.6B-bf16', t('0.6B-bf16（极速轻量）', '0.6B-bf16 (fastest)')],
            ['mlx-community/Qwen3-ASR-0.6B-8bit', t('0.6B-8bit（超省内存）', '0.6B-8bit (compact)')],
            ['mlx-community/Qwen3-ASR-1.7B-4bit', t('1.7B-4bit（均衡）', '1.7B-4bit (balanced)')],
          ]),
          field('customSttUrl', t('自定义 STT 地址 (URL)', 'Custom STT endpoint URL'), null, {
            inputType: 'url', placeholder: 'http://127.0.0.1:8000/v1/audio/transcriptions',
          }),
          field('customSttModel', t('自定义 STT 模型名', 'Custom STT model'), null, {
            inputType: 'text', placeholder: 'whisper-large-v3-turbo',
          }),
          field('customSttApiKey', t('自定义 STT API Key（可选）', 'Custom STT API key'), null, {
            inputType: 'password', placeholder: 'sk-...',
          }),
          field('voiceApproval', t('语音授权 · 授权时可说「允许 / 拒绝」', 'Voice approvals · say “allow” or “deny”')),
          field('voiceCorrection', t('上下文语音纠错 · 自动修正同音误识', 'Context voice correction · fix ASR homophones')),
          field('floatingWidget', t('悬浮语音助手', 'Floating widget')),
          field('micWarmMode', t('麦克风预热', 'Microphone warm-up'), [
            ['smart', t('智能热备（推荐）', 'Smart (recommended)')], ['always', t('始终热备（零延迟）', 'Always warm')], ['off', t('关闭', 'Off')],
          ]),
          field('pttHotkey', t('全局按键', 'Global hotkey'), [['right_option', 'Right ⌥'], ['option+space', '⌥ Space'], ['f5', 'F5'], ['off', t('关闭', 'Off')]]),
          field('maxRetainedImages', t('截图批处理阈值', 'Screenshot threshold')),
          field('keepRecentImages', t('批处理后保留截图', 'Keep latest images')),
          field('compactTokenThreshold', t('压缩阈值 · Tokens', 'Token threshold')),
          field('maxTurnsSinceCompact', t('压缩阈值 · 轮次', 'Turn threshold'))),
        h('footer', { className: 'cua-dim' }, t('全局按键和悬浮助手需安装原生组件。', 'Global hotkeys and the floating widget require the native helper.'))))))
    }

    function apply(ctx) {
      const slots = ctx.get('slots'), locale = ctx.get('locale'), workspace = ctx.get('uiWorkspace')
      const current = ctx.get('uiSession').adapter.current
      const t = (zh, en) => locale.getLocale().active.startsWith('zh') ? zh : en
      const open = id => workspace.openSession(id)
      ctx.effect(() => {
        const style = document.createElement('style')
        style.textContent = css
        document.head.appendChild(style)
        return () => style.remove()
      })
      ctx.effect(() => slots.inject('main', () => slots.register({ name: 'main', key: panel, inject: () => ({ t, open }) }, Panel)))
      ctx.effect(() => slots.inject('sidebar.panellist', () => slots.register({
        name: 'sidebar.panellist', id: panel, order: 11, label: () => t('操控电脑', 'Desktop Control'),
      }, Icon)))
      ctx.effect(() => {
        let last
        function sync() {
          const sessionId = current.getSnapshot().key
          if (sessionId === last) return
          last = sessionId
          request({ action: 'pin', sessionId: sessionId ?? null }).catch(e => console.error('CUA pin:', e))
        }
        sync()
        return current.subscribe(sync)
      })
    }
    return { inject: ['slots', 'locale', 'uiWorkspace', 'uiSession'], apply }
  },
})
