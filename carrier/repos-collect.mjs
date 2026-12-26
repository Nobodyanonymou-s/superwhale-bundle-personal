// repos-collect.mjs —— #226（tooling-req #226）：个人版仓库采集器（随包）。
// 个人形态专用：chat.mjs 在 PERSONAL=1 时启动（首采+定时+PUT /repos/config 触发）；团队形态零动作（团队侧由宿主
// deploy/repos/collect.py 采集，本模块不运行——chat.mjs 的 reposKick 缺省无操作）。
// 数据链：配置=载体对象 general/repos-config（#229 schema v1：GET/PUT /repos/config 单一来源）；采集输出=对象
// general/repos-digest（与团队 collect.py 同形状 + 每条带 id 供 #229 架构图按仓联动/面板匹配）。
// 形状纪律（承团队 collect.py，改动处逐条注明）：
//   · digest 字段与工作台 /repos 卡兼容（repos.tsx RepoEntry/PrEntry）：name/slug/color/today/week/daily(day,n)/
//     recent + prs(slug,pr,author,merged_at,title) 四列契约——空值不入列。
//   · 新增 id 字段（=#229 裁定「repos-digest 每条带 id」）；name=id（个人配置无展示名，id 即名）。
//   · token 纪律（dsh 10460 裁）：tokenRef 只收 env:NAME 引用，明文不入对象（PUT 校验已拒）；本模块从自身
//     process.env 解析——**取值不打印、不入日志**；缺 env = 该仓 PR 面 fail-loud 跳过（commit 面不拦）。
//   · git 调用一律列表参数（不走 shell；%ad|%s 的 | 是字面量——承 collect.py 实证坑）。
//   · 网络面：github 仓 mirror 化（dir/repo-mirrors/<id>.git，clone --mirror / fetch --prune）+ GitHub pulls API
//     （state=closed&sort=updated&direction=desc，50/页、≤3 页、页尾 updated_at<=高水位即停——同 collect.py 限频）。
//     私有仓：v0.2.1 只支持公开仓 mirror（匿名 clone）；tokenRef 只给 API 面——私有 clone 走不了，写明限制（QUICKSTART）。
import { execFile } from 'node:child_process'
import { generateRepoCandidate } from './repos-arch-gen.mjs'   // #230-A：启发式架构 candidate（离线/零 LLM/确定性）
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const DAYS = 14
const PR_PER_PAGE = 50
const PR_MAX_PAGES = 3
const PR_KEEP = 50          // digest prs 截断（承 collect.py dsh 2657 口径：数据明细不撑爆对象）
const PR_CACHE_KEEP = 200   // 本地缓存上限（>digest 截断，diff 判停仍有底）
const GIT_TIMEOUT_MS = 30_000
const TOKEN_REF_RE = /^env:([A-Za-z_][A-Za-z0-9_]*)$/

/** #230-A：本地仓架构 candidate 生成（采完 digest 后调用）。
 * 幂等语义：state 文件记「本生成器上次写的 sha」——生成内容 sha 相同=跳过；既有对象 sha==state=仍是生成稿（可刷新）；
 * 既有对象 sha!=state=人工/agent 稿（不覆盖——换图=PUT 既有语义，人工稿优先）；无既有对象=首生成。生成失败只记不拦采集。 */
