import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const root = new URL('../', import.meta.url)
const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))

test('client entry manifest: web client export, sidebar activation, packaged files', () => {
  assert.equal(pkg.version, '0.2.17')
  assert.equal(pkg.exports['./client'], './client.js')
  assert.ok(pkg.files.includes('client.js'))
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.equal(pkg.dsh.client.immediately, true)
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-sidebar'))
})

test('client entry registers the sidebar HOC slot with /superwhale link', async () => {
  let definition
  globalThis.window = { __ModuleLoader__: { load(d) { definition = d } } }
  globalThis.document = { querySelector: () => ({ getAttribute: () => 'http://127.0.0.1:59979/superwhale' }) }
  try {
    await import(new URL('client.js', root).href + '?test=' + Date.now())
    assert.equal(definition.id, 'superwhale-bundle-personal')
    const fakeReact = {
      Fragment: Symbol('Fragment'),
      createElement(type, props, ...children) { return { type, props: props || {}, children } },
    }
    const plugin = definition.factory((name) => {
      if (name === 'react') return fakeReact
      throw new Error('unexpected require: ' + name)
    })
    assert.deepEqual(plugin.inject, ['slots', 'locale'])
    let slotName, registration
    const ctx = {
      locale: {
        bind: (ns) => (key) => key === 'open' ? '打开 SuperWhale 工作台' : key,
        register: (ns, dict) => () => {},
      },
      slots: {
        inject: (name, cb) => { slotName = name; return cb() },
        register: (options, component) => { registration = { options, component }; return () => {} },
      },
      effect: (fn) => { fn() },
    }
    plugin.apply(ctx)
    assert.equal(slotName, 'sidebar.session.action')
    assert.equal(registration.options.id, 'superwhale-workbench-entry')
    const element = registration.component({ wide: true, children: { marker: 'children' } })
    const tree = element.type(element.props)
    const link = tree.children.find((c) => c && c.type === 'a')
    assert.ok(link)
    assert.equal(link.props.href, 'http://127.0.0.1:59979/superwhale')
    assert.equal(link.props.target, '_blank')
    assert.equal(link.props['aria-label'], '打开 SuperWhale 工作台')
    assert.equal(link.props['data-superwhale-entry'], 'true')
    assert.ok(link.children.some((c) => c && c.type === 'span' && c.children[0] === '工作台'))
    const railElement = registration.component({ wide: false, children: null })
    const rail = railElement.type(railElement.props)
    const railLink = rail.children.find((c) => c && c.type === 'a')
    assert.ok(railLink.props.className.includes('is-rail'))
    assert.ok(!railLink.children.some((c) => c && c.type === 'span'))
  } finally {
    delete globalThis.window
    delete globalThis.document
  }
})

test('host plugin exposes the fixed /superwhale redirect route', () => {
  const source = readFileSync(new URL('lib/index.js', root), 'utf8')
  assert.match(source, /path:\s*'\/superwhale'/)
  assert.match(source, /auth:\s*'anonymous'/)
  assert.match(source, /kind:\s*'exact'/)
  assert.match(source, /302/)
  assert.match(source, /superwhale-entry-url/)
  assert.match(source, /tapIndex/)
})
