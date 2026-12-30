import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const root = new URL('../', import.meta.url)
const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'))

test('client entry manifest: web client export, sidebar activation, packaged files', () => {
  assert.equal(pkg.version, '0.2.22')
  assert.equal(pkg.exports['./client'], './client.js')
  assert.ok(pkg.files.includes('client.js'))
  assert.ok(pkg.files.includes('docs/'))
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.equal(pkg.dsh.client.immediately, true)
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-sidebar'))
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-layout'))
  const mascot = readFileSync(new URL('carrier/assets/superwhale-mascot.svg', root), 'utf8')
  const workbench = readFileSync(new URL('carrier/workbench.html', root), 'utf8')
  assert.match(workbench, /rel="icon" type="image\/svg\+xml" href="\/assets\/superwhale-mark\.svg"/)
  assert.match(workbench, /className:"sw-brand"[^]*?src:"\/assets\/superwhale-mark\.svg"/)
  assert.match(workbench, /className:"sw-login-brand"[^]*?src:"\/assets\/superwhale-mascot\.svg"/)
  assert.equal(mascot.match(/href="#fin-ear"/g)?.length, 2)
  assert.equal(mascot.match(/href="#hair-bow"/g)?.length, 1)
})

test('client entry registers the automations-below panel row and main panel', async () => {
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
    const regs = new Map()
    const ctx = {
      locale: {
        bind: (ns) => (key) => ({ panel: '工作台', panelTitle: 'SuperWhale 工作台', openExternal: '在新窗口打开' })[key] || key,
        register: (ns, dict) => () => {},
      },
      slots: {
        inject: (name, cb) => { const dispose = cb(); return dispose },
        register: (options, component) => { regs.set(options.name, { options, component }); return () => {} },
      },
      effect: (fn) => { fn() },
    }
    plugin.apply(ctx)
    assert.equal(regs.has('sidebar.session.action'), false)

    const row = regs.get('sidebar.panellist')
    assert.ok(row)
    assert.equal(row.options.id, 'superwhale-workbench')
    assert.equal(row.options.order, 11)
    assert.equal(row.options.label(), '工作台')
    const icon = row.component({ size: 16 })
    const iconSvg = icon.type(icon.props)
    assert.equal(iconSvg.type, 'svg')
    assert.equal(iconSvg.props.width, 16)
    const mark = readFileSync(new URL('carrier/assets/superwhale-mark.svg', root), 'utf8')
    assert.equal(iconSvg.props.viewBox, mark.match(/viewBox="([^"]+)"/)[1])
    assert.equal(iconSvg.props.fill, 'currentColor')
    assert.equal(iconSvg.props['aria-hidden'], 'true')
    assert.equal(iconSvg.children[0].props.fillRule, 'evenodd')
    assert.equal(iconSvg.children[0].props.d, mark.match(/<path[^>]* d="([^"]+)"/)[1].trim().replace(/\s+/g, ' '))

    const main = regs.get('main')
    assert.ok(main)
    assert.equal(main.options.key, 'superwhale-workbench')
    const panelEl = main.component({})
    const panel = panelEl.type(panelEl.props)
    assert.equal(panel.props['data-superwhale-panel'], 'true')
    const iframe = panel.children.find((c) => c && c.type === 'iframe')
    assert.ok(iframe)
    assert.equal(iframe.props.src, 'http://127.0.0.1:59979/superwhale')
    assert.equal(iframe.props.title, 'SuperWhale 工作台')
    const bar = panel.children.find((c) => c && c.props && c.props.className === 'sw-wb-panel-bar')
    const link = bar.children.find((c) => c && c.type === 'a')
    assert.equal(link.props.href, 'http://127.0.0.1:59979/superwhale')
    assert.equal(link.props.target, '_blank')
    assert.equal(link.children[0], '在新窗口打开')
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

test('EDD reference docs link the abridged whitepaper, ADR-0005 and model', () => {
  const read = (p) => readFileSync(new URL(p, root), 'utf8')
  const index = read('docs/edd/README.md')
  const excerpt = read('docs/edd/whitepaper-excerpt.md')
  const model = read('docs/edd/economic-model.md')
  const adr = read('docs/edd/ADR-0005-单位性质与三条线.md')
  for (const doc of [index, excerpt]) assert.ok(doc.includes('](economic-model.md)'))
  assert.ok(model.includes('](model-example.mjs)'))
  assert.match(index, /whitepaper-excerpt\.md/)
  assert.match(index, /ADR-0005/)
  assert.match(adr, /三条线互不换算/)
  for (const heading of ['## 0. ', '## 1. ', '## 2. ', '## 3. ', '## 7. ', '## 8. ', '## 10. ']) {
    assert.ok(excerpt.includes(heading), 'excerpt should keep ' + heading)
  }
  for (const omitted of ['## 4. ', '## 5. ', '## 6. ', '## 9. ']) {
    assert.ok(!excerpt.includes(omitted), 'excerpt should omit ' + omitted)
  }
  assert.equal((excerpt.match(/^## 0\. /gm) || []).length, 1, 'section 0 heading appears once')
})

test('EDD model worked examples pass their numerical checks offline', () => {
  execFileSync(process.execPath, ['docs/edd/model-example.mjs'], { cwd: root, windowsHide: true })
})