async function genArchAll(db, dir, repos, at) {
  const statePath = path.join(dir, 'repos-arch-gen-state.json')
  let state = {}
  try { const s = JSON.parse(readFileSync(statePath, 'utf8')); if (s && typeof s === 'object') state = s } catch { /* 首跑空态 */ }
  let dirty = false
  for (const repo of repos) {
    if (repo.kind !== 'local' || !repo.path) continue
    const key = 'arch-candidate-' + repo.id
    try {
      const { candidate, degrade } = generateRepoCandidate(repo.path, { repoId: repo.id })
      const content = JSON.stringify(candidate, null, 2) + '\n'
      const sha256 = sha256Hex(content)
      const prev = db.prepare('SELECT sha256 FROM objects WHERE room_id=? AND key=?').get('general', key)
      if (prev && prev.sha256 === sha256) continue                                    // same-sha：内容没变，不重写
      if (prev && state[repo.id] && prev.sha256 !== state[repo.id]) continue          // 既有=人工稿，生成器让位
      if (prev && !state[repo.id]) continue                                           // 既有对象来历不明（早于生成器）：不动
      db.prepare(`INSERT INTO objects(room_id, key, content, updated_at, updated_by, repo_path, sha256, supersedes, claimed_by) VALUES(?,?,?,?,?,?,?,?,?)
                  ON CONFLICT(room_id, key) DO UPDATE SET content=excluded.content, updated_at=excluded.updated_at, updated_by=excluded.updated_by,
                  repo_path=excluded.repo_path, sha256=excluded.sha256, supersedes=excluded.supersedes, claimed_by=excluded.claimed_by`)
        .run('general', key, content, at, 'repos-arch-gen', null, sha256, null, null)
      state[repo.id] = sha256
      dirty = true
      console.error(`[repos-arch-gen] ${key} ← ${repo.path}（sha ${sha256.slice(0, 12)}${degrade.length ? ' · 降级 ' + degrade.length + ' 项' : ''}）`)
    } catch (e) { console.error(`[repos-arch-gen] ⚠ ${repo.id}: ${String(e?.message || e).slice(0, 120)}`) }
  }
  for (const k of Object.keys(state)) if (!repos.some((r) => r.kind === 'local' && 'arch-candidate-' + r.id === k)) { delete state[k]; dirty = true }
  if (dirty) { try { writeFileSync(statePath, JSON.stringify(state), 'utf8') } catch (e) { console.error(`[repos-arch-gen] ⚠ state 写失败：${e?.message || e}`) } }
}

/** git 列表参数执行（异步、超时有界、坏输出不炸进程——错误归到返回值）。 */
const sh = (args, cwd) => new Promise((resolve) => {
  execFile(args[0], args.slice(1), { timeout: GIT_TIMEOUT_MS, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, cwd },
    (err, stdout, stderr) => resolve({ err, stdout: stdout ?? '', stderr: stderr ?? '' }))
})

const sha256Hex = (s) => createHash('sha256').update(s).digest('hex')
const dayStr = (offset) => new Date(Date.now() - offset * 86400_000).toISOString().slice(0, 10)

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

/** GitHub pulls 采集（#226 PR 面；tokenRef env 解析——取值不打印）。 */
const ghPulls = async (slug, token, updatedMax) => {
  const out = []
  for (let page = 1; page <= PR_MAX_PAGES; page++) {
    const url = `https://api.github.com/repos/${slug}/pulls?state=closed&sort=updated&direction=desc&per_page=${PR_PER_PAGE}&page=${page}`
    const headers = { accept: 'application/vnd.github+json', ...(token ? { authorization: `Bearer ${token}` } : {}) }
    const resp = await fetch(url, { headers, signal: AbortSignal.timeout(30_000) }).catch((e) => ({ err: e }))
    if (resp.err || !resp.ok) {
      if (resp.err) console.error(`[repos-collect] ⚠ PR ${slug}: ${String(resp.err.message || resp.err).slice(0, 120)}`)
      else console.error(`[repos-collect] ⚠ PR ${slug}: HTTP ${resp.status}`)
      return { error: `PR ${slug}: HTTP ${resp.status || 'net'}` }
    }
    const batch = await resp.json().catch(() => null)
    if (!Array.isArray(batch)) return { error: `PR ${slug}: 响应体非数组` }
    out.push(...batch)
    if (batch.length < PR_PER_PAGE || (batch[batch.length - 1]?.updated_at || '') <= updatedMax) break
  }
  return { raw: out }
}

/** 四列契约（同 collect.py：缺任一即丢行计数；未 merged 不入列）。 */
const parsePulls = (raws) => {
  const rows = []
  let unmerged = 0, dropped = 0
  for (const p of raws ?? []) {
    const merged = String(p?.merged_at ?? '').trim()
    if (!merged) { unmerged++; continue }
    const slug = p?.base?.repo?.full_name ?? null
    const author = p?.user?.login ?? null
    const pr = typeof p?.number === 'number' ? p.number : null
    if (!slug || !author || pr === null) { dropped++; continue }
    rows.push({ slug, pr, author, merged_at: merged, title: String(p?.title ?? '').slice(0, 100) })
  }
  return { rows, unmerged, dropped }
}

