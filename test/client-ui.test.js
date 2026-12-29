import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import TestRenderer, { act } from 'react-test-renderer'
import { resolveModelApiProxy } from '../src/model-api-proxy.js'

let artifact
const previousLoader = globalThis.__ModuleLoader__
try {
  globalThis.__ModuleLoader__ = {
    load(definition) {
      artifact = definition
    },
  }
  const url = new URL('../client.js', import.meta.url)
  url.searchParams.set('client-ui-test', `${Date.now()}-${Math.random()}`)
  await import(url.href)
} finally {
  if (previousLoader === undefined) delete globalThis.__ModuleLoader__
  else globalThis.__ModuleLoader__ = previousLoader
}

assert.ok(artifact, 'client artifact registers through the DSH module loader')
const plugin = artifact.factory((name) => {
  assert.equal(name, 'react')
  return React
})
const ui = plugin.__internals

function translate(locale) {
  const dictionary = ui.DICTS[locale]
  return (key, params = {}) => dictionary[key].replace(/\{(\w+)\}/g, (_, name) => String(params[name]))
}

function pageProps({ value = 'direct', writable = true, status = 'ready', view = 'page', locale = 'zh', revision = 7 } = {}) {
  return {
    view,
    t: translate(locale),
    form: {
      state: {
        status,
        value: status === 'loading' || status === 'unavailable' ? undefined : {
          maxResponseBytes: 5_000_000,
          maxBodyChars: 100_000,
          timeoutMs: 30_000,
          maxRedirects: 5,
          userAgent: 'deepseek-harness/0.4.0-alpha.1',
          modelApiProxy: value,
        },
        base: {},
        user: {},
        revision,
        writable,
      },
      mutate: async () => true,
    },
  }
}

function renderPage(options) {
  return renderToStaticMarkup(React.createElement(ui.ProxySettingsPage, pageProps(options)))
}

test('the client module registers its localized plugins.row.config page for the exact bundle row', () => {
  assert.equal(artifact.id, 'dsh-web-fetch-system-proxy')
  assert.deepEqual(plugin.inject, ['slots', 'locale'])
  const registered = []
  const locales = []
  let owner
  const ctx = {
    effect(factory) {
      const cleanup = factory()
      assert.equal(typeof cleanup, 'function')
      cleanup()
    },
    locale: {
      register(namespace, dictionaries) {
        locales.push({ namespace, dictionaries })
        return () => {}
      },
    },
    slots: {
      inject(name, factory) {
        owner = name
        factory()
      },
      register(options, component) {
        registered.push({ options, component })
        return () => {}
      },
    },
  }
  plugin.apply(ctx)
  assert.equal(owner, 'plugins.row.config')
  assert.equal(registered.length, 1)
  assert.equal(registered[0].options.name, 'plugins.row.config')
  assert.equal(registered[0].options.key, 'dsh-web-fetch-system-proxy#web-fetch-system-proxy')
  assert.equal(registered[0].options.locale, ui.NS)
  assert.equal(typeof registered[0].component, 'function')
  assert.equal(locales.length, 1)
  assert.equal(locales[0].namespace, ui.NS)
  assert.deepEqual(Object.keys(locales[0].dictionaries).sort(), ['en', 'zh'])
  assert.deepEqual(Object.keys(locales[0].dictionaries.zh).sort(), Object.keys(locales[0].dictionaries.en).sort())
  for (const dictionary of Object.values(locales[0].dictionaries)) {
    for (const value of Object.values(dictionary)) {
      assert.equal(typeof value, 'string')
      assert.ok(value.length > 0)
    }
  }
})

