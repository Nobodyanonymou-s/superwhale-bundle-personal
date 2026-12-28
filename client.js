// SuperWhale Workbench entry in DSH's sidebar, beside the New Session button.
// The host plugin serves GET /superwhale -> current carrier URL, so the link
// survives carrier restarts and OS-assigned port changes.
window.__ModuleLoader__.load({
  id: 'superwhale-bundle-personal',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'superwhale-workbench-entry'
    const DICT = {
      zh: { open: '打开 SuperWhale 工作台' },
      en: { open: 'Open SuperWhale Workbench' },
    }
    const CSS = [
      '.sw-wb-entry{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:6px;flex:none;',
      'height:38px;width:38px;padding:0;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);',
      'background:var(--dsw-alias-button-elevated-fill);color:var(--dsw-alias-label-primary);',
      'font:500 14px/22px inherit;text-decoration:none;white-space:nowrap;cursor:pointer;',
      'transition:background-color .15s var(--ds-ease-in-out)}',
      '.sw-wb-entry.is-wide{width:auto;padding:0 12px}',
      '.sw-wb-entry:hover{background:var(--dsw-alias-button-floating-hover)}',
      '.sw-wb-entry:focus-visible{outline:2px solid var(--dsw-alias-label-highlight,var(--dsw-alias-label-primary));outline-offset:2px}',
      '.sw-wb-entry.is-rail{width:36px;height:36px;border-color:transparent;background:transparent;color:var(--dsw-alias-label-secondary)}',
      '.sw-wb-entry.is-rail:hover{background-color:var(--dsw-alias-interactive-bg-hover)}',
      '.sw-wb-entry svg{flex:none;display:block}',
      '@media(prefers-reduced-motion:reduce){.sw-wb-entry{transition:none}}',
    ].join('')

    function WorkbenchIcon() {
      return h('svg', {
        viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
      },
        h('rect', { x: 3, y: 4, width: 18, height: 16, rx: 3 }),
        h('path', { d: 'M3 9h18' }),
        h('path', { d: 'M8 13.5h3M13 13.5h3M8 17h8' }),
      )
    }

    function WorkbenchEntry({ children, wide, t }) {
      const label = t('open')
      const meta = typeof document !== 'undefined' && document.querySelector('meta[name="superwhale-entry-url"]')
      const href = (meta && meta.getAttribute('content')) || '/superwhale'
      return h(React.Fragment, null,
        h('style', { key: 'sw-wb-entry-style' }, CSS),
        children,
        h('a', {
          key: 'sw-wb-entry-link',
          className: 'sw-wb-entry ' + (wide ? 'is-wide' : 'is-rail'),
          href,
          target: '_blank',
          rel: 'noopener noreferrer',
          'aria-label': label,
          title: label,
          'data-superwhale-entry': 'true',
        },
          h(WorkbenchIcon),
          wide ? h('span', null, '工作台') : null,
        ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, DICT), NS + ':dict')
        ctx.effect(() => ctx.slots.inject('sidebar.session.action', () => ctx.slots.register({
          name: 'sidebar.session.action',
          id: 'superwhale-workbench-entry',
          order: 10,
        }, (props) => h(WorkbenchEntry, { ...props, t }))), NS + ':slot')
      },
    }
  },
})
