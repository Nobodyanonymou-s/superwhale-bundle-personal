// repos-collect.mjs —— #226（tooling-req #226）：个人版仓库采集器（随包）。
// 个人形态专用：chat.mjs 在 PERSONAL=1 时启动（首采+定时+PUT /repos/config 触发）；团队形态零动作（团队侧由宿主
// deploy/repos/collect.py 采集，本模块不运行——chat.mjs 的 reposKick 缺省无操作）。
// 数据链：配置=载体对象 general/repos-config（#229 schema v1：GET/PUT /repos/config 单一来源）；采集输出=对象
// general/repos-digest（与团队 collect.py 同形状 + 每条带 id 供 #229 架构图按仓联动/面板匹配）。
// 形状纪律：
//   · digest 字段与工作台 /repos 卡兼容：name/slug/color/today/week/daily(day,n)/recent + issues。
//   · id=配置 id，name=id（个人配置无展示名）。
//   · token 纪律：tokenRef 只收 env:NAME 引用，明文不入对象；取值不打印、不入日志；缺 env = Issue 面
//     fail-loud 跳过（commit 面不拦）。无 tokenRef 时匿名访问公开仓 API。
//   · git 调用一律列表参数（不走 shell；%ad|%s 的 | 是字面量——承 collect.py 实证坑）。
//   · 网络面：github 仓 mirror 化（dir/repo-mirrors/<id>.git）+ GitHub **Issues API**（state=open，按 updated
//     倒序，过滤掉 GitHub Issues API 里混入的 pull_request 项）。PR API 请求已关闭。local 仓也可带 slug，
//     只用于按 GitHub Issues 监听该仓（commit 仍读本地 git）。
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import path from 'node:path'

const DAYS = 14
const ISSUE_PER_PAGE = 50
const ISSUE_MAX_PAGES = 2
const ISSUE_KEEP = 50       // digest issues 截断
const GIT_TIMEOUT_MS = 30_000
const TOKEN_REF_RE = /^env:([A-Za-z_][A-Za-z0-9_]*)$/

/** git 列表参数执行（异步、超时有界、坏输出不炸进程——错误归到返回值）。 */
const sh = (args, cwd) => new Promise((resolve) => {
  execFile(args[0], args.slice(1), { timeout: GIT_TIMEOUT_MS, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, cwd },
    (err, stdout, stderr) => resolve({ err, stdout: stdout ?? '', stderr: stderr ?? '' }))
})