test('the UI maps every accepted modelApiProxy value back to the correct control', () => {
  assert.deepEqual(ui.normalizeAccepted(undefined), { mode: 'direct', fixed: '' })
  assert.deepEqual(ui.normalizeAccepted(null), { mode: 'direct', fixed: '' })
  assert.deepEqual(ui.normalizeAccepted(''), { mode: 'direct', fixed: '' })
  for (const value of ['direct', 'DIRECT', 'off', 'none']) {
    assert.deepEqual(ui.normalizeAccepted(value), { mode: 'direct', fixed: '' })
  }
  assert.deepEqual(ui.normalizeAccepted('system'), { mode: 'system', fixed: '' })
  assert.deepEqual(ui.normalizeAccepted('SYSTEM'), { mode: 'system', fixed: '' })
  assert.deepEqual(ui.normalizeAccepted(7890), { mode: 'fixed', fixed: '7890' })
  assert.deepEqual(ui.normalizeAccepted('http://127.0.0.1:7890'), { mode: 'fixed', fixed: 'http://127.0.0.1:7890' })
})

test('fixed proxy validation accepts local ports, host:port, IPv6, and credential-bearing HTTP(S) URLs', () => {
  for (const text of [
    '7890',
    '1',
    '65535',
    '127.0.0.1:7890',
    'localhost:8080',
    '[::1]:7890',
    'http://127.0.0.1:7890',
    'https://proxy.example:8443',
    'http://user:pass@proxy.example:8080',
  ]) {
    assert.deepEqual(ui.validateFixed(text), { ok: true, value: text, error: null }, text)
  }
})

test('fixed proxy validation blocks missing, out-of-range, SOCKS, and path-bearing values', () => {
  assert.deepEqual(ui.validateFixed('   '), { ok: false, error: 'validation.required' })
  for (const text of ['0', '65536', '999999999999999999999']) {
    assert.deepEqual(ui.validateFixed(text), { ok: false, error: 'validation.port' }, text)
  }
  for (const text of [
    'not-a-proxy',
    'socks5://127.0.0.1:1080',
    'ftp://127.0.0.1:21',
    'http://127.0.0.1:7890/path',
    'http://127.0.0.1:7890/?x=1',
    'http://127.0.0.1:7890/#fragment',
    'http://127.0.0.1:0',
    '127.0.0.1:0',
    'http://[broken',
  ]) {
    assert.equal(ui.validateFixed(text).ok, false, text)
  }
})

test('client fixed-proxy validation agrees with the authoritative Host resolver', () => {
  const corpus = [
    '7890', '0', '65536', '00000', '127.0.0.1:7890', 'localhost:8080', '[::1]:7890', 'proxy.example:7890',
    'not-a-proxy', 'proxy?query:7890', 'proxy#fragment:7890', 'proxy/path:7890', 'bad%20host:7890',
    'user:pass@proxy.example:7890', 'http://127.0.0.1:7890', 'https://proxy.example:8443',
    'http://user:pass@proxy.example:8080', 'http://127.0.0.1:7890/', 'http://127.0.0.1:7890?x=1',
    'http://127.0.0.1:7890/#fragment', 'http://127.0.0.1:0', 'socks5://127.0.0.1:1080',
    'ftp://127.0.0.1:21', 'http://[broken', 'https://proxy.example:8443/api',
  ]
  for (const text of corpus) {
    let hostAccepts = true
    try {
      assert.equal(resolveModelApiProxy(text).mode, 'fixed')
    } catch {
      hostAccepts = false
    }
    assert.equal(ui.validateFixed(text).ok, hostAccepts, `Host/client parity for ${text}`)
  }
})

