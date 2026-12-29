import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))

assert.equal(manifest.name, 'dsh-web-fetch-system-proxy')
assert.equal(manifest.type, 'module')
assert.equal(manifest.engines.dsh, '^0.4.0-alpha.1')
assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
assert.equal(manifest.dsh.client.platform, 'web')
assert.equal(manifest.dsh.client.immediately, true)
assert.deepEqual(manifest.dsh.client.inject, [
  '@deepseek-ai/dsh-client-ui-plugin-manager',
  '@deepseek-ai/dsh-client-ui-settings',
])
assert.equal(manifest.dependencies.undici, '8.12.4')
assert.equal(manifest.dependencies['@deepseek-ai/schemastery'], '3.20.2-alpha.3')
assert.deepEqual(Object.keys(manifest.dependencies), ['@deepseek-ai/schemastery', 'undici'], 'keep the runtime dependency surface minimal')

for (const field of ['.', './client', './locale/*.json', './icon', './package.json']) {
  assert.ok(manifest.exports[field], `missing export ${field}`)
}
for (const entry of manifest.files) {
  const target = path.join(root, entry)
  await stat(target)
}

const locales = ['en', 'zh']
for (const locale of locales) {
  const messages = JSON.parse(await readFile(path.join(root, 'locale', `${locale}.json`), 'utf8'))
  assert.ok(messages.meta.title.trim().length > 0, `${locale} title`)
  assert.ok(messages.meta.description.trim().length > 0, `${locale} description`)
  assert.equal(/<[^>]+>|https?:\/\//.test(`${messages.meta.title} ${messages.meta.description}`), false, `${locale} meta is plain text`)
}

const icon = await readFile(path.join(root, 'icon.svg'))
assert.ok(icon.byteLength > 0 && icon.byteLength <= 256 * 1024, 'icon is a bounded SVG')
const svg = icon.toString('utf8')
assert.match(svg, /^<svg[^>]+viewBox="0 0 36 36"/)
for (const forbidden of ['<script', '<style', '<foreignObject', '<image', 'onload=', 'javascript:']) {
  assert.equal(svg.includes(forbidden), false, `icon must not contain ${forbidden}`)
}

const patch = await readFile(path.join(root, 'cordis.patch.yml'), 'utf8')
assert.match(patch, /id: web-fetch-http[\s\S]*disabled: true/)
assert.match(patch, /name: dsh-web-fetch-system-proxy/)

const client = await readFile(path.join(root, 'client.js'), 'utf8')
assert.match(client, /__ModuleLoader__\.load\(\{[\s\S]*id: 'dsh-web-fetch-system-proxy'/)
assert.match(client, /name: 'plugins\.row\.config'/)
assert.match(client, /key: ROW_CONFIG_KEY/)
assert.doesNotMatch(client, /@deepseek-ai\/dsh-client-ui-primitives/, 'the client must not import private UI primitives')

for (const source of [
  'src/index.js',
  'src/provider.js',
  'src/model-api-proxy.js',
  'src/proxy-route.js',
  'src/windows-registry.js',
  'src/transport-failure.js',
  'src/errors.js',
]) {
  const text = await readFile(path.join(root, source), 'utf8')
  const dshImports = [...text.matchAll(/from ['"](@deepseek-ai\/[^'"]+)['"]/g)].map(match => match[1])
  const allowed = source === 'src/index.js' ? ['@deepseek-ai/schemastery'] : []
  assert.deepEqual(dshImports, allowed, `${source} may import only the public schema library where declared`)
}

console.log(`package checks passed: ${manifest.name}@${manifest.version}`)