const sha256Hex = (s) => createHash('sha256').update(s).digest('hex')
// git log --date=short uses the local timezone; keep digest day keys in the same
// calendar so commits made just after local midnight are not dropped into a
// future UTC day.
const dayStr = (offset) => {
  const d = new Date(Date.now() - offset * 86400_000)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 读配置（general/repos-config；无对象 = 未配置=零仓，不算错）。 */
const readConfig = (db) => {
  const o = db.prepare('SELECT content FROM objects WHERE room_id=? AND key=?').get('general', 'repos-config')
  if (!o) return null
  try {
    const c = JSON.parse(o.content)
    if (c && c.v === 1 && Array.isArray(c.repos)) return c
  } catch { /* 损坏按未配置处理（读面 GET /repos/config 自会 500 显形） */ }
  return null
}

/** 单仓 commit 面（本地 path 直读或 github mirror）：14 天 daily 计数 + 最近 5 条 subject。 */
const collectCommits = async (repo, mirrorDir) => {
  let gitArgs = null, mirrorPath = null
  if (repo.kind === 'local') {
    const r = await sh(['git', '-C', repo.path, 'rev-parse', '--git-dir'])
    if (r.err || !r.stdout.trim()) return { error: `本地仓不可读（${repo.path}）：${r.stderr.trim().slice(0, 120) || r.err.message}` }
    gitArgs = ['git', '-C', repo.path]
  } else {
    mirrorPath = path.join(mirrorDir, `${repo.id}.git`)
    mkdirSync(mirrorDir, { recursive: true })
    const cloneOrFetch = mirrorPath.endsWith('.git') && (await sh(['git', '-C', mirrorPath, 'fetch', '--prune'])).err
      ? ['git', 'clone', '--mirror', `https://github.com/${repo.slug}.git`, mirrorPath]
      : null
    if (cloneOrFetch) {
      const r = await sh(cloneOrFetch)
      if (r.err) return { error: `github 仓 clone 失败（${repo.slug}）：${r.stderr.trim().slice(0, 120)}` }
    }
    gitArgs = ['git', '-C', mirrorPath]
  }
  const since = dayStr(DAYS - 1)
  const log = await sh([...gitArgs, 'log', `--since=${since}`, '--pretty=format:%ad|%an', '--date=short'])
  if (log.err) return { error: `git log 失败：${log.stderr.trim().slice(0, 120)}` }
  const daily = {}
  let bad = 0
  for (const line of log.stdout.split('\n')) {
    if (!line) continue
    if (!line.includes('|')) { bad++; continue }
    const day = line.split('|', 1)[0]
    daily[day] = (daily[day] ?? 0) + 1
  }
  const days = [...Array(DAYS).keys()].map((i) => dayStr(DAYS - 1 - i))
  const counts = days.map((d) => daily[d] ?? 0)
  const mx = Math.max(...counts, 1)
  const recent = (await sh([...gitArgs, 'log', '-5', '--pretty=format:%ad|%s', '--date=short'])).stdout
    .split('\n').map((s) => (s.includes('|') ? s.split('|').slice(1).join('|') : s).trim().slice(0, 80)).filter(Boolean)
  if (bad) console.error(`[repos-collect] ⚠ ${repo.id} git log 异常行 ${bad} 条（缺 | 已跳过，不静默）`)
  return {
    entry: {
      id: repo.id, name: repo.id, color: repo.color || '#3987e5', slug: repo.slug || '',
      today: counts[counts.length - 1], week: counts.slice(-7).reduce((a, b) => a + b, 0),
      daily: days.map((d, i) => ({ day: d, n: counts[i], pct: Math.max(Math.trunc((counts[i] * 100) / mx), counts[i] ? 4 : 2) })),
      recent,
    },
  }
}

/** GitHub Issues 采集（state=open；tokenRef env 解析——取值不打印）。GitHub Issues API 也会返回 PR，按 pull_request 过滤。 */
const ghIssues = async (slug, token) => {
  const out = []
  for (let page = 1; page <= ISSUE_MAX_PAGES; page++) {
    const url = `https://api.github.com/repos/${slug}/issues?state=open&sort=updated&direction=desc&per_page=${ISSUE_PER_PAGE}&page=${page}`
    const headers = { accept: 'application/vnd.github+json', ...(token ? { authorization: `Bearer ${token}` } : {}) }
    const resp = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) }).catch((e) => ({ err: e }))
    if (resp.err || !resp.ok) {
      if (resp.err) console.error(`[repos-collect] ⚠ Issue ${slug}: ${String(resp.err.message || resp.err).slice(0, 120)}`)
      else console.error(`[repos-collect] ⚠ Issue ${slug}: HTTP ${resp.status}`)
      return { error: `Issue ${slug}: HTTP ${resp.status || 'net'}` }
    }
    const batch = await resp.json().catch(() => null)
    if (!Array.isArray(batch)) return { error: `Issue ${slug}: 响应体非数组` }
    for (const item of batch) {
      if (item && typeof item === 'object' && !item.pull_request) out.push(item)
    }
    if (batch.length < ISSUE_PER_PAGE) break
  }
  return { raw: out }
}

/** Issue 行归一（summary for UI）：只留可展示字段，空值不入列。 */
const parseIssues = (raws, repoSlug) => {
  const rows = []
  let dropped = 0
  for (const item of raws ?? []) {
    if (item?.pull_request) continue
    const number = typeof item?.number === 'number' ? item.number : null
    const author = item?.user?.login ?? null
    const title = String(item?.title ?? '').slice(0, 120)
    if (number === null || !author || !title) { dropped++; continue }
    const labels = Array.isArray(item.labels) ? item.labels.map((l) => String(typeof l === 'string' ? l : l?.name ?? '')).filter(Boolean).slice(0, 6) : []
    rows.push({
      slug: repoSlug || String(item?.repository_url ?? '').split('/repos/')[1] || '',
      issue: number, title, author, state: String(item?.state ?? 'open'),
      created_at: String(item?.created_at ?? ''), updated_at: String(item?.updated_at ?? ''),
      comments: Number.isFinite(item?.comments) ? item.comments : 0, labels,
    })
  }
  return { rows, dropped }
}