test('draft helpers distinguish dirty state and keep non-fixed modes valid', () => {
  assert.deepEqual(ui.resolveDraft('direct', 'ignored'), { ok: true, value: 'direct', error: null })
  assert.deepEqual(ui.resolveDraft('system', ''), { ok: true, value: 'system', error: null })
  assert.deepEqual(ui.resolveDraft('fixed', '7890'), { ok: true, value: '7890', error: null })
  assert.equal(ui.resolveDraft('fixed', '0').error, 'validation.port')
  assert.equal(ui.isDirty({ mode: 'direct', value: 'direct' }, { mode: 'direct', fixed: '' }), false)
  assert.equal(ui.isDirty({ mode: 'system', value: 'system' }, { mode: 'direct', fixed: '' }), true)
  assert.equal(ui.isDirty({ mode: 'fixed', value: '7890' }, { mode: 'fixed', fixed: '7890' }), false)
  assert.equal(ui.isDirty({ mode: 'fixed', value: ' 7890 ' }, { mode: 'fixed', fixed: '7890' }), false)
  assert.equal(ui.isDirty({ mode: 'fixed', value: '7891' }, { mode: 'fixed', fixed: '7890' }), true)
})

test('saved-value summaries show the mode and never expose proxy credentials', () => {
  assert.equal(ui.maskProxy('http://user:secret@proxy.example:8080'), 'http://***@proxy.example:8080')
  assert.equal(ui.maskProxy('user:secret@127.0.0.1:7890'), 'http://***@127.0.0.1:7890')
  assert.equal(ui.maskProxy('http://127.0.0.1:7890'), 'http://127.0.0.1:7890')
  assert.equal(ui.maskProxy('7890'), '7890')
  assert.doesNotMatch(ui.maskProxy('http://user:secret@proxy.example:8080'), /user|secret/)

  const t = (key, params) => params === undefined ? key : `${key}:${JSON.stringify(params)}`
  assert.equal(ui.summaryText({ mode: 'direct', fixed: '' }, t), 'summary.direct')
  assert.equal(ui.summaryText({ mode: 'system', fixed: '' }, t), 'summary.system')
  const fixedSummary = ui.summaryText({ mode: 'fixed', fixed: 'http://user:secret@proxy.example:8080' }, t)
  assert.match(fixedSummary, /summary\.fixed/)
  assert.match(fixedSummary, /http:\/\/\*\*\*@proxy\.example:8080/)
  assert.doesNotMatch(fixedSummary, /secret/)
})

test('the real React component server-renders all three modes with native radio controls', () => {
  const direct = renderPage({ value: 'direct' })
  assert.match(direct, /data-plugin-config="web-fetch-system-proxy"/)
  assert.match(direct, /模型 API 请求出口/)
  assert.match(direct, /不走代理/)
  assert.match(direct, /跟随系统代理/)
  assert.match(direct, /固定代理/)
  assert.equal((direct.match(/type="radio"/g) ?? []).length, 3)
  assert.equal((direct.match(/checked=""/g) ?? []).length, 1)
  assert.match(direct, /checked="" value="direct"/)
  assert.doesNotMatch(direct, /class="wfsp-input"/)
  assert.match(direct, /当前已保存/)
  assert.match(direct, /<fieldset class="wfsp-modes">/)

  const system = renderPage({ value: 'system' })
  assert.match(system, /checked="" value="system"/)
  assert.doesNotMatch(system, /class="wfsp-input"/)

  const fixed = renderPage({ value: '7890' })
  assert.match(fixed, /checked="" value="fixed"/)
  assert.match(fixed, /class="wfsp-input"/)
  assert.match(fixed, /value="7890"/)
  assert.match(fixed, /aria-invalid="false"/)
  assert.match(fixed, /固定代理：7890/)
})

test('the component renders English copy, masked fixed summaries, and loading/unavailable states', () => {
  const english = renderPage({ value: 'system', locale: 'en' })
  assert.match(english, /Model API request egress/)
  assert.match(english, /Follow system proxy/)
  assert.match(english, /Saved value/)

  const masked = renderPage({ value: 'http://user:secret@proxy.example:8080' })
  assert.match(masked, /固定代理：http:\/\/\*\*\*@proxy.example:8080/)
  assert.doesNotMatch(masked.split('class="wfsp-input"')[0], /secret/)
  assert.match(renderToStaticMarkup(React.createElement(ui.ProxySettingsPage, pageProps({ value: 'http://user:secret@proxy.example:8080', view: 'summary' }))), /http:\/\/\*\*\*@proxy\.example:8080/)

  const loading = renderPage({ status: 'loading' })
  assert.match(loading, /正在读取当前配置/)
  assert.doesNotMatch(loading, /type="radio"/)
  const unavailable = renderPage({ status: 'unavailable' })
  assert.match(unavailable, /当前配置不可用/)
})

