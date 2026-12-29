(function registerProxySettingsUi(root) {
  if (root === undefined || root.__ModuleLoader__ === undefined) return
  root.__ModuleLoader__.load({
    id: 'dsh-web-fetch-system-proxy',
    factory(require) {
      const React = require('react')
      const { useEffect, useId, useRef, useState } = React
      const h = React.createElement

      const NS = 'webFetchSystemProxyConfig'
      const ROW_CONFIG_KEY = 'dsh-web-fetch-system-proxy#web-fetch-system-proxy'
      const MODES = ['direct', 'system', 'fixed']

      const DICTS = {
        zh: {
          'section.title': '模型 API 请求出口',
          'section.help': '选择模型推理请求如何访问网络。此设置只改变模型 API，不会影响 web_fetch 始终跟随 Windows 系统代理的行为。',
          'saved.label': '当前已保存',
          'saved.direct': '直连',
          'saved.system': '跟随系统代理',
          'saved.fixed': '固定代理：{value}',
          'mode.legend': '代理模式',
          'mode.direct.title': '不走代理',
          'mode.direct.desc': '始终显式直连，忽略环境变量中的代理设置。',
          'mode.system.title': '跟随系统代理',
          'mode.system.desc': '新的模型调用会读取当前 Windows 静态系统代理设置。',
          'mode.fixed.title': '固定代理',
          'mode.fixed.desc': '固定使用指定端口或 HTTP(S) 代理，不读取系统设置。',
          'fixed.label': '代理端口或地址',
          'fixed.placeholder': '例如 7890 或 http://127.0.0.1:7890',
          'fixed.hint': '可直接填写本机端口，或完整的 HTTP(S) 代理 URL。',
          'validation.required': '请输入代理端口或 HTTP(S) 代理地址。',
          'validation.port': '端口必须是 1–65535 的整数。',
          'validation.url': '请输入有效的 HTTP(S) 代理地址，不要包含路径、查询或片段。',
          'draft.dirty': '有未保存的更改',
          'save': '保存',
          'saving': '保存中…',
          'discard': '撤销更改',
          'saved.success': '已保存。新的模型请求将使用此配置。',
          'saved.failed': 'DSH 未接受此配置，请检查代理地址或稍后重试。',
          'save.transport': '保存失败：无法连接到 DSH。',
          'loading': '正在读取当前配置…',
          'unavailable': '当前配置不可用。',
          'readonly': '当前配置为只读，无法保存。',
          'summary.direct': '模型 API：不走代理',
          'summary.system': '模型 API：跟随 Windows 系统代理',
          'summary.fixed': '模型 API：固定代理 {value}',
        },
        en: {
          'section.title': 'Model API request egress',
          'section.help': 'Choose how model inference requests reach the network. This changes model APIs only; web_fetch continues to follow the Windows system proxy.',
          'saved.label': 'Saved value',
          'saved.direct': 'Direct',
          'saved.system': 'Follow system proxy',
          'saved.fixed': 'Fixed proxy: {value}',
          'mode.legend': 'Proxy mode',
          'mode.direct.title': 'No proxy',
          'mode.direct.desc': 'Always connect directly and ignore proxy environment variables.',
          'mode.system.title': 'Follow system proxy',
          'mode.system.desc': 'Each new model call reads the current static Windows system proxy.',
          'mode.fixed.title': 'Fixed proxy',
          'mode.fixed.desc': 'Always use the given port or HTTP(S) proxy without reading Windows settings.',
          'fixed.label': 'Proxy port or address',
          'fixed.placeholder': 'For example 7890 or http://127.0.0.1:7890',
          'fixed.hint': 'Enter a local port or a complete HTTP(S) proxy URL.',
          'validation.required': 'Enter a proxy port or an HTTP(S) proxy address.',
          'validation.port': 'The port must be an integer from 1 through 65535.',
          'validation.url': 'Enter a valid HTTP(S) proxy address without a path, query, or fragment.',
          'draft.dirty': 'You have unsaved changes',
          'save': 'Save',
          'saving': 'Saving…',
          'discard': 'Discard changes',
          'saved.success': 'Saved. New model requests will use this configuration.',
          'saved.failed': 'DSH did not accept this configuration. Check the proxy address or try again.',
          'save.transport': 'Save failed: could not reach DSH.',
          'loading': 'Reading the current configuration…',
          'unavailable': 'This configuration is unavailable.',
          'readonly': 'This configuration is read-only and cannot be saved.',
          'summary.direct': 'Model API: no proxy',
          'summary.system': 'Model API: follow the Windows system proxy',
          'summary.fixed': 'Model API: fixed proxy {value}',
        },
      }

      const CSS = `
        .wfsp-root {
          display: flex;
          flex-direction: column;
          gap: 12px;
          color: var(--dsw-alias-label-primary);
          font: inherit;
        }
        .wfsp-root *, .wfsp-root *::before, .wfsp-root *::after { box-sizing: border-box; }
        .wfsp-card {
          display: flex;
          flex-direction: column;
          gap: 16px;
          padding: 18px 20px;
          border: 1px solid var(--dsw-alias-border-l1);
          border-radius: var(--dsw-radius-lg, 12px);
          background: var(--dsw-alias-bg-layer-1);
        }
        .wfsp-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 10px 16px; }
        .wfsp-title { margin: 0; font-size: 14px; font-weight: 600; line-height: 22px; }
        .wfsp-help { margin: 4px 0 0; max-width: 660px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 19px; }
        .wfsp-badge {
          display: inline-flex; align-items: center; gap: 6px; flex: none;
          max-width: 100%; padding: 4px 10px; border-radius: 999px;
          border: 1px solid var(--dsw-alias-border-l1);
          background: var(--dsw-alias-bg-layer-2);
          color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px;
        }
        .wfsp-badge-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-state-success-primary); flex: none; }
        .wfsp-badge-value { color: var(--dsw-alias-label-primary); font-weight: 500; overflow-wrap: anywhere; }
        .wfsp-modes { min-width: 0; margin: 0; padding: 0; border: 0; }
        .wfsp-modes legend { padding: 0; margin-bottom: 8px; font-size: 13px; font-weight: 500; line-height: 20px; }
        .wfsp-options { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 10px; }
        .wfsp-option {
          position: relative; display: flex; align-items: flex-start; gap: 10px;
          min-width: 0; min-height: 94px; padding: 12px;
          border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md, 8px);
          background: var(--dsw-alias-bg-base);
          cursor: pointer; transition: border-color 120ms ease, background 120ms ease;
        }
        @media (hover: hover) { .wfsp-option:hover { border-color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-bg-layer-2); } }
        .wfsp-option[data-selected='true'] {
          border-color: var(--dsw-alias-brand-primary);
          background: var(--dsw-alias-bg-layer-2);
          box-shadow: inset 0 0 0 1px var(--dsw-alias-brand-primary);
        }
        .wfsp-option:has(input:focus-visible) { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
        .wfsp-option[data-disabled='true'] { cursor: not-allowed; opacity: 0.58; }
        .wfsp-radio { width: 16px; height: 16px; margin: 2px 0 0; flex: none; accent-color: var(--dsw-alias-brand-primary); }
        .wfsp-option-copy { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
        .wfsp-option-title { font-size: 13px; font-weight: 500; line-height: 20px; }
        .wfsp-option-desc { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
        .wfsp-field { display: flex; flex-direction: column; gap: 6px; }
        .wfsp-field label { font-size: 13px; font-weight: 500; line-height: 20px; }
        .wfsp-input {
          width: 100%; min-height: 38px; padding: 8px 12px;
          border: 1px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-md, 8px);
          outline: none; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
          font: inherit; font-size: 13px; line-height: 20px;
        }
        .wfsp-input::placeholder { color: var(--dsw-alias-label-secondary); opacity: 0.78; }
        .wfsp-input:focus { border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary) 22%, transparent); }
        .wfsp-input[aria-invalid='true'] { border-color: var(--dsw-alias-state-error-primary); }
        .wfsp-input:disabled { cursor: not-allowed; opacity: 0.58; }
        .wfsp-hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
        .wfsp-error { margin: 0; color: var(--dsw-alias-state-error-primary); font-size: 12px; line-height: 18px; }
        .wfsp-footer { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 10px 16px; }
        .wfsp-feedback { margin: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
        .wfsp-feedback[data-tone='success'] { color: var(--dsw-alias-label-primary); font-weight: 500; }
        .wfsp-feedback[data-tone='success']::before {
          content: ''; display: inline-block; width: 6px; height: 6px; margin-right: 6px;
          border-radius: 50%; background: var(--dsw-alias-state-success-primary); vertical-align: 1px;
        }
        .wfsp-feedback[data-tone='error'] { color: var(--dsw-alias-state-error-primary); }
        .wfsp-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; margin-left: auto; }
        .wfsp-button {
          display: inline-flex; align-items: center; justify-content: center; min-height: 34px; padding: 0 14px;
          border: 1px solid transparent; border-radius: var(--dsw-radius-md, 8px);
          font: inherit; font-size: 13px; font-weight: 500; line-height: 20px; cursor: pointer;
        }
        .wfsp-button:disabled { cursor: not-allowed; opacity: 0.45; }
        .wfsp-button-primary { background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary)); color: var(--dsw-alias-label-primary-foreground); }
        @media (hover: hover) { .wfsp-button-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover, var(--dsw-alias-brand-primary)); } }
        .wfsp-button-secondary { border-color: var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-primary); }
        @media (hover: hover) { .wfsp-button-secondary:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); } }
        .wfsp-button:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
        .wfsp-readonly {
          margin: 0; padding: 9px 12px; border: 1px solid var(--dsw-alias-state-warn-primary);
          border-radius: var(--dsw-radius-md, 8px); background: var(--dsw-alias-bg-layer-2);
          color: var(--dsw-alias-label-primary); font-size: 12px; line-height: 18px;
        }
        @media (max-width: 560px) {
          .wfsp-card { padding: 16px; }
          .wfsp-options { grid-template-columns: 1fr; }
          .wfsp-option { min-height: 0; }
          .wfsp-actions { width: 100%; }
          .wfsp-button { flex: 1 1 0; }
        }
        @media (prefers-reduced-motion: reduce) {
          .wfsp-option { transition: none; }
        }
      `

      function normalizeAccepted(value) {
        if (typeof value === 'number') return { mode: 'fixed', fixed: String(value) }
        const text = typeof value === 'string' ? value.trim() : ''
        if (/^system$/i.test(text)) return { mode: 'system', fixed: '' }
        if (text === '' || /^(?:direct|off|none)$/i.test(text)) return { mode: 'direct', fixed: '' }
        return { mode: 'fixed', fixed: text }
      }

      function maskProxy(value) {
        const text = String(value)
        try {
          const url = new URL(text.includes('://') ? text : `http://${text}`)
          if (url.username === '' && url.password === '') return text
          return `${url.protocol}//***@${url.host}${url.pathname === '/' ? '' : url.pathname}`
        } catch {
          return text
        }
      }

      function validateProxyUrl(text) {
        let url
        try {
          url = new URL(text)
        } catch {
          return { ok: false, error: 'validation.url' }
        }
        if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.hostname === ''
          || url.pathname !== '/' || url.search !== '' || url.hash !== '' || url.port === '0') {
          return { ok: false, error: 'validation.url' }
        }
        return { ok: true, value: text, error: null }
      }

      function validateFixed(raw) {
        const text = typeof raw === 'string' ? raw.trim() : ''
        if (text === '') return { ok: false, error: 'validation.required' }
        if (/^\d+$/.test(text)) {
          const port = Number(text)
          return port >= 1 && port <= 65_535 && Number.isInteger(port)
            ? { ok: true, value: text, error: null }
            : { ok: false, error: 'validation.port' }
        }
        if (text.includes('://')) {
          return validateProxyUrl(text)
        }
        const match = /^(?:[^/@\s:]+|\[[0-9a-fA-F:]+\]):(\d+)$/.exec(text)
        if (match !== null) {
          const port = Number(match[1])
          if (port < 1 || port > 65_535) return { ok: false, error: 'validation.port' }
          // Match the Host's normalizeProxyEndpoint: a bare value is parsed as
          // http://host:port and must not smuggle a query, fragment, or path.
          const checked = validateProxyUrl(`http://${text}`)
          return checked.ok ? { ...checked, value: text } : checked
        }
        return { ok: false, error: 'validation.url' }
      }

      function resolveDraft(choice, fixedText) {
        if (choice !== 'fixed') return { ok: true, value: choice, error: null }
        return validateFixed(fixedText)
      }

      function isDirty(draft, accepted) {
        return draft.mode !== accepted.mode || (draft.mode === 'fixed' && draft.value.trim() !== accepted.fixed)
      }

      function savedDescription(accepted) {
        if (accepted.mode === 'direct') return { key: 'saved.direct' }
        if (accepted.mode === 'system') return { key: 'saved.system' }
        return { key: 'saved.fixed', params: { value: maskProxy(accepted.fixed) } }
      }

      function summaryText(accepted, t) {
        if (accepted.mode === 'direct') return t('summary.direct')
        if (accepted.mode === 'system') return t('summary.system')
        return t('summary.fixed', { value: maskProxy(accepted.fixed) })
      }

      function acceptedKeyOf(value) {
        const normalized = normalizeAccepted(value)
        return `${normalized.mode}\u0000${normalized.fixed}`
      }

      function ModeOption({ mode, selected, disabled, name, t, onChange }) {
        return h('label', {
          className: 'wfsp-option',
          'data-selected': selected ? 'true' : 'false',
          'data-disabled': disabled ? 'true' : 'false',
        },
        h('input', {
          className: 'wfsp-radio',
          type: 'radio',
          name,
          value: mode,
          checked: selected,
          disabled,
          onChange: () => onChange(mode),
        }),
        h('span', { className: 'wfsp-option-copy' },
          h('span', { className: 'wfsp-option-title' }, t(`mode.${mode}.title`)),
          h('span', { className: 'wfsp-option-desc' }, t(`mode.${mode}.desc`)),
        ))
      }

      function ProxySettingsPage(props) {
        const { form, t } = props
        const state = form?.state
        const accepted = normalizeAccepted(state?.value?.modelApiProxy)
        const acceptedKey = acceptedKeyOf(state?.value?.modelApiProxy)
        const [choice, setChoice] = useState(accepted.mode)
        const [fixedText, setFixedText] = useState(accepted.mode === 'fixed' ? accepted.fixed : '')
        const [saving, setSaving] = useState(false)
        const [notice, setNotice] = useState(null)
        const mounted = useRef(true)
        const acceptedRef = useRef(accepted)
        const lastAcceptedKey = useRef(acceptedKey)
        const draftRef = useRef({ choice, fixedText })
        draftRef.current = { choice, fixedText }
        const id = useId()
        const radioName = `wfsp-mode-${id}`
        const inputId = `${id}-fixed`
        const hintId = `${id}-fixed-hint`
        const errorId = `${id}-fixed-error`

        useEffect(() => {
          const previous = acceptedRef.current
          if (acceptedKey === `${previous.mode}\u0000${previous.fixed}`) return
          acceptedRef.current = accepted
          const draft = draftRef.current
          const resolved = draft.choice === 'fixed'
            ? validateFixed(draft.fixedText)
            : { ok: true, value: draft.choice, error: null }
          const candidate = resolved.ok
            ? { mode: draft.choice === 'fixed' ? 'fixed' : draft.choice, value: resolved.value, error: null }
            : { mode: draft.choice, value: draft.fixedText.trim(), error: resolved.error }
          // Re-sync when the user had no pending edits, or when the new
          // accepted value is exactly the draft this component just saved.
          // A rejected concurrent save may trigger a host recovery read; a
          // different external value must not erase the user's pending draft.
          const preserveDraft = !resolved.ok || isDirty(candidate, previous)
          const draftMatchesAccepted = resolved.ok && !isDirty(candidate, accepted)
          if (!preserveDraft || draftMatchesAccepted) {
            setChoice(accepted.mode)
            setFixedText(accepted.mode === 'fixed' ? accepted.fixed : '')
          }
        }, [acceptedKey])
        useEffect(() => {
          if (lastAcceptedKey.current === acceptedKey) return
          lastAcceptedKey.current = acceptedKey
          setNotice(current => {
            if (current === null) return null
            // A success is bound to the value this page submitted. A recovery
            // read or another session may replace the snapshot later; old
            // success/rejection notices must not describe the new value.
            if (current.kind === 'saved') return current.acceptedKey === acceptedKey ? current : null
            return null
          })
        }, [acceptedKey])
        useEffect(() => {
          mounted.current = true
          return () => { mounted.current = false }
        }, [])

        if (props.view === 'summary') return summaryText(accepted, t)
        if (form === undefined || state === undefined || state.status === 'loading') {
          return h('div', { className: 'wfsp-root' }, h('style', null, CSS), h('p', { className: 'wfsp-hint', role: 'status' }, t('loading')))
        }
        if (state.status !== 'ready' || state.value === undefined) {
          return h('div', { className: 'wfsp-root' }, h('style', null, CSS), h('p', { className: 'wfsp-hint', role: 'status' }, t('unavailable')))
        }

        const resolved = choice === 'fixed' ? validateFixed(fixedText) : { ok: true, value: choice, error: null }
        const draft = resolved.ok ? { mode: choice === 'fixed' ? 'fixed' : choice, value: resolved.value, error: null } : { mode: choice, value: fixedText.trim(), error: resolved.error }
        const dirty = isDirty(draft, accepted)
        const disabled = saving || !state.writable
        const validation = choice === 'fixed' && !resolved.ok ? resolved.error : null
        const saved = savedDescription(accepted)
        const savedText = saved.params === undefined ? t(saved.key) : t(saved.key, saved.params)

        const choose = (mode) => {
          if (disabled) return
          setChoice(mode)
          setNotice(null)
        }
        const editFixed = (value) => {
          setFixedText(value)
          setNotice(null)
        }
        const discard = () => {
          if (disabled) return
          setChoice(accepted.mode)
          setFixedText(accepted.mode === 'fixed' ? accepted.fixed : '')
          setNotice(null)
        }
        const save = async () => {
          if (disabled || !dirty || !resolved.ok) return
          setSaving(true)
          setNotice(null)
          try {
            const ok = await form.mutate([
              { op: 'set', path: ['modelApiProxy'], value: draft.value },
            ], state.revision)
            if (mounted.current) {
              setNotice(ok
                ? { kind: 'saved', acceptedKey: acceptedKeyOf(draft.value) }
                : { kind: 'rejected', acceptedKey })
            }
          } catch {
            if (mounted.current) setNotice({ kind: 'transport', acceptedKey })
          } finally {
            if (mounted.current) setSaving(false)
          }
        }

        const visibleNotice = notice === null || notice.kind === 'saved' || notice.acceptedKey === acceptedKey ? notice : null
        const feedback = visibleNotice?.kind === 'saved'
          ? { text: t('saved.success'), tone: 'success' }
          : visibleNotice?.kind === 'rejected'
            ? { text: t('saved.failed'), tone: 'error' }
            : visibleNotice?.kind === 'transport'
              ? { text: t('save.transport'), tone: 'error' }
              : dirty
                ? { text: t('draft.dirty'), tone: 'neutral' }
                : { text: '', tone: 'neutral' }

        return h('div', { className: 'wfsp-root', 'data-plugin-config': 'web-fetch-system-proxy' },
          h('style', null, CSS),
          h('section', { className: 'wfsp-card', 'aria-labelledby': `${id}-title` },
            h('div', { className: 'wfsp-head' },
              h('div', null,
                h('h4', { className: 'wfsp-title', id: `${id}-title` }, t('section.title')),
                h('p', { className: 'wfsp-help' }, t('section.help')),
              ),
              h('div', { className: 'wfsp-badge', title: t('saved.label') },
                h('span', { className: 'wfsp-badge-dot', 'aria-hidden': true }),
                h('span', null, t('saved.label')),
                h('span', { className: 'wfsp-badge-value' }, savedText),
              ),
            ),
            !state.writable ? h('p', { className: 'wfsp-readonly', role: 'status' }, t('readonly')) : null,
            h('fieldset', { className: 'wfsp-modes', disabled },
              h('legend', null, t('mode.legend')),
              h('div', { className: 'wfsp-options' },
                ...MODES.map(mode => h(ModeOption, {
                  key: mode,
                  mode,
                  selected: choice === mode,
                  disabled,
                  name: radioName,
                  t,
                  onChange: choose,
                })),
              ),
            ),
            choice === 'fixed' ? h('div', { className: 'wfsp-field' },
              h('label', { htmlFor: inputId }, t('fixed.label')),
              h('input', {
                id: inputId,
                className: 'wfsp-input',
                type: 'text',
                value: fixedText,
                placeholder: t('fixed.placeholder'),
                disabled,
                autoComplete: 'off',
                autoCapitalize: 'off',
                spellCheck: false,
                'aria-invalid': validation === null ? 'false' : 'true',
                'aria-describedby': validation === null ? hintId : `${hintId} ${errorId}`,
                onChange: event => editFixed(event.target.value),
              }),
              h('p', { className: 'wfsp-hint', id: hintId }, t('fixed.hint')),
              validation === null ? null : h('p', { className: 'wfsp-error', id: errorId, role: 'alert' }, t(validation)),
            ) : null,
            h('div', { className: 'wfsp-footer' },
              h('p', { className: 'wfsp-feedback', 'data-tone': feedback.tone, role: visibleNotice?.kind === 'saved' ? 'status' : undefined, 'aria-live': 'polite' }, feedback.text),
              h('div', { className: 'wfsp-actions' },
                h('button', {
                  type: 'button', className: 'wfsp-button wfsp-button-secondary',
                  disabled: disabled || !dirty, onClick: discard,
                }, t('discard')),
                h('button', {
                  type: 'button', className: 'wfsp-button wfsp-button-primary',
                  disabled: disabled || !dirty || !resolved.ok,
                  'aria-busy': saving ? 'true' : undefined,
                  onClick: save,
                }, t(saving ? 'saving' : 'save')),
              ),
            ),
          ),
        )
      }

      const internals = {
        NS,
        ROW_CONFIG_KEY,
        MODES,
        DICTS,
        ProxySettingsPage,
        normalizeAccepted,
        validateFixed,
        resolveDraft,
        isDirty,
        maskProxy,
        summaryText,
      }

      return {
        inject: ['slots', 'locale'],
        apply(ctx) {
          ctx.effect(() => ctx.locale.register(NS, DICTS), 'web-fetch-system-proxy: configuration locale')
          ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
            name: 'plugins.row.config',
            key: ROW_CONFIG_KEY,
            locale: NS,
          }, ProxySettingsPage))
        },
        __internals: internals,
      }
    },
  })
})(globalThis)
