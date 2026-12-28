// Make the <svg> extracted from an archify deliver HTML self-contained.
//
// archify 3.x keeps the theme variables and the base SVG semantic classes in a
// page-level <style> block. `archExtract` only returns the <svg> subtree, so
// mounting that subtree in the workbench (no page-level CSS) leaves every
// var(--…) unresolved and paints the diagram with the browser's black default.
//
// `inlineArchSvgStyles` copies the SVG-relevant rules from that page-level CSS
// into the SVG itself. Selectors are scoped to a marker on the SVG root so the
// host page never receives body/toolbar/:root styles; theme variables are
// rewritten from :root/[data-theme] to svg/svg[data-theme="light"] and the
// embedded artifact uses the light theme with its own background.

const SVG_SCOPE_ATTR = 'data-archify-embed'

function findMatchingBrace(css, open) {
  let depth = 0
  for (let i = open; i < css.length; i++) {
    const ch = css[i]
    if (ch === '\\') { i++; continue }
    if (ch === '"' || ch === "'") {
      const quote = ch
      for (i++; i < css.length; i++) {
        if (css[i] === '\\') { i++; continue }
        if (css[i] === quote) break
      }
      continue
    }
    if (css.startsWith('/*', i)) {
      const end = css.indexOf('*/', i + 2)
      i = end < 0 ? css.length : end + 1
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return i + 1
    }
  }
  return -1
}

/** Parse top-level CSS rules. At-rules other than archify-* keyframes are skipped. */
export function parseTopLevelCss(css) {
  const rules = []
  let i = 0
  while (i < css.length) {
    while (i < css.length && /\s/.test(css[i])) i++
    if (i >= css.length) break
    if (css.startsWith('/*', i)) {
      const end = css.indexOf('*/', i + 2)
      i = end < 0 ? css.length : end + 2
      continue
    }
    const start = i
    if (css[i] === '@') {
      let j = i
      while (j < css.length && css[j] !== '{' && css[j] !== ';') j++
      if (j >= css.length) break
      if (css[j] === ';') { i = j + 1; continue }
      const end = findMatchingBrace(css, j)
      if (end < 0) break
      const prelude = css.slice(start, j).trim()
      const kf = /^@(?:-webkit-)?keyframes\s+([\w-]+)/.exec(prelude)
      if (kf && /^archify-/.test(kf[1])) rules.push({ raw: css.slice(start, end) })
      i = end
      continue
    }
    let j = i
    while (j < css.length && css[j] !== '{') j++
    if (j >= css.length) break
    const end = findMatchingBrace(css, j)
    if (end < 0) break
    rules.push({
      selector: css.slice(start, j).trim(),
      body: css.slice(j + 1, end - 1).trim(),
    })
    i = end
  }
  return rules
}

function splitSelectors(selector) {
  const parts = []
  let depth = 0
  let quote = null
  let start = 0
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]
    if (ch === '\\') { i++; continue }
    if (quote) { if (ch === quote) quote = null; continue }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (ch === '(' || ch === '[') depth++
    else if (ch === ')' || ch === ']') depth--
    else if (ch === ',' && depth === 0) {
      parts.push(selector.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(selector.slice(start).trim())
  return parts.filter(Boolean)
}

const isThemeOnlyPart = (part) => part === ':root' || /^\[data-theme(?:="[^"]*")?\]$/.test(part)
const isSvgRelevant = (part) => /^(?:svg\b|\.c-|\.t-|\.a-|\.m-|\[data-preset|\[data-node-ui|\[data-edge)/.test(part)

/**
 * Rewrite one page-level CSS rule for an SVG embedded in the workbench.
 * Returns null for page chrome rules; theme-variable rules are handled by the caller.
 */
function scopeRule(rule) {
  const parts = splitSelectors(rule.selector)
  if (!parts.length) return null
  const out = []
  for (const part of parts) {
    if (!isSvgRelevant(part)) continue
    if (part.startsWith('svg')) out.push(part.replace(/^svg\b/, `svg[${SVG_SCOPE_ATTR}]`))
    else if (part.startsWith('[')) out.push(`svg[${SVG_SCOPE_ATTR}]${part}`)
    else out.push(`svg[${SVG_SCOPE_ATTR}] ${part}`)
  }
  return out.length ? `${out.join(', ')} { ${rule.body} }` : null
}

function scopeThemeRule(rule) {
  const parts = splitSelectors(rule.selector)
  if (!parts.length || !parts.every(isThemeOnlyPart)) return null
  // The delivered page defaults to dark. We keep the same cascade order and
  // scope it to the SVG root; the embedded artifact sets data-theme="light".
  const out = []
  for (const part of parts) {
    if (part === ':root' || part === '[data-theme="dark"]' || part === '[data-theme=dark]') out.push('svg')
    else if (part === '[data-theme="light"]' || part === '[data-theme=light]') out.push('svg[data-theme="light"]')
  }
  return out.length ? `${[...new Set(out)].join(', ')} { ${rule.body} }` : null
}

const FONT_CSS = "svg { font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, 'DejaVu Sans Mono', 'Liberation Mono', 'Noto Sans Mono CJK SC', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', monospace; }\n"

/** Collect the SVG-relevant CSS from archify's delivered page styles. */
export function archSvgCss(html) {
  const styles = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1])
  const main = styles.find((s) => s.includes(':root') && s.includes('--mask:'))
  if (!main) return null
  const chunks = []
  for (const rule of parseTopLevelCss(main)) {
    if (rule.raw) { chunks.push(rule.raw); continue }
    const body = rule.body.trim()
    if (body.startsWith('--')) {
      const scoped = scopeThemeRule(rule)
      if (scoped) chunks.push(scoped)
      continue
    }
    const scoped = scopeRule(rule)
    if (scoped) chunks.push(scoped)
  }
  return chunks.join('\n')
}

/**
 * Inline the relevant CSS + theme variables into the extracted SVG and add a
 * paint-under background rectangle. Returns the original SVG if the delivered
 * HTML has no recognised page-level stylesheet.
 */
export function inlineArchSvgStyles(html, svg) {
  const css = archSvgCss(html)
  if (!css) return svg
  const style = `<style>${FONT_CSS}${css}\nsvg[${SVG_SCOPE_ATTR}] { color-scheme: light; }\nsvg[${SVG_SCOPE_ATTR}] .c-bg-rect { fill: var(--bg); }\n</style><rect class="c-bg-rect" width="100%" height="100%"/>`
  const open = /^<svg\b[^>]*>/.exec(svg)
  if (!open) return svg
  let root = open[0]
  if (!/\sxmlns=/.test(root)) root = root.replace(/^<svg\b/, '<svg xmlns="http://www.w3.org/2000/svg"')
  if (!new RegExp(`\\s${SVG_SCOPE_ATTR}=`).test(root)) root = root.replace(/^<svg\b/, `<svg ${SVG_SCOPE_ATTR}=""`)
  if (!/\sdata-theme=/.test(root)) root = root.replace(/^<svg\b/, '<svg data-theme="light"')
  return root + style + svg.slice(open[0].length)
}

/**
 * archify indents the cards markup by 6 spaces. `mountStrictHtml` passes it
 * through marked before DOMPurify; after the first card ends with a blank line,
 * the indented following cards are parsed as an indented code block and their
 * HTML is shown verbatim. Strip line-leading indentation so every card starts
 * at column 0 and is parsed as HTML.
 */
export function normalizeArchCards(html) {
  return String(html ?? '').replace(/^[ \t]+/gm, '')
}