test('a read-only namespace shows a readable warning and disables mode, input, and save controls', async () => {
  const readOnly = renderPage({ value: 'fixed', writable: false })
  assert.match(readOnly, /当前配置为只读，无法保存/)
  assert.match(readOnly, /<fieldset class="wfsp-modes" disabled="">/)
  assert.match(readOnly, /<input[^>]+class="wfsp-radio"[^>]+disabled=""/)
  assert.match(readOnly, /<button[^>]+disabled=""[^>]*>撤销更改<\/button>/)
  assert.match(readOnly, /<button[^>]+disabled=""[^>]*>保存<\/button>/)
  const clientSource = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(clientSource, /\.wfsp-feedback\[data-tone='success'\] \{ color: var\(--dsw-alias-label-primary\); font-weight: 500; \}/)
  assert.match(clientSource, /\.wfsp-readonly \{[\s\S]*?border: 1px solid var\(--dsw-alias-state-warn-primary\);[\s\S]*?color: var\(--dsw-alias-label-primary\);[\s\S]*?\}/)
  assert.doesNotMatch(clientSource.match(/\.wfsp-readonly \{[\s\S]*?\}/)?.[0] ?? '', /color: var\(--dsw-alias-state-warn-primary\)/)
})

test('interactive form stages fixed port input, blocks invalid values, saves one atomic path op, and discards', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const calls = []
  const props = pageProps({ value: 'direct' })
  props.form.mutate = async (ops, revision) => {
    calls.push({ ops, revision })
    return true
  }
  let renderer
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(ui.ProxySettingsPage, props))
  })
  try {
    const root = renderer.root
    const radio = value => root.find(node => node.type === 'input' && node.props.type === 'radio' && node.props.value === value)
    const button = text => root.find(node => node.type === 'button' && node.children.join('') === text)
    const feedback = () => root.find(node => node.type === 'p' && node.props.className === 'wfsp-feedback').children.join('')

    assert.equal(button('保存').props.disabled, true)
    assert.equal(button('撤销更改').props.disabled, true)
    await act(async () => { radio('system').props.onChange() })
    assert.equal(button('保存').props.disabled, false)
    assert.equal(feedback(), '有未保存的更改')
    await act(async () => { button('撤销更改').props.onClick() })
    assert.equal(radio('direct').props.checked, true)
    assert.equal(button('保存').props.disabled, true)

    await act(async () => { radio('fixed').props.onChange() })
    assert.equal(root.findAllByProps({ className: 'wfsp-input' }).length, 1)
    const input = () => root.findByProps({ className: 'wfsp-input' })
    assert.equal(input().props.value, '')
    assert.equal(input().props['aria-invalid'], 'true')
    assert.equal(root.findByProps({ className: 'wfsp-error' }).children.join(''), '请输入代理端口或 HTTP(S) 代理地址。')
    assert.equal(button('保存').props.disabled, true)

    await act(async () => { input().props.onChange({ target: { value: '0' } }) })
    assert.equal(root.findByProps({ className: 'wfsp-error' }).children.join(''), '端口必须是 1–65535 的整数。')
    assert.equal(button('保存').props.disabled, true)

    await act(async () => { input().props.onChange({ target: { value: '7890' } }) })
    assert.equal(input().props['aria-invalid'], 'false')
    assert.equal(button('保存').props.disabled, false)
    await act(async () => { await button('保存').props.onClick() })
    assert.deepEqual(calls, [{ ops: [{ op: 'set', path: ['modelApiProxy'], value: '7890' }], revision: 7 }])
    assert.equal(feedback(), '已保存。新的模型请求将使用此配置。')
    assert.equal(button('保存').props.disabled, false)

    await act(async () => {
      renderer.update(React.createElement(ui.ProxySettingsPage, pageProps({ value: '7890' })))
    })
    assert.equal(root.findByProps({ className: 'wfsp-badge-value' }).children.join(''), '固定代理：7890')
    assert.equal(input().props.value, '7890')
    assert.equal(button('保存').props.disabled, true)
    assert.equal(feedback(), '已保存。新的模型请求将使用此配置。')

    // A different session accepts another value. The badge and radio follow
    // that snapshot, but this page's saved notice must not claim it saved it.
    await act(async () => {
      renderer.update(React.createElement(ui.ProxySettingsPage, pageProps({ value: 'system', revision: 8 })))
    })
    assert.equal(root.findByProps({ className: 'wfsp-badge-value' }).children.join(''), '跟随系统代理')
    assert.equal(radio('system').props.checked, true)
    assert.equal(root.findAllByProps({ className: 'wfsp-input' }).length, 0)
    assert.equal(feedback(), '')
  } finally {
    await act(async () => { renderer.unmount() })
  }
})

