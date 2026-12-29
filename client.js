// SuperWhale Workbench global panel entry (below 自动化任务 in DSH's sidebar).
// The Host injects the absolute /superwhale URL because DSH Desktop's page origin
// is dsh-app://app; relative URLs would resolve inside the app scheme.
window.__ModuleLoader__.load({
  id: 'superwhale-bundle-personal',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'superwhale-workbench-entry'
    const PANEL_ID = 'superwhale-workbench'
    const DICT = {
      zh: { panel: '工作台', panelTitle: 'SuperWhale 工作台', openExternal: '在新窗口打开' },
      en: { panel: 'Workbench', panelTitle: 'SuperWhale Workbench', openExternal: 'Open in new window' },
    }
    const CSS = [
      '.sw-wb-entry-icon{display:block;flex:none}',
      '.sw-wb-panel{box-sizing:border-box;display:flex;flex-direction:column;width:100%;height:100%;min-height:0;background:var(--dsw-alias-bg-l1,#f7f7f8)}',
      '.sw-wb-panel-bar{flex:none;display:flex;align-items:center;justify-content:space-between;gap:12px;height:44px;padding:0 16px;',
      'border-bottom:1px solid var(--dsw-alias-border-l3,rgba(127,127,127,.18));font:550 12px/1.4 Inter,ui-sans-serif,system-ui,sans-serif;letter-spacing:-.005em;color:var(--dsw-alias-label-secondary,#6b6b76);background:color-mix(in srgb,var(--dsw-alias-bg-l1,#f7f7f8) 92%,transparent);backdrop-filter:blur(12px)}',
      '.sw-wb-panel-link{color:var(--dsw-alias-label-secondary,#6b6b76);text-decoration:none;white-space:nowrap;border:1px solid var(--dsw-alias-border-l3,rgba(127,127,127,.24));border-radius:7px;padding:5px 9px;transition:background .16s,border-color .16s,color .16s}',
      '.sw-wb-panel-link:hover{color:var(--dsw-alias-label-primary,#1d1d1f);background:var(--dsw-alias-fill-l2,rgba(127,127,127,.08));border-color:var(--dsw-alias-border-l2,rgba(127,127,127,.36))}',
      '.sw-wb-panel-frame{flex:1;display:block;width:100%;min-height:0;border:0;background:var(--dsw-alias-bg-l1,#f7f7f8)}',
    ].join('')

    function getEntryUrl() {
      const meta = typeof document !== 'undefined' && document.querySelector('meta[name="superwhale-entry-url"]')
      return (meta && meta.getAttribute('content')) || '/superwhale'
    }

    function WorkbenchIcon({ size = 18 }) {
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
        className: 'sw-wb-entry-icon',
      },
        h('rect', { x: 3, y: 4, width: 18, height: 16, rx: 3 }),
        h('path', { d: 'M3 9h18' }),
        h('path', { d: 'M8 13.5h3M13 13.5h3M8 17h8' }),
      )
    }

    function WorkbenchPanel({ t }) {
      const url = getEntryUrl()
      return h('div', { className: 'sw-wb-panel', 'data-superwhale-panel': 'true' },
        h('div', { className: 'sw-wb-panel-bar' },
          h('span', null, t('panelTitle')),
          h('a', { className: 'sw-wb-panel-link', href: url, target: '_blank', rel: 'noopener noreferrer' }, t('openExternal')),
        ),
        h('iframe', {
          className: 'sw-wb-panel-frame',
          src: url,
          title: t('panelTitle'),
          allow: 'clipboard-read; clipboard-write',
        }),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, DICT), NS + ':dict')
        ctx.effect(() => {
          // Inject the tiny style sheet once into the document head.
          if (typeof document === 'undefined' || !document.head || document.getElementById('superwhale-workbench-style')) return () => {}
          const style = document.createElement('style')
          style.id = 'superwhale-workbench-style'
          style.textContent = CSS
          document.head.appendChild(style)
          return () => { try { style.remove() } catch {} }
        }, NS + ':style')
        ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 11,
          locale: NS,
          label: () => t('panel'),
        }, (props) => h(WorkbenchIcon, props))), NS + ':sidebar-row')
        ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
        }, (props) => h(WorkbenchPanel, { ...props, t }))), NS + ':main-panel')
      },
    }
  },
})