/** 创建采集器实例（chat.mjs 在 PERSONAL 启动；db=node:sqlite 句柄、dir=状态目录=dirname(CHAT_DB)）。 */
export function createReposCollector({ db, dir }) {
  const mirrorDir = path.join(dir, 'repo-mirrors')
  let running = false, kickTimer = null, intervalTimer = null, startupTimer = null

  const collect = async () => {
    if (running) return { skipped: 'already-running' }
    running = true
    try {
      const config = readConfig(db)
      const repos = config ? config.repos.filter((r) => r && r.enabled !== false) : []
      const errors = []
      const entries = []
      for (const repo of repos) {
        try {
          const c = await collectCommits(repo, mirrorDir)
          if (c.error) { errors.push(`${repo.id}: ${c.error}`); continue }
          entries.push(c.entry)
        } catch (e) { errors.push(`${repo.id}: ${String(e?.message || e).slice(0, 120)}`) }
      }
      // Issue 面（带 slug 的仓；github 或 local 都行；tokenRef env 解析——缺 env=fail-loud 跳过，commit 面已进 entries）
      const issueRows = []
      let rawN = 0
      for (const repo of repos) {
        if (!repo.slug) continue
        const m = TOKEN_REF_RE.exec(String(repo.tokenRef ?? ''))
        const token = m && m[1] in process.env ? process.env[m[1]] : ''
        if (m && !token) { errors.push(`${repo.id}: Issue 面 fail-loud——env ${m[1]} 缺失（commit 面正常）`); continue }
        const issues = await ghIssues(repo.slug, token)
        if (issues.error) { errors.push(`${repo.id}: ${issues.error}`); continue }
        rawN += issues.raw.length
        issueRows.push(...parseIssues(issues.raw, repo.slug).rows)
      }
      const byKey = new Map(issueRows.map((x) => [`${x.slug}|${x.issue}`, x]))
      const issues = [...byKey.values()].sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1)).slice(0, ISSUE_KEEP)
      const digest = {
        updated_at: new Date().toISOString(), days: DAYS,
        repos: entries, issues, ...(errors.length ? { errors } : {}),
      }
      const content = JSON.stringify(digest)
      const at = new Date().toISOString()
      const sha256 = sha256Hex(content)
      db.prepare(`INSERT INTO objects(room_id, key, content, updated_at, updated_by, repo_path, sha256, supersedes, claimed_by) VALUES(?,?,?,?,?,?,?,?,?)
                  ON CONFLICT(room_id, key) DO UPDATE SET content=excluded.content, updated_at=excluded.updated_at, updated_by=excluded.updated_by,
                  repo_path=excluded.repo_path, sha256=excluded.sha256, supersedes=excluded.supersedes, claimed_by=excluded.claimed_by`)
        .run('general', 'repos-digest', content, at, 'repos-collector', null, sha256, null, null)
      console.error(`[repos-collect] digest → general/repos-digest（${entries.length} 仓 · Issue ${issues.length} 条 · raw ${rawN}${errors.length ? ` · 采错 ${errors.length}` : ''}）`)
      return { ok: true, repos: entries.length, errors }
    } finally { running = false }
  }

  return {
    collect,
    /** 启动：首采（8s 后，让房/库先稳）+ 定时（缺省 3600s，env SUPERWHALE_REPOS_COLLECT_S 可调，下界 60）。 */
    async start() {
      const intervalS = Math.max(60, Number(process.env.SUPERWHALE_REPOS_COLLECT_S) || 3600)
      startupTimer = setTimeout(() => { startupTimer = null; collect().catch((e) => console.error(`[repos-collect] ⚠ 首采失败：${e?.message || e}`)) }, 8_000)
      startupTimer.unref?.()
      intervalTimer = setInterval(() => { collect().catch((e) => console.error(`[repos-collect] ⚠ 定采失败：${e?.message || e}`)) }, intervalS * 1000)
      intervalTimer.unref?.()
      console.error(`[repos-collect] 已启动（首采 8s 后；定时每 ${intervalS}s；配置=GET /repos/config 同源）`)
    },
    /** PUT /repos/config 成功后触发（2s 防抖——保存连点不狂采）。 */
    kick() {
      if (kickTimer) clearTimeout(kickTimer)
      kickTimer = setTimeout(() => { kickTimer = null; collect().catch((e) => console.error(`[repos-collect] ⚠ 触发采失败：${e?.message || e}`)) }, 2_000)
      kickTimer.unref?.()
    },
    stop() {
      if (startupTimer) clearTimeout(startupTimer)
      if (intervalTimer) clearInterval(intervalTimer)
      if (kickTimer) clearTimeout(kickTimer)
      startupTimer = null; intervalTimer = null; kickTimer = null
    },
  }
}
