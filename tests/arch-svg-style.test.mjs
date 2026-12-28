import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inlineArchSvgStyles, normalizeArchCards } from '../carrier/arch-svg-style.mjs'

const HTML = `<!doctype html><html><head>
<style>body { color: red; } .toolbar { display: flex; }</style>
<style>
  :root, [data-theme="dark"] { --bg: #020617; --mask: #0f172a; --frontend-fill: rgba(8,51,68,.4); --frontend-stroke: #22d3ee; }
  [data-theme="light"] { --bg: #ffffff; --mask: #f8fafc; --frontend-fill: rgba(8,51,68,.08); --frontend-stroke: #0891b2; }
  .c-frontend { fill: var(--frontend-fill); stroke: var(--frontend-stroke); }
  .c-region { stroke: var(--mask); }
  svg[data-node-ui] .c-frontend { stroke-width: 1.25px; }
  .toolbar { display: flex; }
  @keyframes archify-spin { from { opacity: 0; } to { opacity: 1; } }
  @keyframes spin { from { opacity: 0; } to { opacity: 1; } }
</style></head><body>
<div class="diagram-container"><svg viewBox="0 0 10 10" data-preset="classic" data-node-ui=""><style>.t-primary { fill: var(--text); }</style><rect class="c-frontend" width="10" height="10"/></svg></div>
</body></html>`
const SVG = `<svg viewBox="0 0 10 10" data-preset="classic" data-node-ui=""><style>.t-primary { fill: var(--text); }</style><rect class="c-frontend" width="10" height="10"/></svg>`

test('inlineArchSvgStyles embeds theme variables and SVG classes, scoped to the svg', () => {
  const out = inlineArchSvgStyles(HTML, SVG)
  assert.match(out, /data-archify-embed=""/)
  assert.match(out, /data-theme="light"/)
  assert.match(out, /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
  assert.match(out, /--mask: #0f172a/)
  assert.match(out, /svg\[data-archify-embed\] \.c-frontend/)
  assert.match(out, /svg\[data-theme="light"\] \{ --bg: #ffffff/)
  assert.match(out, /svg\[data-archify-embed\] \.c-bg-rect \{ fill: var\(--bg\); \}/)
  assert.match(out, /class="c-bg-rect"/)
})

test('inlineArchSvgStyles does not leak the page body/:root or toolbar rules', () => {
  const out = inlineArchSvgStyles(HTML, SVG)
  assert.doesNotMatch(out, /(^|[\n}])body\s*\{/)
  assert.doesNotMatch(out, /:root/)
  assert.doesNotMatch(out, /\.toolbar/)
  assert.doesNotMatch(out, /@keyframes spin /)
  assert.match(out, /@keyframes archify-spin /)
})

test('inlineArchSvgStyles leaves SVG without an archify stylesheet unchanged', () => {
  assert.equal(inlineArchSvgStyles('<html><body><svg><rect/></svg></body></html>', SVG), SVG)
})

test('normalizeArchCards removes indentation so every card is parsed as HTML', () => {
  const cards = '<div class="cards">\n      <div class="card">A</div>\n\n      <div class="card">B</div>\n</div>'
  const out = normalizeArchCards(cards)
  assert.match(out, /\n\n<div class="card">B<\/div>/)
  assert.doesNotMatch(out, /\n +<div/)
})