test('interactive form shows a rejection when DSH refuses a save and does not lose the draft', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const props = pageProps({ value: 'direct' })
  props.form.mutate = async () => false
  let renderer
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(ui.ProxySettingsPage, props))
  })
  try {
    const root = renderer.root
    const radio = value => root.find(node => node.type === 'input' && node.props.type === 'radio' && node.props.value === value)
    const button = text => root.find(node => node.type === 'button' && node.children.join('') === text)
    await act(async () => { radio('system').props.onChange() })
    await act(async () => { await button('保存').props.onClick() })
    assert.equal(root.findByProps({ className: 'wfsp-feedback' }).children.join(''), 'DSH 未接受此配置，请检查代理地址或稍后重试。')
    assert.equal(radio('system').props.checked, true)
    assert.equal(button('保存').props.disabled, false)
  } finally {
    await act(async () => { renderer.unmount() })
  }
})

test('a recovery read with a different external value does not erase a pending draft after a rejected save', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const calls = []
  const props = pageProps({ value: 'direct' })
  props.form.mutate = async (ops, revision) => {
    calls.push({ ops, revision })
    return false
  }
  let renderer
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(ui.ProxySettingsPage, props))
  })
  try {
    const root = renderer.root
    const radio = value => root.find(node => node.type === 'input' && node.props.type === 'radio' && node.props.value === value)
    const button = text => root.find(node => node.type === 'button' && node.children.join('') === text)
    await act(async () => { radio('system').props.onChange() })
    await act(async () => { await button('保存').props.onClick() })
    assert.equal(calls.length, 1)

    // The rejected mutation is followed by the Host's recovery read. Another
    // writer has moved accepted state to fixed:5999; the user's unsaved system
    // choice is unrelated to that value and must survive.
    const recovered = pageProps({ value: '5999', revision: 8 })
    recovered.form.mutate = props.form.mutate
    await act(async () => { renderer.update(React.createElement(ui.ProxySettingsPage, recovered)) })
    assert.equal(radio('system').props.checked, true)
    assert.equal(root.findByProps({ className: 'wfsp-badge-value' }).children.join(''), '固定代理：5999')
    assert.equal(button('保存').props.disabled, false)
    assert.equal(root.findByProps({ className: 'wfsp-feedback' }).children.join(''), '有未保存的更改')

    // Retrying sends the preserved draft, not the unrelated recovery value.
    await act(async () => { await button('保存').props.onClick() })
    assert.equal(calls.length, 2)
    assert.deepEqual(calls[1], { ops: [{ op: 'set', path: ['modelApiProxy'], value: 'system' }], revision: 8 })
    assert.equal(radio('system').props.checked, true)
  } finally {
    await act(async () => { renderer.unmount() })
  }
})
