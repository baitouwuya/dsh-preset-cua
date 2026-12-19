// DSH's zero-build web entry. React and the session binding belong to the desktop client.
window.__ModuleLoader__.load({
  id: '@local/dsh-preset-cua',
  factory(require) {
    const { createElement: h, useEffect, useRef, useState } = require('react')
    const panel = 'cua-copilot', route = '/cua-copilot'
    const phases = { idle: ['就绪', 'Ready'], executing: ['执行中', 'Executing'] }
    async function request(data) {
      const response = await fetch(route, data === undefined ? {} : {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error)
      return result
    }

    function Icon({ size = 20 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
      h('path', { d: 'M3 9a9.3 9.3 0 0 1 18 0c-3-1.6-5.8-1.6-9 0-3.2-1.6-6-1.6-9 0Zm0 0 7 8m11-8-7 8M12 9v5' }),
      h('circle', { cx: 12, cy: 19, r: 2 }))
    }
    const css = `
    .cua-page{height:100%;min-height:0;overflow:auto;box-sizing:border-box;color:var(--dsw-alias-label-primary,#edf0f4);background:var(--dsw-alias-bg-layer-1,#15171a);font:14px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;--line:var(--dsw-alias-border-l1,#32363b);--muted:var(--dsw-alias-label-secondary,#a7afb9);--tint:color-mix(in srgb,currentColor 5%,transparent)}
    .cua-page *{box-sizing:border-box}.cua-page main{max-width:900px;margin:auto;padding:clamp(20px,5vw,56px) clamp(18px,4vw,48px) 60px}
    .cua-page header,.cua-row,.cua-actions,.cua-page label,.cua-mark{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
    .cua-page h1,.cua-page h2,.cua-page p{margin:0}.cua-page h1{font-size:26px;letter-spacing:-.7px;font-weight:650}.cua-page h2{font-size:15px;font-weight:620}
    .cua-page small{color:var(--muted);font-size:12px}.cua-page button,.cua-page input,.cua-page select{font:inherit;color:inherit;background:transparent;border:1px solid var(--line);border-radius:8px;padding:7px 12px}
    .cua-page button,.cua-page select,.cua-page input[type=checkbox]{cursor:pointer}.cua-page button:hover:not(:disabled){background:var(--tint)}.cua-page :disabled{opacity:.42;cursor:default}
    .cua-page button:focus-visible,.cua-page input:focus-visible,.cua-page select:focus-visible{outline:2px solid #50b99c;outline-offset:3px}
    .cua-page .cua-pill{font-size:12px;display:inline-flex;align-items:center;gap:7px;padding:5px 10px;background:var(--tint);border-radius:20px}.cua-pill:before{content:'';width:7px;height:7px;border-radius:50%;background:#48bc95}.cua-pill[data-warn=true]:before{background:#e6a14c}
    .cua-actions{margin:26px 0 18px;justify-content:flex-start}.cua-actions button{min-height:43px;font-weight:550}
    .cua-page .cua-stop,.cua-alert{color:var(--dsw-alias-state-error-primary,#ed7777)}.cua-page .cua-link{color:inherit;text-decoration:underline;text-underline-offset:3px;padding:0;border:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .cua-page section{margin-top:28px}.cua-metrics,.cua-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(116px,1fr));gap:16px;margin-top:12px}.cua-metrics{padding:15px 0;border-block:1px solid var(--line)}.cua-metrics b{display:block;font:550 20px/1.5 ui-monospace,monospace;font-variant-numeric:tabular-nums}
    .cua-fields{grid-template-columns:repeat(auto-fit,minmax(min(100%,290px),1fr));gap:0 30px}.cua-page label{padding:12px 0;border-bottom:1px solid var(--line);min-height:58px}.cua-page select,.cua-page input[type=number]{background:var(--dsw-alias-bg-layer-1,#15171a);font-size:13px;padding:5px 8px;max-width:190px}.cua-page input[type=number]{width:100px;text-align:right}.cua-page input[type=checkbox]{appearance:none;width:34px;height:20px;padding:2px;border-radius:20px;background:#757b85;border:0}.cua-page input[type=checkbox]:before{content:'';display:block;width:16px;height:16px;border-radius:50%;background:white}.cua-page input:checked{background:#299875}.cua-page input:checked:before{transform:translateX(14px)}.cua-alert{margin-top:10px;overflow-wrap:anywhere}
    `
    function Panel({ t, open }) {
      const [status, setStatus] = useState(), [draft, setDraft] = useState({})
      const [error, setError] = useState(''), [notice, setNotice] = useState('')
      const serial = useRef(0)
      function report(e) { setError(e.message) }
      async function refresh() {
        const n = ++serial.current
        try {
          const next = await request()
          if (serial.current === n) setStatus(next)
        } catch (e) { if (serial.current === n) report(e) }
      }
      useEffect(() => {
        refresh()
        const timer = setInterval(refresh, 1200)
        return () => { clearInterval(timer); serial.current++ }
      }, [])
      async function action(run) {
        setError(''); setNotice('')
        try { await run() } catch (e) { report(e) }
        await refresh()
      }
      if (!status) return h('div', { className: 'cua-page' }, h('main', null, error || t('正在连接…', 'Connecting…')))
      const { state, sessionId, context: c, settings, paused } = status
      const values = { ...settings, ...draft }
      const label = paused ? t('内存守护已暂停', 'Memory Guard paused') : !settings.enabled ? t('已关闭', 'Disabled') : t(...phases[state])
      const button = (text, run, opts) => h('button', { type: 'button', onClick: () => action(run), ...opts }, text)
      const enter = async fresh => {
        if (!settings.enabled) await request({ action: 'settings', settings: { enabled: true } })
        const result = await request({ action: 'start', fresh })
        open(result.sessionId)
      }
      const field = (key, title, options) => {
        const value = values[key]
        const type = typeof settings[key] === 'boolean' ? 'checkbox' : 'number'
        const change = e => {
          const next = options ? e.target.value : type === 'checkbox' ? e.target.checked : e.target.value
          setDraft(prev => ({ ...prev, [key]: next }))
        }
        return h('label', null, title, options ? h('select', { value, onChange: change, name: key },
          ...options.map(([id, name]) => h('option', { key: id, value: id }, name))) :
          h('input', { type, onChange: change, name: key, ...(type === 'checkbox' ? { checked: value } :
            { value, required: true, min: key === 'keepRecentImages' ? 0 : key === 'maxTurnsSinceCompact' ? 2 : 1 }) }))
      }
      const metric = (title, value) => h('div', null, h('small', null, title), h('b', null, value ?? '—'))
      return h('div', { className: 'cua-page' }, h('main', null,
        h('header', null, h('div', { className: 'cua-mark' }, h(Icon, { size: 29 }), h('h1', null, t('操控电脑', 'Desktop Control'))),
          h('span', { className: 'cua-pill', role: 'status', 'data-warn': paused || !settings.enabled }, label)),
        h('div', { className: 'cua-actions' },
          button(sessionId ? t('打开操控会话', 'Open control session') : t('开始操控电脑', 'Start desktop control'), () => enter(false)),
          button(t('新建会话', 'New session'), () => enter(true)),
          button(t('立即停止', 'Stop now'), () => request({ action: 'stop' }), { className: 'cua-stop' })),
        error && h('div', { role: 'alert', className: 'cua-alert' }, error),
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
          field('voiceHotkey', t('语音操控快捷键（操控电脑）', 'Voice control hotkey'), [
            ['right_option', 'Right ⌥'], ['option+space', '⌥ Space'], ['f5', 'F5'], ['off', t('关闭', 'Off')],
          ]),
          field('voiceTriggerMode', t('语音操控触发方式', 'Voice control trigger'), [
            ['hold', t('长按说话（松手发送）', 'Hold to talk')],
            ['toggle', t('点按开关（按一下开始，再按结束）', 'Toggle (tap to start/stop)')],
            ['hybrid', t('混合（短按开关 / 长按松手）', 'Hybrid (tap toggle / hold PTT)')],
          ]),
          field('defaultEffort', t('新会话推理强度', 'New session effort'), [['low', 'Low'], ['off', 'Off']]),
          field('maxRetainedImages', t('截图批处理阈值', 'Screenshot threshold')),
          field('keepRecentImages', t('批处理后保留截图', 'Keep latest images')),
          field('compactTokenThreshold', t('压缩阈值 · Tokens', 'Token threshold')),
          field('maxTurnsSinceCompact', t('压缩阈值 · 轮次', 'Turn threshold')))))))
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