/** 创建采集器实例（chat.mjs 在 PERSONAL 启动；db=node:sqlite 句柄、dir=状态目录=dirname(CHAT_DB)）。 */
export function createReposCollector({ db, dir }) {
  const mirrorDir = path.join(dir, 'repo-mirrors')
  const prCachePath = path.join(dir, 'repos-pr-cache.json')
  let running = false, kickTimer = null, intervalTimer = null

  const loadCache = () => {
    try {
      const c = JSON.parse(readFileSync(prCachePath, 'utf8'))
      if (c && Array.isArray(c.prs)) { c.updated_max = c.updated_max ?? ''; return c }
    } catch { /* 首跑空缓存=全量建底（不播报——本形态无播报面） */ }
    return { prs: [], updated_max: '' }
  }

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
      // PR 面（github+slug 仓；tokenRef env 解析——缺 env=该仓 PR 面 fail-loud 跳过，commit 面已进 entries）
      const cache = loadCache()
      let updatedMax = cache.updated_max ?? ''
      let rawN = 0
      for (const repo of repos) {
        if (repo.kind !== 'github' || !repo.slug) continue
        const m = TOKEN_REF_RE.exec(String(repo.tokenRef ?? ''))
        const token = m && m[1] in process.env ? process.env[m[1]] : ''
        if (m && !token) { errors.push(`${repo.id}: PR 面 fail-loud——env ${m[1]} 缺失（commit 面正常）`); continue }
        const pulls = await ghPulls(repo.slug, token, cache.updated_max ?? '')
        if (pulls.error) { errors.push(`${repo.id}: ${pulls.error}`); continue }
        rawN += pulls.raw.length
        for (const p of pulls.raw) {
          const ua = p?.updated_at ?? ''
          if (ua > updatedMax) updatedMax = ua
        }
        const parsed = parsePulls(pulls.raw)
        const have = new Map(cache.prs.map((x) => [`${x.slug}|${x.pr}`, x]))
        for (const x of parsed.rows) have.set(`${x.slug}|${x.pr}`, x)
        cache.prs = [...have.values()].sort((a, b) => (a.merged_at < b.merged_at ? 1 : -1)).slice(0, PR_CACHE_KEEP)
      }
      cache.updated_max = updatedMax
      const digest = {
        updated_at: new Date().toISOString(), days: DAYS,
        repos: entries, prs: cache.prs.slice(0, PR_KEEP), ...(errors.length ? { errors } : {}),
      }
      const content = JSON.stringify(digest)
      const at = new Date().toISOString()
      const sha256 = sha256Hex(content)
      db.prepare(`INSERT INTO objects(room_id, key, content, updated_at, updated_by, repo_path, sha256, supersedes, claimed_by) VALUES(?,?,?,?,?,?,?,?,?)
                  ON CONFLICT(room_id, key) DO UPDATE SET content=excluded.content, updated_at=excluded.updated_at, updated_by=excluded.updated_by,
                  repo_path=excluded.repo_path, sha256=excluded.sha256, supersedes=excluded.supersedes, claimed_by=excluded.claimed_by`)
        .run('general', 'repos-digest', content, at, 'repos-collector', null, sha256, null, null)
      try { writeFileSync(prCachePath, JSON.stringify(cache), 'utf8') } catch (e) { console.error(`[repos-collect] ⚠ PR 缓存写失败：${e?.message || e}`) }
      await genArchAll(db, dir, repos, at)   // #230-A：本地仓架构 candidate（同 sha 不重写、人工稿不覆盖、失败不拦采集）
      console.error(`[repos-collect] digest → general/repos-digest（${entries.length} 仓 · PR ${Math.min(cache.prs.length, PR_KEEP)} 条 · raw ${rawN}${errors.length ? ` · 采错 ${errors.length}` : ''}）`)
      return { ok: true, repos: entries.length, errors }
    } finally { running = false }
  }

  return {
    collect,
    /** 启动：首采（8s 后，让房/库先稳）+ 定时（缺省 3600s，env SUPERWHALE_REPOS_COLLECT_S 可调，下界 60）。 */
    async start() {
      const intervalS = Math.max(60, Number(process.env.SUPERWHALE_REPOS_COLLECT_S) || 3600)
      setTimeout(() => { collect().catch((e) => console.error(`[repos-collect] ⚠ 首采失败：${e?.message || e}`)) }, 8_000).unref?.()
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
    stop() { if (intervalTimer) clearInterval(intervalTimer); if (kickTimer) clearTimeout(kickTimer) },
  }
}