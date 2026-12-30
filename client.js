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
      '.sw-wb-panel-brand{display:inline-flex;align-items:center;gap:7px;min-width:0;color:var(--dsw-alias-label-primary,#1d1d1f);font-weight:650}',
      '.sw-wb-panel-brand span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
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

    // The host sidebar renders outside the carrier. Match superwhale-mark.svg
    // and let its cutouts show the actual background in every selection state.
    const whalePath = [
      'M3 27C3 18.5 10.8 11.4 21.8 12.7C24.4 11.6 26.8 10.6 29.3 10.8C30.1 10.8 30.2 11.3 29.5 11.8C27.2 13.2 27.7 14.6 29.5 16.2C32.5 18.7 35.4 21.7 38.9 23.6C40.9 24.7 41.8 22.3 40.2 21.1C36.8 18.6 36.1 14.3 37.8 10.6Q38.3 9.4 38.9 10.7C40 13.7 43.3 13 44.4 17C47 14.8 50.4 15.6 52.9 13.4Q54 12.4 54 14C53.7 19.2 50.8 21.7 47.1 22.1C45.9 22.2 45.6 23.2 45.3 24.9C44.4 30.4 42.2 35.3 38.5 39.4C38 40 39 40.5 42.5 41.8Q44.5 42.7 41.9 43.5C39.4 44.3 36.3 44 34 43.6C30.8 46 27.2 47 22.3 47C11.9 47 3 38 3 27Z',
      'M7.7 23.5C13.8 22.5 21.2 26.6 25.1 31.8C28.5 36.2 30.6 40.2 33.5 42.6C29.2 43.4 25.7 39.8 21 37.7Q19.3 37 19.9 39C20.5 41.1 20.6 42.8 17.5 41.8C11.6 39.9 7.2 33.7 6.3 25.6Q6.1 23.7 7.7 23.5Z',
      'M28.7 25.4C31.4 23.2 35.7 25.7 37.3 31.2C35 32.5 32.3 31.8 31.9 29.1Q31.6 27 28.7 25.4ZM30.2 27.6a.9.9 0 1 0 0 1.8a.9.9 0 1 0 0-1.8Z',
    ].join(' ')

    function WhaleMark({ size = 18 }) {
      return h('svg', {
        viewBox: '0 0 56 56', width: size, height: size, fill: 'currentColor',
        'aria-hidden': 'true', focusable: false, className: 'sw-wb-entry-icon sw-wb-whale',
      }, h('path', { d: whalePath, fillRule: 'evenodd' }))
    }

    function WorkbenchPanel({ t }) {
      const url = getEntryUrl()
      return h('div', { className: 'sw-wb-panel', 'data-superwhale-panel': 'true' },
        h('div', { className: 'sw-wb-panel-bar' },
          h('span', { className: 'sw-wb-panel-brand' }, h(WhaleMark, { size: 16 }), h('span', null, t('panelTitle'))),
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
        }, (props) => h(WhaleMark, props))), NS + ':sidebar-row')
        ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
        }, (props) => h(WorkbenchPanel, { ...props, t }))), NS + ':main-panel')
      },
    }
  },
})
