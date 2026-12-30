#!/usr/bin/env node
// 群聊载体（T1.1）——「上下文空间」底座：房间 / 成员 / 消息 + @ 解析 + 房间串行化。
// 抄什么（重对齐 §2.2）：Agent Teams 的 roster/持久邮箱模型（成员名册 + per-room 单调 seq）；
// v0.1 Matrix 适配的「房间串行化 + @解析」经验。dsh 侧互通（新消息→会话、应答回传）= T1.2 桥。
// 存储：node:sqlite（Node 24 内置，零外部依赖），WAL；db 默认 /dsh-home/carriers/chat.db（随卷持久）。
// 绑 0.0.0.0（容器内）+ 宿主侧发布口径控制可达面：compose 只发 127.0.0.1:27101（v0.1 口径：
// 单机可达、LAN 不可达——同个人容器 ReMe 2333 模式）。⚠️ 绑容器内 127.0.0.1 则 docker 端口
// 发布（DNAT 走 eth0）不可达——T2.1 实证坑。LAN 开放与鉴权随 ADR-004 重指向。
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { spawn } from 'node:child_process'
import { createReposCollector } from './repos-collect.mjs'   // #226（tooling-req #226）：个人形态仓库采集器（团队形态不调度不采集，见 start() 的 PERSONAL 门控）
import { inlineArchSvgStyles, normalizeArchCards } from './arch-svg-style.mjs'   // archify deliver 的页面级主题变量/SVG 基类随 <svg> 自包含（否则个人架构卡默认为黑）

// ── B1（#52 去多人裁剪层，2026-12-05）：个人形态单一来源（服务端 env，import 期求值）──
//   PERSONAL=1 ⇒ 个人形态：内部强制 CHAT_AUTH=0（覆盖 env，见 :128）、强制 loopback 绑定、多人房间管理面路由级 404。
//   未设 = 团队形态（行为不变）。库形态契约（B2 插件）：配置全部来自 process.env——插件在 import() 前设好
//   PERSONAL / CHAT_DB / CARRIER_CHAT_PORT；start() 只可选覆盖 port/host。
//   ⚠️ 事实写明：import 时仍会开库/建表/seed（几十处路由闭包引用模块级 db——收进 start 要么大改要么等于没收副作用，
//   B1 选保留）；收进 start() 的只有 listen（§0）。fail-closed 守卫改 throw（库路径=import 即抛；CLI=exit 1，见文件尾）。
const PERSONAL = process.env.PERSONAL === '1'   // 单一来源；未设=团队形态
// personal 的 me = 本机无认证用户（不是通过认证的身份）；与 questions 试点可答名单缺省（SUPERWHALE_HUMANS ?? 'master'）同源。
//   /features.user 与 /auth/status.me 的个人形态回退共用这一个常量（单一真源，不写字面量）。
const PERSONAL_USER = 'master'
if (PERSONAL && process.env.CHAT_AUTH === '1') console.warn('personal: CHAT_AUTH forced off')

const PORT = Number(process.env.CARRIER_CHAT_PORT || 7101)
// 载体数据独立于 DSH_HOME（T6.1 实证：seed 变更需清 DSH_HOME 重首启，不能连坐聊天史）。
//   B1 D2：个人形态缺省库落用户目录（import 期就 mkdir/open——/data 在桌面机 EACCES/EROFS；env.CHAT_DB 可覆盖）。
const DB_PATH = process.env.CHAT_DB || (PERSONAL ? path.join(os.homedir(), '.superwhale', 'chat.db') : '/data/chat.db')
// 绑定地址（B1 §1）：团队形态维持 0.0.0.0（容器内绑全网卡，可达面由宿主 compose 发布口径控制）；个人形态强制
//   loopback——env **显式给了**非 loopback ⇒ 拒起（代码强制，不靠 compose 自律；库路径 import 即 throw，CLI 由文件尾
//   catch 转 exit 1）。env 未设 = 无意见 ⇒ 个人形态直接绑 127.0.0.1（PERSONAL=1 单独给也能起，不要求必须配 CARRIER_CHAT_HOST）。
const ENV_HOST_RAW = process.env.CARRIER_CHAT_HOST
const ENV_HOST = String(ENV_HOST_RAW ?? '').trim()
const HOST = PERSONAL ? '127.0.0.1' : (ENV_HOST || '0.0.0.0')
if (PERSONAL && ENV_HOST && !['127.0.0.1', 'localhost', '::1'].includes(ENV_HOST))
  throw new Error(`personal: 绑定地址必须是 loopback（127.0.0.1/localhost/::1），env CARRIER_CHAT_HOST=${ENV_HOST} 拒起`)
const STARTED = new Date().toISOString()
// R5（tooling-req #5）不可原地改——语义分档（默认 B 软切，方案正本 general/req-r5-r7-plan-cc-dev-20260923）：
//   B 软切（默认，IMMUTABLE_OBJECTS 未开）：保持覆盖；PUT 带 supersedes 时校验旧键存在并回链——
//     repos-digest 每日覆盖等机器写方不破。
//   A 硬切（IMMUTABLE_OBJECTS=1）：PUT 既有 key 一律 409+hint；键前缀豁免清单 IMMUTABLE_EXEMPT_PREFIXES
//     （逗号分隔，缺省 repos-digest,router-——采集器每日写 / dsh-superagent 回帖账本）。观察一周后由用户定是否切 A。
//   router- = dsh-superagent 回帖账本键前缀（机器写方）：每票多次原地覆盖（幂等靠逐次更新；丢了可由房史对账重建）。
//     播报静默理由同 repos-digest（按次播只会训练人忽略播报；可感知性=object_list 的 updated_at），且硬切档下必须可原地覆盖。
const IMMUTABLE_OBJECTS = process.env.IMMUTABLE_OBJECTS === '1'
const IMMUTABLE_EXEMPT_PREFIXES = (process.env.IMMUTABLE_EXEMPT_PREFIXES ?? 'repos-digest,repos-config,router-')   // #229：repos-config=设置页/采集器共用的配置对象，原地覆盖（latest-wins）
  .split(',').map((s) => s.trim()).filter(Boolean)
// 反向闸门 fail-closed（dsh r28-machine-writer-exemption-review 条③）：豁免名单只许派生数据键（丢了可重算），
// 与正本命名空间（evidence-/…-criteria/…-checklist/…-ruling/…-log）零交集——交集即拒起，防止「让某键静默」被静默配置。
//   B1 §0：exit(1) 改 throw——本段在 import 期求值，库路径（被 B2 插件 import）不许杀宿主进程；CLI 路径
//   未捕获异常同样 exit 1（Node 缺省），拒起语义不变。
for (const p of IMMUTABLE_EXEMPT_PREFIXES) {
  if (/(^|[-/])(evidence-|.*-(criteria|checklist|ruling|log))/.test(p)) {
    throw new Error(`[carrier-chat] IMMUTABLE_EXEMPT_PREFIXES 含正本命名空间键，拒起（fail-closed）：${p}`)
  }
}

// ── 存储 ──────────────────────────────────────────────
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true })
const db = new DatabaseSync(DB_PATH)
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS rooms(
    id TEXT PRIMARY KEY, name TEXT NOT NULL, topic TEXT DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS members(
    room_id TEXT NOT NULL, name TEXT NOT NULL, joined_at TEXT NOT NULL,
    PRIMARY KEY (room_id, name)
  );
  CREATE TABLE IF NOT EXISTS messages(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id TEXT NOT NULL, seq INTEGER NOT NULL,
    sender TEXT NOT NULL, text TEXT NOT NULL, mentions TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE (room_id, seq)
  );
  CREATE INDEX IF NOT EXISTS idx_messages_room_seq ON messages(room_id, seq);
  CREATE INDEX IF NOT EXISTS idx_messages_room_time ON messages(room_id, created_at);   -- R2 时间窗回放（启动幂等建，表小瞬时）
  CREATE TABLE IF NOT EXISTS objects(               -- T1.3 空间对象：文档/脑暴/纪要挂房间（可自群聊衍生、回填）
    room_id TEXT NOT NULL, key TEXT NOT NULL,
    content TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL,
    PRIMARY KEY (room_id, key)
  );
  CREATE TABLE IF NOT EXISTS plans(                 -- v0.3 T0.1 计划载体：看板=计划（挂房间）
    room_id TEXT NOT NULL, id TEXT NOT NULL,
    title TEXT NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY (room_id, id)
  );
  CREATE TABLE IF NOT EXISTS plan_items(            -- 卡=条目：状态机 open→doing→review→done/blocked；排期字段供甘特
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id TEXT NOT NULL, plan_id TEXT NOT NULL, item_seq INTEGER NOT NULL,
    title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
    assignee TEXT, tags TEXT NOT NULL DEFAULT '[]', start TEXT, due TEXT, milestone TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL,
    UNIQUE (room_id, plan_id, item_seq)
  );
`)
// ── R5/R7 Schema 演进（tooling-req #5/#7）：幂等 ALTER——nullable/带默认列对存量零回填、启动瞬时 ──
// 存量行新列如实 null（sha256 不做读侧补写回填）；depends_on 带默认 '[]'，存量条目视作无依赖
for (const [tbl, col, ddl] of [
  ['objects', 'repo_path', 'ALTER TABLE objects ADD COLUMN repo_path TEXT'],
  ['objects', 'sha256', 'ALTER TABLE objects ADD COLUMN sha256 TEXT'],
  ['objects', 'supersedes', 'ALTER TABLE objects ADD COLUMN supersedes TEXT'],
  ['plan_items', 'depends_on', "ALTER TABLE plan_items ADD COLUMN depends_on TEXT DEFAULT '[]'"],
  ['plan_items', 'description', 'ALTER TABLE plan_items ADD COLUMN description TEXT'],
  ['plan_items', 'acceptance', "ALTER TABLE plan_items ADD COLUMN acceptance TEXT DEFAULT '[]'"],
  ['plan_items', 'changed_surface', "ALTER TABLE plan_items ADD COLUMN changed_surface TEXT DEFAULT '[]'"],
  ['plan_items', 'type', 'ALTER TABLE plan_items ADD COLUMN type TEXT'],   // #77 一期四列（契约 rev3 §2：存量零回填）
  ['messages', 'auth_by', 'ALTER TABLE messages ADD COLUMN auth_by TEXT'],       // #146：真实账号票身份（仅 CHAT_AUTH=1 且 req.swUser 非空写入，存量零回填）
  ['messages', 'auth_kind', 'ALTER TABLE messages ADD COLUMN auth_kind TEXT'],   // #146：认证来源（account|service|system|free，存量零回填）
]) {
  if (!db.prepare(`PRAGMA table_info(${tbl})`).all().some((c) => c.name === col)) db.exec(ddl)
}
// ── R10 附件表（tooling-req#10；正典 A3：每版本一行——UNIQUE(room_id,key,sha256) + is_active 软标记；
//    重传＝插新行 + 旧行 is_active=0，禁 UPDATE 同行——否则旧版本 filename/mime 丢失；A2 旧内容永不删）──
db.exec(`
  CREATE TABLE IF NOT EXISTS attachments(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id TEXT NOT NULL, key TEXT NOT NULL,
    sha256 TEXT NOT NULL, size INTEGER NOT NULL, mime TEXT NOT NULL,
    filename TEXT NOT NULL, uploader TEXT NOT NULL,
    created_at TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_att_ver ON attachments(room_id, key, sha256);
  CREATE INDEX IF NOT EXISTS idx_att_active ON attachments(room_id, key) WHERE is_active=1;
`)
// ── #99 提问-选项卡片（tooling-req #99，P1 后端；设计稿 general/doc-99-ask-user-design-cc-dev-20261202-r4）──
// agent 调 ask_user（工具面）→ 载体落表 + SSE event:question + board [q] 一行；人作答（票面名 ∈ SUPERWHALE_HUMANS）
// → 条件更新（仅 pending，先到先得）；到点无人 ⇒ 服务端惰性结算（dsh review 必改 A：结算权在载体，不依赖轮询进程存活）。
db.exec(`
  CREATE TABLE IF NOT EXISTS questions(
    id TEXT PRIMARY KEY, room_id TEXT, asker TEXT, questions TEXT,
    deadline INTEGER, status TEXT, settle_reason TEXT, settled_by TEXT,
    answers TEXT, version INTEGER DEFAULT 0, created_at TEXT,
    timeout_policy TEXT NOT NULL DEFAULT 'default'
  );
  CREATE INDEX IF NOT EXISTS idx_questions_room_status_deadline ON questions(room_id, status, deadline);
`)
// #145：timeout_policy 列（default|block；存量库幂等 ALTER——存量行缺省 default，与 REST 老契约逐字一致）
if (!db.prepare('PRAGMA table_info(questions)').all().some((c) => c.name === 'timeout_policy'))
  db.exec(`ALTER TABLE questions ADD COLUMN timeout_policy TEXT NOT NULL DEFAULT 'default'`)
// 系统默认房：general（跨端协作默认落脚 + T2.1 告警进房的目标位）
db.prepare(`INSERT OR IGNORE INTO rooms(id, name, topic, created_at) VALUES('general', 'general', '系统默认房', ?)`)
  .run(STARTED)

const now = () => new Date().toISOString()
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const PERSONA_HINT = /^(dsh|librarian|builder)$/   // 团队 agent 身份（每日摘要用）
// #120（design-120 r2）：正常作答 [a] 行带行首 @<asker> 唤醒提问者。#176（2026-12-16，cc-local 复核件 §三）语义升级：
//   **未设 env = 房间成员全唤醒**（旧缺省只有 persona 白名单 ⇒ asker=cc-dev/cc-local 的题无 @ 无 mention，
//   room-waiter hit() 又在 mention 判定前按 board 前缀 return ⇒ cc 面「迟答唤醒」整条断链）；设了 env（含 ""）= 白名单
//   精确生效（""=零唤醒，热回滚口逐字保留）。[a] 仍不进任何等待者前缀白名单（不误叫醒未提题的等待者）。
const ASK_WAKE_ENV = process.env.SUPERWHALE_ASK_WAKE_ASKERS
const ASK_WAKE_ASKERS = ASK_WAKE_ENV === undefined ? null : new Set(ASK_WAKE_ENV.split(',').map(s => s.trim()).filter(Boolean))
// 判据=「在册身份」（accounts 在册且未吊销）——不是 room members：一次性实例里提问者未必发过言（无 members 行），
// 但票是种子过的（env 成员表→accounts）；在册身份被 @ 才有等待者/桥接得住，陌生名字不挂 @。
const askerWakes = (roomId, asker) =>
  ASK_WAKE_ASKERS ? ASK_WAKE_ASKERS.has(asker ?? '')
    : !!(asker && db.prepare('SELECT 1 FROM accounts WHERE name=? AND revoked=0').get(asker))

// ── 账号系统（2026-09-23）：accounts 表 = 身份唯一真源；env SUPERWHALE_MCP_TOKENS 仅作首启种子 ──
//   B1 §1：个人形态强制免票（覆盖 env——代码强制，不靠 compose 自律；warn 一行见文件头 PERSONAL 段）
const CHAT_AUTH = PERSONAL ? false : process.env.CHAT_AUTH === '1'
// token 哈希（窗批①）：比对一律哈希后查库；明文只在生成时回显一次，永不落盘
const tokHash = t => createHash('sha256').update(String(t)).digest('hex')
const SERVICE_TOKEN = process.env.SUPERWHALE_SERVICE_TOKEN || ''
const ADMIN_TOKEN = process.env.SUPERWHALE_ADMIN_TOKEN || ''
db.exec(`CREATE TABLE IF NOT EXISTS accounts(
  name TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'member',           -- member | ops | admin
  revoked INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
  created_by TEXT NOT NULL DEFAULT ''            -- dsh 2752 §四：ops 能造身份 ⇒ 必可追溯谁造（admin 唯一靠身份可溯）
)`)
try { db.exec(`ALTER TABLE accounts ADD COLUMN created_by TEXT NOT NULL DEFAULT ''`) } catch { /* 存量表已补列（CREATE 不改既有表） */ }
// #73 claimed_by 列（写面自报身份与票主分离——dsh 验收⑥）：存量库 ALTER 兼容，新库建表即含
for (const t of ['plan_items', 'objects']) {
  if (!db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.name === 'claimed_by'))
    db.exec(`ALTER TABLE ${t} ADD COLUMN claimed_by TEXT`)
}
// 一期 A（2026-11-27，卡 account-system#2）dsh 判据 ④：吊销与过期可区分——accounts 加三列（存量行 ALTER 兼容）；
//   列为空 = 永不过期 / 未吊销。一期不设默认有效期，只为让 expired 这条路一期就可测（拿一枚 expires_at 设成过去的测试票验）。
for (const col of ['expires_at', 'revoked_at', 'revoked_by']) {
  if (!db.prepare('PRAGMA table_info(accounts)').all().some((c) => c.name === col))
    db.exec(`ALTER TABLE accounts ADD COLUMN ${col} TEXT`)
}
// 一期 A：以后签发的票 = swk_ + 32 字节 CSPRNG（256 位）；库里照旧只存 sha256（≥128 位随机串 ⇒ 裸 sha256 可接受）。
//   只影响以后签发的票——现役 tok- 票与 env 票一张不动（重签 = 一期 B = 换票，需 master 单独授权）。
const newTok = () => 'swk_' + randomBytes(32).toString('base64url')
// 一期 A 配套：轮换掉的旧票哈希进 retired_tokens——「票一泄身份即烧」对 MCP 的 env 兜底同样成立。
//   没有这张表：被轮换掉的旧票在 accounts 里查不到 ⇒ env 兜底会把它当「env 成员票」放回来（旧票复活）。草案 r3 §4.3 没写这条。
db.exec(`CREATE TABLE IF NOT EXISTS retired_tokens(token TEXT PRIMARY KEY, name TEXT NOT NULL, retired_at TEXT NOT NULL, reason TEXT NOT NULL DEFAULT 'rotated')`)
// 窗 A（2026-11-29，dsh identity-fallback-ruling-2026-11-28 ①「隐式契约显式化」）：已吊销账号的票哈希同步进 retired_tokens（幂等；只认已哈希的 64 位行）。
//   为什么：吊销不是轮换，旧路径不进 retired_tokens ⇒ 下面 seed 的「先查 retired_tokens」对「吊销后又被删行」的账号不成立——
//   而合约是 accounts 行只增不删：谁真删了一行，下一次启动会把那枚（已吊销的）票种回来。每次启动都跑，删行之前的那次启动已把它记下。
db.exec(`INSERT OR IGNORE INTO retired_tokens(token, name, retired_at, reason)
         SELECT token, name, COALESCE(revoked_at, created_at), 'revoked' FROM accounts WHERE revoked=1 AND length(token)=64`)
// 票 → 身份行：accounts 优先；不在 accounts 的看 retired_tokens（形状同 revoked 行）。闸门与 /internal/resolve 共用这一把尺。
const lookupTok = (tok) => {
  const h = tokHash(tok)
  return db.prepare('SELECT name, role, revoked, revoked_at, revoked_by, expires_at FROM accounts WHERE token=?').get(h)
    || db.prepare("SELECT name, NULL AS role, 1 AS revoked, retired_at AS revoked_at, NULL AS revoked_by, NULL AS expires_at FROM retired_tokens WHERE token=?").get(h)
}

// ── #182 router Phase 1 受限写票（scoped 票，服务端强制）──
//   同账号多票/多 scope（#188 方案 A）：票主名仍= accounts.name（router），auth_by/updated_by 仍为 router；
//   本表只存哈希（token UNIQUE），明文签发时回显一次；撤权=本行 revoked=1（行不删，票即 401 revoked；不影响 accounts 里的现有 router 票）。
//   scope 白名单：router-l2（方法+路径+字段三重 allowlist：PUT general/router-* 对象 + PATCH tooling-req 卡 status/tags）；
//   #54 O2/O3 新增 open-api（/open/v1 单房消息读/写 + 审计查询仅 admin 账号）、open-card（/open/v1 卡片 PUT）——只走开放面路由，其余路由 403。
const SCOPED_SCOPES = new Set(['router-l2', 'open-api', 'open-card'])
const ROUTER_L2_OBJECT_KEY = /^router-[a-z0-9][a-z0-9._-]{0,120}$/
const ROUTER_L2_MAX_OBJECT_BYTES = 262144
db.exec(`CREATE TABLE IF NOT EXISTS account_scoped_tokens(
  id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, name TEXT NOT NULL, scope TEXT NOT NULL,
  created_at TEXT NOT NULL, created_by TEXT NOT NULL DEFAULT '',
  revoked INTEGER NOT NULL DEFAULT 0, revoked_at TEXT, revoked_by TEXT
)`)
// 载体侧 scoped 审计表（append-only）：每次 scoped 写成功/拒绝一行；禁写正文/票值（只字段名/target/sha16 摘要/req_id）。
db.exec(`CREATE TABLE IF NOT EXISTS scoped_audit(
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, name TEXT NOT NULL, scope TEXT NOT NULL,
  event TEXT NOT NULL, action TEXT, target TEXT, decision TEXT NOT NULL, reason TEXT,
  method TEXT, path TEXT, fields TEXT, auth_by TEXT, sha16 TEXT, req_id TEXT
)`)
let scopedAuditSeq = 0
const scopedAudit = (req, entry) => {
  try {
    const reqId = `${Date.now()}#${process.pid}#${++scopedAuditSeq}`
    db.prepare(`INSERT INTO scoped_audit(ts,name,scope,event,action,target,decision,reason,method,path,fields,auth_by,sha16,req_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(now(), req.swUser || '', req.swScope || '', entry.event, entry.action ?? null,
      entry.target ?? null, entry.decision, entry.reason ?? null, entry.method ?? req.method ?? null,
      String(entry.path ?? '').slice(0, 200) || null, entry.fields ? JSON.stringify(entry.fields) : null,
      req.swUser || null, entry.sha16 ?? null, reqId)
  } catch (e) { console.error('[carrier-chat] scoped_audit 写入失败：', e?.message || e) }
}
const lookupScopedTok = (tok) => {
  const h = tokHash(tok)
  return db.prepare('SELECT id, name, scope, revoked, revoked_at, revoked_by FROM account_scoped_tokens WHERE token=?').get(h)
}

// ── #54（tooling-req #54）三处开放面：O1 新建 agent / O2 开放接口 / O3 自制卡片 ──
//   共同口径（O0 r5 §0.3）：三面各一进程启动期开关（=== '1'，缺省关）；关态新路由 404 + /features 布尔 false；
//   开态顺序=鉴权→限流→业务→审计；审计 append-only 表 open_audit（字段固定；绝不落 token 原文/Authorization 头/请求 body/卡片原文）；
//   写面业务变更与 decision=allow 审计行同一 DB 事务（失败整滚 + 独立失败审计行；审计写失败 fail-closed 503）。
const OPEN_AGENT_ENV = process.env.SW_OPEN_AGENT === '1'
const OPEN_API = process.env.SW_OPEN_API === '1'
const OPEN_CARD = process.env.SW_OPEN_CARD === '1'
// #234：个人形态不再要求 SW_OPEN_AGENT=1 启动环境变量；Agent 开放面改为本机控制台持久开关（kv.open.agent）。
// 团队形态保持原环境变量口径不变。读时现查，开/关对 /agents 与 /features 即时生效。
const openAgentEnabled = () => {
  if (!PERSONAL) return OPEN_AGENT_ENV
  try { return db.prepare('SELECT value FROM kv WHERE key=?').get('open.agent')?.value === '1' } catch { return false }
}
const setOpenAgentEnabled = (on) => {
  db.prepare('INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=?')
    .run('open.agent', on ? '1' : '0', on ? '1' : '0')
}
const OPEN_AGENT_CREATORS = new Set(String(process.env.SW_OPEN_AGENT_CREATORS || '').split(',').map(s => s.trim()).filter(Boolean))
const OPEN_AGENT_PRESET_RE = /^[a-z0-9][a-z0-9-]*$/   // 官方 PRESET_ID（dsh 0.2.2 dsh-agent-preset；O0 r5）
const OPEN_AGENT_PRESETS = new Set(String(process.env.SW_OPEN_AGENT_PRESETS || 'standard,ptc,minimal,cordis').split(',').map(s => s.trim()).filter(p => p && OPEN_AGENT_PRESET_RE.test(p)))
const OPEN_AGENT_NAME_RE = /^[a-z][a-z0-9-]{1,31}$/
// #235：agent 人设 / 系统提示词（存在 agent_profiles；随 agents-roster 对象交给 superagent 侧车）。
const AGENT_PERSONA_MAX = 8000
const OPEN_CARD_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const OPEN_CARD_MAX_BYTES = 64 * 1024
const openNum = (k, dft) => { const n = Number(process.env[k]); return Number.isFinite(n) && n > 0 ? n : dft }
const OPEN_AGENT_RPM = openNum('SW_OPEN_AGENT_RPM', 10)
const OPEN_API_RPM = openNum('SW_OPEN_API_RPM', 60)
const OPEN_AUTH_RPM = openNum('SW_OPEN_AUTH_RPM', 60)
const OPEN_CARD_RPM = openNum('SW_OPEN_CARD_RPM', 30)
const OPEN_CARD_MAX_PER_ROOM = Math.floor(openNum('SW_OPEN_CARD_MAX_PER_ROOM', 20))
db.exec(`CREATE TABLE IF NOT EXISTS open_audit(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL, who TEXT, token_id TEXT, scope TEXT, action TEXT NOT NULL,
  target TEXT, method TEXT, path TEXT, decision TEXT NOT NULL,
  http_status INTEGER, reason TEXT, fields_hash TEXT, req_id TEXT, auth_by TEXT
)`)   // append-only 审计表（字段固定，O0 §0.3）
let openAuditSeq = 0
const openAuditTry = (row) => {
  try {
    const reqId = `${Date.now()}#${process.pid}#${++openAuditSeq}`
    db.prepare(`INSERT INTO open_audit(ts,who,token_id,scope,action,target,method,path,decision,http_status,reason,fields_hash,req_id,auth_by)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(now(), row.who ?? null, row.token_id ?? null, row.scope ?? null, row.action,
      row.target ?? null, row.method ?? null, row.path ?? null, row.decision, row.http_status ?? null, row.reason ?? null,
      row.fields_hash ?? null, reqId, row.auth_by ?? null)
    return true
  } catch (e) { console.error('[carrier-chat] open_audit 写入失败：', e?.message || e); return false }
}
// 进程内令牌桶（key 只用 token sha256 或 remote addr，无原始 token 入内存键；重启清零=威胁模型残余项）；
// 容量=rpm（允许 rpm 突发），恢复 rpm/60 每秒；超限 429 + Retry-After（秒，ceil）。
const openBuckets = new Map()
const openTake = (key, rpm) => {
  const cap = rpm, rate = rpm / 60, t = Date.now()
  let b = openBuckets.get(key)
  if (!b) { b = { tokens: cap, at: t }; openBuckets.set(key, b) }
  const el = (t - b.at) / 1000
  if (el > 0) { b.tokens = Math.min(cap, b.tokens + el * rate); b.at = t }
  if (b.tokens >= 1) { b.tokens -= 1; return { ok: true, retryAfter: 0 } }
  return { ok: false, retryAfter: Math.max(1, Math.ceil((1 - b.tokens) / rate)) }
}
const openJsonH = (res, code, body, headers) => {
  if (res.headersSent) { try { res.end() } catch { /* closed */ } return }
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', ...(headers || {}) })
  res.end(JSON.stringify(body))
}
// 开放面 Bearer 解析（账本票优先，其次账户 scoped 票；四因 401 missing|unknown|revoked|expired 与既有口径同）
const openResolveCaller = (req) => {
  const auth = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
  if (!auth) return { ok: false, reason: 'missing', token_id: null, who: 'anonymous', scope: null }
  const hash = tokHash(auth)
  const token_id = hash.slice(0, 12)   // 只留哈希前 12 位
  const acct = lookupTok(auth)
  if (acct) {
    if (acct.revoked) return { ok: false, reason: 'revoked', who: acct.name, token_id, scope: null, hash }
    if (acct.expires_at && acct.expires_at <= now()) return { ok: false, reason: 'expired', who: acct.name, token_id, scope: null, hash }
    return { ok: true, who: acct.name, role: acct.role, scope: null, token_id, hash, auth_by: acct.name }
  }
  const sc = lookupScopedTok(auth)
  if (sc) {
    const base = db.prepare('SELECT name, role, revoked, expires_at FROM accounts WHERE name=?').get(sc.name)
    if (sc.revoked) return { ok: false, reason: 'revoked', who: sc.name, token_id, scope: sc.scope, hash }
    if (!base || base.revoked) return { ok: false, reason: 'revoked', who: sc.name, token_id, scope: sc.scope, hash }
    if (base.expires_at && base.expires_at <= now()) return { ok: false, reason: 'expired', who: sc.name, token_id, scope: sc.scope, hash }
    return { ok: true, who: sc.name, role: base.role, scope: sc.scope, token_id, hash, auth_by: sc.name }
  }
  return { ok: false, reason: 'unknown', who: 'anonymous', token_id, scope: null, hash }
}
const openScopedOk = (caller, scope) => caller.scope === null || caller.scope === scope
const openMemberOk = (roomId, caller) => !!db.prepare('SELECT 1 FROM members WHERE room_id=? AND name=?').get(roomId, caller.who) || caller.role === 'admin'
const openFieldsHash = (body) => { try { return createHash('sha256').update(JSON.stringify(body ?? null)).digest('hex') } catch { return null } }
const openTx = (fn) => {   // 事务外壳：fn 内任一步抛错整滚；返回 { ok, value } | { ok:false, error }
  db.exec('BEGIN IMMEDIATE')
  try { const value = fn(); db.exec('COMMIT'); return { ok: true, value } }
  catch (e) { try { db.exec('ROLLBACK') } catch { /* 已回滚 */ } return { ok: false, error: e } }
}

// 开放面中枢：routes() 首段调用（/agents 与 /open/v1/*；server 段已把这些路径从通用 Bearer 401 闸让出）。
// 路由表（O0 r5）：POST /agents（SW_OPEN_AGENT）；GET/POST /open/v1/rooms/:room/messages + GET /open/v1/audit（SW_OPEN_API）；
// PUT /open/v1/rooms/:room/cards/:slug（SW_OPEN_CARD）。关态 404（先于鉴权，不写审计）。
const openSurface = async (req, res, url, pathname, q) => {
  const method = req.method
  const isAgents = pathname === '/agents'
  const cardM = pathname.match(/^\/open\/v1\/rooms\/([a-z0-9-]+)\/cards\/([A-Za-z0-9._:-]{1,128})$/)
  const msgM = pathname.match(/^\/open\/v1\/rooms\/([a-z0-9-]+)\/messages$/)
  const isAudit = pathname === '/open/v1/audit'
  const enabled = isAgents ? openAgentEnabled() : (msgM || isAudit) ? OPEN_API : cardM ? OPEN_CARD : false
  if (!enabled) return json(res, 404, { error: 'not found' })
  const action = isAgents ? 'agent.create' : msgM ? (method === 'POST' ? 'message.post' : method === 'GET' ? 'message.read' : 'message.other')
    : cardM ? 'card.put' : isAudit ? 'audit.read' : 'open.other'
  const target = isAgents ? null : msgM ? `${msgM[1]}/messages` : cardM ? `${cardM[1]}/${cardM[2]}` : isAudit ? 'open_audit' : null
  const deny = (status, error, reason, caller, headers, extraBody) => {
    const row = { action, target, method, path: pathname, who: caller?.who ?? 'anonymous', token_id: caller?.token_id ?? null,
      scope: caller?.scope ?? null, decision: 'deny', reason: reason ?? null, http_status: status, auth_by: caller?.who && caller.who !== 'anonymous' ? caller.who : null }
    if (!openAuditTry(row)) return json(res, 503, { error: 'audit write failed（fail-closed）' })
    return openJsonH(res, status, { error, ...(reason ? { reason } : {}), ...(extraBody || {}) }, headers)
  }
  const allow = (status, caller, fieldsHash, tgt) => openAuditTry({ action, target: tgt ?? target, method, path: pathname, who: caller.who,
    token_id: caller.token_id ?? null, scope: caller.scope ?? null, decision: 'allow', reason: 'ok', http_status: status,
    fields_hash: fieldsHash ?? null, auth_by: caller.who })

  // 鉴权（401 四因；未认证/坏票走 per-IP 令牌桶防枚举，超限 429）
  // #224-2（个人形态，tooling-req #224 验收 2）：个人主人隐式 admin——仅对**无票据**请求放行（身份=PERSONAL_USER；
  // 本机主人由 loopback 绑定+成员闸构成的身份保证，非采信请求体）；带票请求仍按票面，坏票照拒不吞。
  const caller = PERSONAL && !(req.headers.authorization || '').trim()
    ? { ok: true, who: PERSONAL_USER, role: 'admin', scope: null, token_id: null, hash: '' }
    : openResolveCaller(req)
  if (!caller.ok) {
    const ip = String(req.socket?.remoteAddress || '?')
    const b = openTake('ip:' + ip, OPEN_AUTH_RPM)
    if (!b.ok) return deny(429, 'rate_limit', 'rate_limit', caller, { 'Retry-After': String(b.retryAfter) },
      { limit: OPEN_AUTH_RPM, window_s: 60, retry_after_s: b.retryAfter })
    return deny(401, 'unauthorized（Bearer <成员 token>）', caller.reason, caller)
  }

  // ── O1: POST /agents ──
  if (isAgents) {
    if (method !== 'POST') return deny(405, 'method not allowed', 'method_not_allowed', caller)
    if (caller.scope || !(caller.role === 'admin' || OPEN_AGENT_CREATORS.has(caller.who)))
      return deny(403, '仅 admin 或 SW_OPEN_AGENT_CREATORS 授权者（普通成员/scoped 票）可建 agent', 'not_authorized', caller)
    const b = openTake('tok:agent:' + caller.hash, OPEN_AGENT_RPM)
    if (!b.ok) return deny(429, 'rate_limit', 'rate_limit', caller, { 'Retry-After': String(b.retryAfter) },
      { limit: OPEN_AGENT_RPM, window_s: 60, retry_after_s: b.retryAfter })
    const body = await readBody(req, res)
    if (!body || typeof body !== 'object' || Array.isArray(body)) return deny(400, '请求体须为 JSON 对象', 'bad_body', caller)
    // #235：persona 是显式白名单字段；其余未知字段仍 400，防止把 token/别的凭据混进来。
    const extra = Object.keys(body).filter(k => !['name', 'preset', 'room_id', 'new_room', 'persona'].includes(k))
    if (extra.length) return deny(400, `不允许多余字段: ${extra.join(',')}`, 'field_not_allowed', caller)
    const name = typeof body.name === 'string' ? body.name : ''
    if (!OPEN_AGENT_NAME_RE.test(name)) return deny(400, 'name 须小写 slug ^[a-z][a-z0-9-]{1,31}$', 'bad_name', caller)
    const preset = typeof body.preset === 'string' ? body.preset : ''
    if (!OPEN_AGENT_PRESET_RE.test(preset) || !OPEN_AGENT_PRESETS.has(preset))
      return deny(400, `preset 不合法（须官方 PRESET_ID 且 ∈ SW_OPEN_AGENT_PRESETS 白名单: ${[...OPEN_AGENT_PRESETS].join(',')}）`, 'preset_not_allowed', caller)
    const persona = body.persona === undefined || body.persona === null ? '' : body.persona
    if (typeof persona !== 'string') return deny(400, 'persona 须为字符串（人设 / 系统提示词）', 'bad_persona', caller)
    if ([...persona].length > AGENT_PERSONA_MAX) return deny(400, `persona 超 ${AGENT_PERSONA_MAX} 字`, 'bad_persona', caller)
    const hasRoom = body.room_id !== undefined && body.room_id !== null && body.room_id !== ''
    const hasNew = body.new_room !== undefined && body.new_room !== null
    if (hasRoom === hasNew) return deny(400, 'room_id 与 new_room 须恰给一个', 'room_choice_invalid', caller)
    const fields_hash = openFieldsHash(body)
    const at = now()
    const tok = newTok()
    let roomId = ''
    if (hasRoom) {
      roomId = String(body.room_id)
      if (!SLUG_RE.test(roomId)) return deny(400, 'room_id 须 slug ^[a-z0-9][a-z0-9-]{0,63}$', 'bad_room_id', caller)
      if (!db.prepare('SELECT 1 FROM rooms WHERE id=?').get(roomId)) return deny(404, `房间不存在: ${roomId}`, 'room_not_found', caller)
    } else {
      const nr = body.new_room
      if (typeof nr !== 'object' || Array.isArray(nr)) return deny(400, 'new_room 须为 {id,title}', 'bad_new_room', caller)
      const nExtra = Object.keys(nr).filter(k => !['id', 'title'].includes(k))
      if (nExtra.length) return deny(400, `new_room 不允许多余字段: ${nExtra.join(',')}`, 'field_not_allowed', caller)
      roomId = typeof nr.id === 'string' ? nr.id : ''
      if (!SLUG_RE.test(roomId)) return deny(400, 'new_room.id 须 slug ^[a-z0-9][a-z0-9-]{0,63}$', 'bad_room_id', caller)
      if (nr.title !== undefined && typeof nr.title !== 'string') return deny(400, 'new_room.title 须为字符串', 'bad_new_room', caller)
    }
    if (db.prepare('SELECT 1 FROM accounts WHERE name=?').get(name)) return deny(409, `账号名已占用: ${name}`, 'name_taken', caller)
    if (hasNew && db.prepare('SELECT 1 FROM rooms WHERE id=?').get(roomId)) return deny(409, `房间已存在: ${roomId}`, 'room_exists', caller)
    const tx = openTx(() => {
      if (hasNew) {
        const title = String(body.new_room.title ?? roomId)
        db.prepare('INSERT INTO rooms(id, name, topic, created_at) VALUES(?,?,?,?)').run(roomId, title, '', at)
        db.prepare('INSERT OR IGNORE INTO members(room_id, name, joined_at) VALUES(?,?,?)').run(roomId, caller.who, at)   // 建房者入册（同 POST /rooms）
      }
      db.prepare('INSERT INTO accounts(name, token, role, created_at, created_by) VALUES(?,?,?,?,?)').run(name, tokHash(tok), 'member', at, caller.who)
      db.prepare('INSERT OR IGNORE INTO members(room_id, name, joined_at) VALUES(?,?,?)').run(roomId, name, at)
      db.prepare(`INSERT INTO agent_profiles(name, persona, preset, updated_at) VALUES(?,?,?,?)
        ON CONFLICT(name) DO UPDATE SET persona=excluded.persona, preset=excluded.preset, updated_at=excluded.updated_at`).run(name, persona, preset, at)
      if (!allow(201, caller, fields_hash, `agent:${name}/room:${roomId}`)) throw new Error('open_audit allow insert failed')
    })
    if (!tx.ok) {
      const wrote = openAuditTry({ action, target: `agent:${name}/room:${roomId}`, method, path: pathname, who: caller.who, token_id: caller.token_id,
        scope: null, decision: 'deny', reason: 'tx_or_audit_failed', http_status: 503, fields_hash, auth_by: caller.who })
      return json(res, wrote ? 503 : 503, { error: 'create agent failed（fail-closed；事务已整滚）', reason: 'tx_or_audit_failed' })
    }
    try { syncAgentsRoster() } catch (e) { console.error('[carrier-chat] agents-roster 同步失败：', e?.message || e) }
    return json(res, 201, { ok: true, agent: { name, preset, room_id: roomId, role: 'member', persona }, token: tok })
  }

  // ── O2: /open/v1 单房消息读/写 + 审计查询 ──
  if (msgM) {
    const roomId = msgM[1]
    if (method !== 'POST' && method !== 'GET') return deny(405, 'method not allowed', 'method_not_allowed', caller)
    if (!openScopedOk(caller, 'open-api')) return deny(403, `scope 不符（需 open-api，当前 ${caller.scope}）`, 'scope_not_allowed', caller)
    const b = openTake('tok:api:' + caller.hash, OPEN_API_RPM)
    if (!b.ok) return deny(429, 'rate_limit', 'rate_limit', caller, { 'Retry-After': String(b.retryAfter) },
      { limit: OPEN_API_RPM, window_s: 60, retry_after_s: b.retryAfter })
    if (!db.prepare('SELECT 1 FROM rooms WHERE id=?').get(roomId)) return deny(404, `房间不存在: ${roomId}`, 'room_not_found', caller)
    if (!openMemberOk(roomId, caller)) return deny(403, `账号 "${caller.who}" 不是房间成员: ${roomId}`, 'not_member', caller)
    if (method === 'GET') {
      const present = (k) => q.get(k) !== null
      const badNum = ['since', 'before_seq', 'limit'].filter(k => present(k) && !Number.isFinite(Number(q.get(k))))
      if (badNum.length) return deny(400, `参数不合法（数字: ${badNum.join(',')}）`, 'bad_param', caller)
      if (present('order') && q.get('order') !== 'asc' && q.get('order') !== 'desc') return deny(400, 'order 须 asc|desc', 'bad_param', caller)
      const limit = Math.min(Math.max(present('limit') ? Number(q.get('limit')) : 50, 1), 500)
      const since = present('since') ? Number(q.get('since')) : 0   // 缺省 since=0 / order=asc / limit=50 ⇒ 最早一段升序（同既有载体口径）
      const beforeSeq = present('before_seq') ? Number(q.get('before_seq')) : null
      const order = q.get('order') === 'desc' ? 'DESC' : 'ASC'
      const where = ['room_id=?', 'seq>?'], args = [roomId, since]
      if (beforeSeq !== null) { where.push('seq<=?'); args.push(beforeSeq) }
      const pagingBack = beforeSeq !== null
      const rows = db.prepare(`SELECT id, seq, sender, text, mentions, created_at, auth_by, auth_kind FROM messages WHERE ${where.join(' AND ')} ORDER BY seq ${pagingBack ? 'DESC' : order} LIMIT ?`)
        .all(...args, pagingBack ? limit + 1 : limit)
      let nextBefore = null
      if (pagingBack) {
        if (rows.length > limit) { rows.pop(); nextBefore = rows[rows.length - 1].seq - 1 }
      } else if (rows.length) {
        const minSeq = order === 'DESC' ? rows[rows.length - 1].seq : rows[0].seq
        if (db.prepare(`SELECT 1 AS x FROM messages WHERE ${where.join(' AND ')} AND seq<? LIMIT 1`).get(...args, minSeq)) nextBefore = minSeq - 1
      }
      if (pagingBack && order === 'ASC') rows.reverse()
      const messages = rows.map(r => ({ ...r, mentions: JSON.parse(r.mentions), auth_by: r.auth_by ?? null, auth_kind: r.auth_kind ?? null }))
      if (!allow(200, caller, null)) return json(res, 503, { error: 'audit write failed（fail-closed）' })
      return json(res, 200, { room: roomId, messages, next_before: nextBefore })
    }
    // POST 发消息：sender 强制 = 票绑定账号（请求体不得覆盖 sender）；仅收 { text } 字段
    const body = await readBody(req, res)
    if (!body || typeof body !== 'object' || Array.isArray(body)) return deny(400, '请求体须为 JSON 对象', 'bad_body', caller)
    if (Object.prototype.hasOwnProperty.call(body, 'sender') && String(body.sender) !== caller.who)
      return deny(403, 'sender 由票决定，请求体不得覆盖', 'sender_override', caller)
    const extra = Object.keys(body).filter(k => !['text'].includes(k))
    if (extra.length) return deny(403, `字段越权（仅允许 text）: ${extra.join(',')}`, 'field_not_allowed', caller)
    if (typeof body.text !== 'string' || !body.text) return deny(400, '缺 text（非空字符串）', 'bad_text', caller)
    const text = resolveAttAnchors(roomId, body.text)
    if (isAnnounce(text) && !ANNOUNCE_ROLES.has(caller.role)) return deny(403, '公告仅 admin/ops 可发（[公告] 前缀，服务端判）', 'announce_denied', caller)
    const fields_hash = openFieldsHash(body)
    let msg = null, errStatus = 0, errReason = ''
    const tx = openTx(() => {
      const r = appendMessage(roomId, caller.who, text, { inTx: true, authBy: caller.who, authKind: 'account' })
      if (r.err) { errStatus = r.err; errReason = 'append_failed'; throw new Error(r.message || 'append failed') }
      msg = r.msg
      if (!allow(201, caller, fields_hash)) throw new Error('open_audit allow insert failed')
    })
    if (!tx.ok) {
      const wrote = openAuditTry({ action, target, method, path: pathname, who: caller.who, token_id: caller.token_id, scope: caller.scope ?? null,
        decision: 'deny', reason: errReason || 'tx_or_audit_failed', http_status: errStatus && errStatus < 500 ? errStatus : 503, fields_hash, auth_by: caller.who })
      if (errStatus) return json(res, errStatus, { error: String(tx.error?.message || 'append failed'), reason: errReason })
      return json(res, 503, { error: 'message post failed（fail-closed；事务已整滚）', reason: 'tx_or_audit_failed' })
    }
    noteMessageWrite(req, roomId, caller.who, text, msg.seq)   // #133 观测（与既有写路径同口径）
    roomEmit(roomId, msg)   // 唯一写路径=唯一发射点（同 appendMessage 的 COMMIT 后发射）
    return json(res, 201, msg)
  }
  if (isAudit) {
    if (method !== 'GET') return deny(405, 'method not allowed', 'method_not_allowed', caller)
    if (caller.scope || caller.role !== 'admin') return deny(403, '开放面审计查询仅 admin 账号（scoped 票不可）', 'audit_admin_only', caller)
    const b = openTake('tok:api:' + caller.hash, OPEN_API_RPM)
    if (!b.ok) return deny(429, 'rate_limit', 'rate_limit', caller, { 'Retry-After': String(b.retryAfter) },
      { limit: OPEN_API_RPM, window_s: 60, retry_after_s: b.retryAfter })
    const badNum = ['limit', 'before_id'].filter(k => q.get(k) !== null && !Number.isFinite(Number(q.get(k))))
    if (badNum.length) return deny(400, `参数不合法（数字: ${badNum.join(',')}）`, 'bad_param', caller)
    const limit = Math.min(Math.max(q.get('limit') !== null ? Number(q.get('limit')) : 50, 1), 500)
    const beforeId = q.get('before_id') !== null ? Number(q.get('before_id')) : null
    const rows = beforeId !== null
      ? db.prepare(`SELECT id, ts, who, token_id, scope, action, target, method, path, decision, http_status, reason, fields_hash, req_id, auth_by FROM open_audit WHERE id<? ORDER BY id DESC LIMIT ?`).all(beforeId, limit)
      : db.prepare(`SELECT id, ts, who, token_id, scope, action, target, method, path, decision, http_status, reason, fields_hash, req_id, auth_by FROM open_audit ORDER BY id DESC LIMIT ?`).all(limit)
    if (!allow(200, caller, null)) return json(res, 503, { error: 'audit write failed（fail-closed）' })
    return json(res, 200, { audit: rows })
  }

  // ── O3: PUT /open/v1/rooms/:room/cards/:slug ──
  if (cardM) {
    const roomId = cardM[1], slug = cardM[2]
    if (method !== 'PUT') return deny(405, 'method not allowed', 'method_not_allowed', caller)
    if (!openScopedOk(caller, 'open-card')) return deny(403, `scope 不符（需 open-card，当前 ${caller.scope}）`, 'scope_not_allowed', caller)
    const b = openTake('tok:card:' + caller.hash, OPEN_CARD_RPM)
    if (!b.ok) return deny(429, 'rate_limit', 'rate_limit', caller, { 'Retry-After': String(b.retryAfter) },
      { limit: OPEN_CARD_RPM, window_s: 60, retry_after_s: b.retryAfter })
    if (!db.prepare('SELECT 1 FROM rooms WHERE id=?').get(roomId)) return deny(404, `房间不存在: ${roomId}`, 'room_not_found', caller)
    if (!openMemberOk(roomId, caller)) return deny(403, `账号 "${caller.who}" 不是房间成员: ${roomId}`, 'not_member', caller)
    if (!OPEN_CARD_SLUG_RE.test(slug)) return deny(400, 'slug 须小写 kebab ^[a-z0-9][a-z0-9-]{0,63}$', 'bad_slug', caller)
    const body = await readBody(req, res)
    if (!body || typeof body !== 'object' || Array.isArray(body)) return deny(400, '请求体须为 JSON 对象', 'bad_body', caller)
    const extra = Object.keys(body).filter(k => !['schema', 'slug', 'title', 'body_md', 'permissions'].includes(k))
    if (extra.length) return deny(400, `不允许多余字段: ${extra.join(',')}`, 'field_not_allowed', caller)
    if (body.schema !== 1) return deny(400, 'schema 须为 1', 'bad_schema', caller)
    if (body.slug !== slug) return deny(400, 'body.slug 须与路径 slug 一致', 'slug_mismatch', caller)
    if (typeof body.title !== 'string' || !body.title.trim() || body.title.length > 200) return deny(400, 'title 须非空字符串（≤200 字符）', 'bad_title', caller)
    if (typeof body.body_md !== 'string') return deny(400, 'body_md 须为字符串', 'bad_body_md', caller)
    if (!Array.isArray(body.permissions) || body.permissions.length !== 0)
      return deny(400, 'permissions 仅允许空数组（render-only；任何脚本/网络/存储/剪贴板等声明一律拒绝）', 'permissions_forbidden', caller)
    const content = JSON.stringify({ schema: 1, slug, title: body.title, body_md: body.body_md, permissions: [] })
    if (Buffer.byteLength(content, 'utf8') > OPEN_CARD_MAX_BYTES)
      return deny(400, `卡片超上限（≤${OPEN_CARD_MAX_BYTES} 字节）`, 'card_too_large', caller)
    const key = `card:${slug}`
    const exists = !!db.prepare('SELECT 1 FROM objects WHERE room_id=? AND key=?').get(roomId, key)
    if (!exists) {
      const nCards = db.prepare("SELECT COUNT(*) AS n FROM objects WHERE room_id=? AND key LIKE 'card:%'").get(roomId).n
      if (nCards >= OPEN_CARD_MAX_PER_ROOM) return deny(409, `每房卡片上限 ${OPEN_CARD_MAX_PER_ROOM}（当前 ${nCards}）`, 'card_limit', caller)
    }
    const at = now()
    const sha256 = createHash('sha256').update(content).digest('hex')
    const fields_hash = openFieldsHash(body)
    const tx = openTx(() => {
      db.prepare(`INSERT INTO objects(room_id, key, content, updated_at, updated_by, repo_path, sha256, supersedes, claimed_by) VALUES(?,?,?,?,?,?,?,?,?)
                  ON CONFLICT(room_id, key) DO UPDATE SET content=excluded.content, updated_at=excluded.updated_at, updated_by=excluded.updated_by,
                  repo_path=excluded.repo_path, sha256=excluded.sha256, supersedes=excluded.supersedes, claimed_by=excluded.claimed_by`)
        .run(roomId, key, content, at, caller.who, null, sha256, null, null)
      if (!allow(200, caller, fields_hash)) throw new Error('open_audit allow insert failed')
    })
    if (!tx.ok) {
      openAuditTry({ action, target, method, path: pathname, who: caller.who, token_id: caller.token_id, scope: caller.scope ?? null,
        decision: 'deny', reason: 'tx_or_audit_failed', http_status: 503, fields_hash, auth_by: caller.who })
      return json(res, 503, { error: 'card put failed（fail-closed；事务已整滚）', reason: 'tx_or_audit_failed' })
    }
    return json(res, 200, { ok: true, room: roomId, slug, key, updated_at: at, updated_by: caller.who, sha256, bytes: Buffer.byteLength(content, 'utf8') })
  }

  return json(res, 404, { error: 'not found' })
}

// #72 二期（窗 D，2026-11-30）：SERVICE 票身份留痕——与 MCP 的 mcp-identity.jsonl 同文件同格式
//   （server.py _trace_identity 同款：ts(秒精度 Z) + ev + 附加字段，一行 JSON；自身失败不阻塞主路径、永不落票值）。
//   ev=service_token_used = 有人拿服务共享票打了门——观测 1 周（alert.py 读同文件，未知 ev 自动跳过不判），
//   全零后硬切摘票（窗 D 收口件）。env 覆盖口（CHAT_IDENTITY_LOG）供干跑测试改道临时目录。
// #90（2026-11-30，窗 D 实测缺陷）：这套在生产**写不进**——/dsh-home/logs 属 node(1000):1000 755，
//   而本进程（载体）uid=1001 ⇒ 建文件/追加均 EACCES，留痕静默全丢 ⇒「service_token_used 连续 7 天 0」恒真
//   （假全零，与「真没人用」不可区分）。三层修：
//   ① entrypoint(pid1 root) 起进程前预建本文件 660、属主 1001（本进程=owner 可追加）、属组 1000
//      （MCP uid1000 经组可追加；其它 uid 不可读写，不用 666——审计可篡改）；
//   ② 留痕失败不再空 catch：stderr 一行（同一路径同错误 60s 内存节流），仍不阻塞主路径；
//   ③ 启动 canary：写一行 + 读回末行确认本进程 pid 在文件里（读方=alert.py check_identity 的
//      identity.canary_* 四判，「文件建了、下次 recreate 又丢」靠 ts ≥ 容器 StartedAt−1s 抓过期；
//      行带 src:"chat" 分来源——alert 分别核 chat/mcp 两侧（mcp 侧 = server.py identity_canary，dsh 4849 ⑨）。
const IDENTITY_LOG = process.env.CHAT_IDENTITY_LOG || '/dsh-home/logs/mcp-identity.jsonl'
// #90：留痕/canary 读写失败统一走这——stderr 一行，同一路径同错误 60s 内只打一次（内存节流）；不抛、不阻塞主路径。
const _idLogFailMemo = { key: '', at: 0 }
const _idLogFail = (e, what) => {
  const key = IDENTITY_LOG + '|' + ((e && (e.code || e.message)) || String(e))
  const t = Date.now()
  if (key !== _idLogFailMemo.key || t - _idLogFailMemo.at > 60_000) {
    _idLogFailMemo.key = key
    _idLogFailMemo.at = t
    // 文案照 server.py _trace_identity 失败段（dsh 4808 ③：同款，不要两边各造一套）；
    //   node 无 Python C locale 的 UnicodeEncodeError——console.error 本就写 utf8 字节，降级分支无对应物。
    console.error(`[chat] 身份留痕亦失败（${(e && e.name) || 'Error'}: ${(e && e.message) || e}）：${what || IDENTITY_LOG}`)
  }
}
// #106（dsh 5423/5425）：探针标记——请求头 X-SW-Probe: <名> ⇒ 留痕加 probe 字段（缺省空）；统计按组计（probe/非 probe），
//   不按 path 排除（排除会把外部敲同一 path 的真信号一起抹掉）。值只收 [A-Za-z0-9._-]{1,40}，防把杂物塞进留痕。
const _probeOf = (req) => { const v = String(req.headers['x-sw-probe'] || '').trim(); return /^[A-Za-z0-9._-]{1,40}$/.test(v) ? v : '' }
const _trace_identity = (ev, kv = {}) => {
  const rec = JSON.stringify({ ts: new Date().toISOString().replace(/\.\d+Z$/, 'Z'), ev, ...kv })
  try { fs.mkdirSync(path.dirname(IDENTITY_LOG), { recursive: true }); fs.appendFileSync(IDENTITY_LOG, rec + '\n') }
  catch (e) { _idLogFail(e) }   // #90：不再空 catch 静默——写不进 ≠ 没人用（假全零的根）
}
// #90 启动 canary（只在启动写一次，不周期写——不制造索引 churn）。位置：IDENTITY_LOG 定义之后的模块
//   加载期（监听之前）——比任何 service_token_used 留痕都早，healthz 一通 canary 必已在（读方 alert.py）。
;(function identityCanary() {
  try {
    fs.mkdirSync(path.dirname(IDENTITY_LOG), { recursive: true })
    fs.appendFileSync(IDENTITY_LOG, JSON.stringify({
      ts: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
      ev: 'identity_canary',
      src: 'chat',   // #90 dsh 4808 ⑧b：分来源——alert 只核 src=chat（server.py 侧 canary 未建，留其后）
      pid: process.pid,
      uid: process.getuid?.(),
      boot: Math.round(os.uptime()),   // 宿主开机秒数：同机多实例可辨新旧（非容器内时钟）
      image: process.env.SUPERWHALE_IMAGE || '',
    }) + '\n')
    const lines = fs.readFileSync(IDENTITY_LOG, 'utf8').trimEnd().split('\n')
    const last = JSON.parse(lines[lines.length - 1])
    if (last.ev !== 'identity_canary' || last.pid !== process.pid) {
      throw new Error('读回末行不是本进程 canary：' + String(lines[lines.length - 1]).slice(0, 120))
    }
  } catch (e) { _idLogFail(e, IDENTITY_LOG + ' (canary)') }   // 读回失败同样 stderr（写进去了读不回 = 同样不可证，不判好）
})()

// #72 二期（窗 D，2026-11-30）软切拒绝遥测：SERVICE 票打 admin 写面吃 403 时不静默——
//   (a) 每次留痕 service_token_denied（与 service_token_used 同文件同格式；事实层不节流，节流只管播报）；
//   (b) 计数 + 去重播报：按 path 聚合，窗口 CHAT_SERVICE_DENIED_EVERY_S（缺省 3600 秒）内同 path 只播一次到
//       general 一行「〔security〕SERVICE 票打管理面被拒 <path> ×<n>」——n=该窗口累计次数，窗口到点由 timer 冲账
//       （窗口=0 ⇒ 不聚合，每次命中立即播 ×1，测试口）。节流/计数状态只在内存：进程重启重新计数可接受——
//       事实在 mcp-identity.jsonl 不丢，播报只是提醒面。播报走既有 sysMsg（内部投递、board 身份，同
//       [account]/[obj] 播报一路，不经鉴权）；广播失败静默——绝不阻塞 403 本身、也绝不连坐主路径。
const _svcDenyEnv = Number(process.env.CHAT_SERVICE_DENIED_EVERY_S)
const SVC_DENY_EVERY_S = Number.isFinite(_svcDenyEnv) && _svcDenyEnv >= 0 ? _svcDenyEnv : 3600
const svcDenySeen = new Map()   // path -> { n: 本窗口累计, timer: 冲账定时器|null }
const svcDenyBroadcast = (p, st) => {
  try { sysMsg('general', `〔security〕SERVICE 票打管理面被拒 ${p} ×${st.n}（#72 软切；硬切前消费方清单待清）`) }
  catch { /* 播报失败静默（403 已回，不连坐） */ }
}
const svcDeny = (req) => {
  const p = new URL(req.url, 'http://x').pathname
  _trace_identity('service_token_denied', { path: p, method: req.method })
  const st = svcDenySeen.get(p) || { n: 0, timer: null }
  st.n++
  if (SVC_DENY_EVERY_S <= 0) {   // 窗口=0：不聚合，命中即播、计数即清（每次都播）
    svcDenyBroadcast(p, { n: 1 })
    return
  }
  svcDenySeen.set(p, st)
  if (!st.timer) st.timer = setTimeout(() => {   // 窗口到点冲账：一行报累计数，随后清零重聚
    st.timer = null
    if (st.n > 0) { svcDenyBroadcast(p, st); st.n = 0 }
  }, SVC_DENY_EVERY_S * 1000)
}

// B1 H1 返工（dsh 5919 选 (a)，import 期幂等跑）：个人形态把本机用户种进 general 成员表——
//   拉人/建房面已 404，没人能「拉人」，不种=谁也发不了言（实测 2026-12-05：PERSONAL=1 干库 POST /messages ⇒ 403）。
//   成员闸不关（appendMessage 照旧），GET /rooms 成员数、@ 补全 memberNames、发言身份同一真源 PERSONAL_USER。
if (PERSONAL) db.prepare('INSERT OR IGNORE INTO members(room_id, name, joined_at) VALUES(?,?,?)').run('general', PERSONAL_USER, now())

;(function seedAccounts() {   // 首启种子：env tokens → 表（已存在者跳过）；空表+无 env = 无账号（CHAT_AUTH 下全 401，管理员经 /accounts 引导）
  const ins = db.prepare('INSERT OR IGNORE INTO accounts(name, token, role, created_at, created_by) VALUES(?,?,?,?,?)')
  const retired = db.prepare('SELECT 1 FROM retired_tokens WHERE token=?')
  const seed = (u, t, role) => {   // 窗 A：票哈希已在 retired_tokens（轮换过 / 吊销过）⇒ 不种——否则「删行后重启」会让死票复活
    const h = tokHash(t)
    if (retired.get(h)) return
    ins.run(u, h, role, now(), 'env-seed')
  }
  for (const pair of (process.env.SUPERWHALE_MCP_TOKENS || '').split(',')) {
    const i = pair.indexOf(':'); if (i < 1) continue
    const u = pair.slice(0, i).trim(), t = pair.slice(i + 1).trim()
    if (u && t) seed(u, t, 'member')
  }
  if (ADMIN_TOKEN) seed('admin', ADMIN_TOKEN, 'admin')
})()
// account-system#14（2026-11-30）：吊销 / 降级共用的「最后一个 active admin」护栏。吊销不可逆（revoked 行不删 +
//   旧票哈希进 retired_tokens），降级同形——唯一 admin 自吊 / 自降 ⇒ admin 面永久自锁（建号/提权/轮换/吊销全 403，
//   只能宿主侧改库救）。真相只能把在这一层——前端灰置只是体验（修法 B 非替代）。只挡「最后一个」不挡「admin」：
//   还有一个 active admin 时照常动（含对自己动手，代价写进成功应答）。
//   入参：name=目标行名；nextRole=动作后目标是否仍算 admin——'admin'=仍 admin（提权，不受限）｜其余值（member /
//   null=吊销）=从 admin 集合拿掉。回 null=放行；回字符串=403 文案（调用方不改库、不进 retired_tokens、不播报）。
const lastAdminGuard = (name, nextRole) => {
  const tgt = db.prepare('SELECT role, revoked FROM accounts WHERE name=?').get(name)
  if (!tgt || tgt.revoked || tgt.role !== 'admin' || nextRole === 'admin') return null
  if (db.prepare("SELECT count(*) AS n FROM accounts WHERE role='admin' AND revoked=0").get().n > 1) return null
  return nextRole === null
    ? '最后一个 admin 不可吊销：先把另一个账号提为 admin（PATCH /accounts/<名>/role）再动这个'
    : '最后一个 admin 不可降级：先把另一个账号提为 admin 再动这个'
}
// token 哈希化（master 裁 2026-11-08 窗批①）：库中只存 sha256，明文不落盘——读走库 ≠ 冒充。
// 存量明文一次性原地哈希（幂等：64 位 hex 即已哈希；holder 侧 token 不变）。
for (const r of db.prepare('SELECT name, token FROM accounts').all()) {
  if (!/^[0-9a-f]{64}$/.test(r.token)) db.prepare('UPDATE accounts SET token=? WHERE name=?').run(tokHash(r.token), r.name)
}

// ── R25 EDD 最简记账层（开源首版可选·默认关）：4 表 append-only 账本 + kv 开关 ──
db.exec(`
  CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS merge_events(
    id INTEGER PRIMARY KEY, delivery_id TEXT NOT NULL UNIQUE, source TEXT NOT NULL,
    repo TEXT NOT NULL, pr INTEGER NOT NULL, merge_commit TEXT NOT NULL,
    content_hash TEXT, lineage TEXT, event_at TEXT NOT NULL, recorded_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS mints(
    repo TEXT NOT NULL, pr INTEGER NOT NULL, first_merge_commit TEXT NOT NULL,
    multiplier_version TEXT NOT NULL, splice_leg TEXT, edd_amount REAL NOT NULL,
    event_at TEXT NOT NULL, recorded_at TEXT NOT NULL, UNIQUE(repo, pr)
  );
  CREATE TABLE IF NOT EXISTS burn_events(
    id INTEGER PRIMARY KEY, delivery_id TEXT NOT NULL UNIQUE, repo TEXT NOT NULL, pr INTEGER NOT NULL,
    event_type TEXT NOT NULL, ratio REAL, ref_event INTEGER, note TEXT,
    event_at TEXT NOT NULL, recorded_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS caliber_changes(
    version TEXT NOT NULL UNIQUE, what TEXT NOT NULL, why TEXT NOT NULL,
    effective_from TEXT NOT NULL, effective_to TEXT, splice_leg_id TEXT NOT NULL,
    decided_by TEXT NOT NULL, event_at TEXT NOT NULL, recorded_at TEXT NOT NULL
  );
`)
// #235：agent 人设 / 系统提示词。accounts 仍只存身份；设定单独一表，可随 agent 增改而不动票面。
db.exec(`CREATE TABLE IF NOT EXISTS agent_profiles(
  name TEXT PRIMARY KEY, persona TEXT NOT NULL DEFAULT '', preset TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL
)`)
const agentProfileRows = () => db.prepare(`SELECT a.name, a.role, a.revoked, a.created_at,
  COALESCE(p.persona, '') AS persona, COALESCE(p.preset, '') AS preset, p.updated_at AS profile_updated_at
  FROM accounts a LEFT JOIN agent_profiles p ON p.name=a.name
  WHERE a.role='member' AND a.revoked=0 ORDER BY a.created_at, a.name`).all()
const setAgentPersona = (name, persona) => {
  const at = now()
  db.prepare(`INSERT INTO agent_profiles(name, persona, preset, updated_at) VALUES(?,?,'',?)
    ON CONFLICT(name) DO UPDATE SET persona=excluded.persona, updated_at=excluded.updated_at`).run(name, persona, at)
  return at
}
/** 把已建 agent 的设定写成 general/agents-roster 对象；superagent 侧车读它决定可直接 @ 的 agent 和 worker 人设。 */
function syncAgentsRoster() {
  const agents = agentProfileRows().map(r => ({ name: r.name, persona: String(r.persona || ''), preset: String(r.preset || '') }))
  const content = JSON.stringify({ v: 1, agents })
  const sha = createHash('sha256').update(content).digest('hex')
  const at = now()
  db.prepare(`INSERT INTO objects(room_id, key, content, updated_at, updated_by, repo_path, sha256, supersedes, claimed_by)
    VALUES('general','agents-roster',?,?,'system',NULL,?,NULL,NULL)
    ON CONFLICT(room_id, key) DO UPDATE SET content=excluded.content, updated_at=excluded.updated_at,
      updated_by=excluded.updated_by, sha256=excluded.sha256, supersedes=NULL`).run(content, at, sha)
}
try { syncAgentsRoster() } catch (e) { console.error('[carrier-chat] agents-roster 初始同步失败：', e?.message || e) }
const EDD_MULTIPLIER = { simple: 1.0, complex: 1.5, high: 2.5 }   // 乘数表 v1
const EDD_CX_LABEL = { '1': '简单', '1.5': '复杂', '2.5': '高复杂' }
const eddEnabled = () => db.prepare('SELECT value FROM kv WHERE key=?').get('edd.enabled')?.value === '1'
const setEddEnabled = (v) => db.prepare('INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=?').run('edd.enabled', v ? '1' : '0', v ? '1' : '0')

// ── R1/R2 只读检索（tooling-req #1/#2，方案=general/req-r1-r2-plan-cc-dev-20260923）──
// LIKE 通配转义：用户输入里的 %/_/\ 当字面量，配 SQL `ESCAPE '\'` 用
const likeEscape = (s) => String(s).replace(/[\\%_]/g, (c) => `\\${c}`)
const likeContains = (s) => `%${likeEscape(s)}%`
const likePrefix = (s) => `${likeEscape(s)}%`
// 时间窗界归一：created_at 恒为 toISOString()（ms 精度 UTC），时间界也归一到同形再比——
// 裸传 '…:00Z' 对 '…:00.832Z' 字典序会反（'.'<'Z'），必坑（同 digest BJ 日界教训）
const isoBound = (s) => { const t = new Date(s); return Number.isNaN(t.getTime()) ? null : t.toISOString() }
const excerpt200 = (s) => { const t = String(s); return t.length <= 200 ? t : t.slice(0, 200) }
const intOr = (v, d) => { if (v === null || v === undefined || v === '') return d; const n = Number(v); return Number.isFinite(n) ? n : d }
// R1 命中标注：key 命中 / content 命中（+≤200 字摘录）；双中优先标 key、摘录仍给
const matchTag = (kh, ch, content) => ({
  in: kh ? 'key' : 'content',
  ...(ch ? { excerpt: excerpt200(content) } : {}),
})

// ── R7 依赖与逾期（tooling-req #7；读侧派生，不改状态机不落库）──
// 今日=北京日（同 digest 日界口径；BJ=UTC+8 无夏令时，位移后取 ISO 日期段）
const bjToday = () => new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
// 逾期：due < 今日 且 status ∉ done/review（due=今日不算——边界口径）；due 非 YYYY-MM-DD 前缀不判（如实不猜）
const isOverdue = (it, today) => {
  if (it.status === 'done' || it.status === 'review') return false
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(it.due ?? ''))
  return m !== null && m[1] < today
}
// depends_on 规范化：数组、元素为正整数 item_seq（数字或数字串均可），去重升序；不合法抛错（→400）
const normDeps = (v) => {
  if (!Array.isArray(v)) throw new Error('depends_on 需为数组（元素=同 plan 内 item_seq）')
  return [...new Set(v.map((x) => {
    const n = Number(x)
    if (!Number.isInteger(n) || n < 1) throw new Error(`depends_on 元素需为正整数 item_seq: ${JSON.stringify(x)}`)
    return n
  }))].sort((a, b) => a - b)
}
// 库内 depends_on 防御式读取（存量行/手工行坏 JSON 一律按无依赖，不让读面炸）

const ITEM_TYPES = new Set(['feat', 'fix', 'chore', 'test', 'docs', 'ops'])   // #77：卡类型六值（契约 §1；桥面 enum 同串——逐字比对锚）。顶层声明——normCardFields 引用（窗B红1：声明落请求处理器闭包=顶层引用 ReferenceError 被 catch 吞 400）
// #77 一期四字段校验（契约 rev3 §1）——纯函数，400 带 field 名；PATCH 三分支（传才改/[]·''=清空/不传=不动）由调用侧 undefined 语义承担
function normCardFields(body) {
  const out = {}
  if (body.description !== undefined && body.description !== null) {   // null=不动（3392 ①）
    if (typeof body.description !== 'string') throw Object.assign(new Error('description 须字符串'), { field: 'description' })
    const d = body.description || null
    if (d !== null && [...d].length > 2000) throw Object.assign(new Error('description 超 2000 字（code points）'), { field: 'description' })
    out.description = d
  }
  if (body.type !== undefined && body.type !== null) {   // null=不动（3392 ①）；''=清空（|| null 绕 enum）
    const t = body.type || null
    if (t !== null && !ITEM_TYPES.has(t)) throw Object.assign(new Error(`type 非法: ${t}（feat/fix/chore/test/docs/ops）`), { field: 'type' })
    out.type = t
  }
  for (const [k, max, el] of [['acceptance', 32, (x) => {
      if (!x || typeof x !== 'object' || Array.isArray(x)) throw Object.assign(new Error('acceptance 元素须对象'), { field: 'acceptance' })
      if (typeof x.text !== 'string' || typeof x.checked !== 'boolean') throw Object.assign(new Error('acceptance 元素须 {text:string, checked:boolean}（by/at 可选 string）'), { field: 'acceptance' })
      for (const o of ['by', 'at']) if (x[o] !== undefined && typeof x[o] !== 'string') throw Object.assign(new Error(`acceptance.${o} 须 string`), { field: 'acceptance' })
    }], ['changed_surface', 16, (x) => {
      if (typeof x !== 'string') throw Object.assign(new Error('changed_surface 元素须 string'), { field: 'changed_surface' })
      if ([...x].length > 64) throw Object.assign(new Error('changed_surface 元素超 64 字'), { field: 'changed_surface' })
    }]]) {
    if (body[k] !== undefined) {
      const v = body[k]
      if (v === null) continue   // dsh 3392 ①：null=不动（与 depends_on 同口径——清空只认 ''/[]）
      if (v === '') { out[k] = []; continue }   // ''=清空
      if (!Array.isArray(v)) throw Object.assign(new Error(`${k} 须数组`), { field: k })
      if (v.length > max) throw Object.assign(new Error(`${k} 超 ${max} 项`), { field: k })
      v.forEach(el)
      out[k] = v
    }
  }
  return out
}

const safeDeps = (s) => {
  try { const v = JSON.parse(s || '[]'); return Array.isArray(v) ? v.map(Number).filter(Number.isInteger) : [] } catch { return [] }
}
const safeJArr = (s) => { try { const v = JSON.parse(s || '[]'); return Array.isArray(v) ? v : [] } catch { return [] } }   // #77 读侧容错 parse（#108 提到顶层：board() 与 changedNow 共用一份）
// tooling-req #108：写面播报的值渲染——数组型字段出可读摘要，不出对象字面量（seq 5524 `acceptance→[object Object],[object Object]`，
// 房史作为验收凭据失效）。只管渲染：不改字段集、不改卡面存储；旧值不展开（#28 一行留痕不抄板），日期字段的 旧→新 由调用侧拼。
//   acceptance → `N 条（已勾 x/N）：①首句≤40字… ②…`（勾选态随行——签=勾条，房史可见）
//   depends_on → `#12,#15`；changed_surface / tags → 逗号列表
//   [] / null → 清空；单值字段原样（title/assignee/start/due/milestone/description/type）
const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳'
const brief = (s, max = 40) => {   // 首句（到 。！？；换行为止）前 max 个 code points；句切或截断都标 …（有没展示的内容就说）
  const full = String(s ?? '').trim()
  const sentence = (full.match(/^[^。！？；\n]*/) || [''])[0].trim()
  const cp = [...sentence]
  const more = cp.length < [...full].length || cp.length > max
  return cp.slice(0, max).join('') + (more ? '…' : '')
}
function fmtFieldValue(k, v) {
  if (v === null || v === undefined) return '清空'
  if (Array.isArray(v)) {
    if (v.length === 0) return '清空'
    if (k === 'acceptance') return `${v.length} 条（已勾 ${v.filter((x) => x?.checked === true).length}/${v.length}）：${v.map((x, i) => `${CIRCLED[i] ?? `${i + 1}.`}${brief(x?.text)}`).join(' ')}`
    if (k === 'depends_on') return v.map((d) => `#${d}`).join(',')
    return v.map(String).join(',')
  }
  return String(v)
}
const canonAcc = (a) => (Array.isArray(a) ? a : []).map((x) => [x?.text ?? '', x?.checked === true, x?.by ?? null, x?.at ?? null])   // 比较用：定键序、可选键补 null
// 「实际变更」判定（#28 契约：只播真改了的）：acceptance/changed_surface 库内是 JSON 文本，String(v) 对 String(列文本) 恒不等 ⇒ 传了就播
// （原样重传也播一条「改」）——归一后比。单值字段沿用原 String 比较，语义不变。
function sameAsStored(k, v, it) {
  if (k === 'acceptance') return JSON.stringify(canonAcc(v)) === JSON.stringify(canonAcc(safeJArr(it.acceptance)))
  if (k === 'changed_surface') return JSON.stringify(v.map(String)) === JSON.stringify(safeJArr(it.changed_surface).map(String))
  if (k === 'depends_on') return v.join(',') === safeDeps(it.depends_on).join(',')
  return String(v ?? '') === String(it[k] ?? '')
}
// 环检测：邻接表 DFS（白/灰/黑三色）；返回环节点路径（含回边闭合点）便于报错可读，无环 null
const findDepCycle = (edges) => {
  const state = new Map()   // 1=在栈（灰） 2=完成（黑）；缺=未访
  const path = []
  const dfs = (n) => {
    state.set(n, 1); path.push(n)
    for (const m of edges.get(n) || []) {
      if (state.get(m) === 1) return path.slice(path.indexOf(m)).concat(m)
      if (!state.has(m)) { const c = dfs(m); if (c) return c }
    }
    path.pop(); state.set(n, 2)
    return null
  }
  for (const n of [...edges.keys()]) if (!state.has(n)) { const c = dfs(n); if (c) return c }
  return null
}

// @ 解析（v0.1 Matrix 适配经验）：@token → 名册解析；resolved 对照房间成员。
// ⚠️ 两护栏（T1.1 工单，双端验收 agents 发现）：①包路径（@scope/pkg）——@token 后紧跟 / 不算提及
//    （空格前导判不住它，判别特征是尾随斜杠）；②只认行首/空白后的独立词位。
const parseMentions = (text, memberNames) => {
  const set = new Set(memberNames)
  const seen = new Map()
  for (const m of String(text).matchAll(/(?:^|\s)@([a-zA-Z0-9][a-zA-Z0-9._-]{0,63})(?![a-zA-Z0-9._-]|\/)/g)) {
    const name = m[1]
    if (!seen.has(name)) seen.set(name, { name, offset: m.index + m[0].indexOf('@'), resolved: set.has(name) })
  }
  return [...seen.values()]
}

// #59 广播语义（tooling-req#59，四样本 resolved:false 实证）：@all/@everyone 是控制字非身份——
// 不进成员表（拒绝脏身份方案），POST 落库时 fan-out 为本房成员 mentions（每人 resolved:true，
// via:'broadcast' 供桥/前端区分直@与广播）+ 原条目转 broadcast:true 标记（resolved 维持 false=非成员事实）。
// 兜底口径不变：要精确点名仍逐个 @。桥侧（chat-bridge hit 检测）随 fan-out 自然把 @all 当全员直 @。
const BROADCAST_TOKENS = new Set(['all', 'everyone'])
const expandBroadcast = (mentions, memberNames, sender, force = false) => {
  let hit = mentions.find(m => BROADCAST_TOKENS.has(m.name))
  if (!hit && force) { hit = { name: 'all', offset: -1, resolved: false, synthetic: true }; mentions.push(hit) }   // 公告扇出：正文无 @all 字面 ⇒ 合成控制条目（offset -1=无字面位）
  if (!hit) return mentions
  hit.broadcast = true
  for (const name of memberNames) {
    if (name === sender || mentions.some(m => m.name === name)) continue
    mentions.push({ name, offset: hit.offset, resolved: true, via: 'broadcast' })
  }
  return mentions
}

// #117 公告（master 2026-12-03「B 吧」；dsh 5702 落地点）：正文以 [公告] 开头=公告——服务端判三件，前端只管显示：
// ① 权限：票面角色 ∈ ANNOUNCE_ROLES（现账号体系只有 admin/ops/member；v4 角色表的 manager 落地时加进这一个常量），其它 ⇒ 403；
// ② 自动扇出 @all（缺省开；env ANNOUNCE_FANOUT=0 关）——做在落库路径（客户端自报的 mentions 不算数，同 by 的口径）；
// ③ 原文落库不改写（[公告] 前缀保留：工作台据此出 banner，旧页面=普通消息）。sysMsg/board 路径不经此。
const ANNOUNCE_PREFIX = '[公告]'
const ANNOUNCE_ROLES = new Set(['admin', 'ops'])
const ANNOUNCE_FANOUT = process.env.ANNOUNCE_FANOUT !== '0'
const isAnnounce = (text) => text.startsWith(ANNOUNCE_PREFIX)

// 房间串行化（Agent Teams mailbox 模型）：seq 在单写事务内取 max+1——读者不见空洞/乱序
const appendMessage = (roomId, sender, text, opts = {}) => {
  // #54 O2：opts.inTx === true ⇒ 事务由调用方开/收（业务写与 open_audit allow 行同一 DB 事务）；本函数不 COMMIT/不发射，调用方 COMMIT 后 roomEmit。
  if (!opts.inTx) db.exec('BEGIN IMMEDIATE')
  try {
    const member = db.prepare('SELECT 1 FROM members WHERE room_id=? AND name=?').get(roomId, sender)
    // B1 H1 返工（dsh 5919 选 (a)）：成员闸照旧（不因 PERSONAL 关）——个人形态改为 import 期把本机用户种进 general
    //   （见文件头 PERSONAL 段的 INSERT），发言身份=PERSONAL_USER；团队形态行为逐字节不变。
    if (!member) { if (!opts.inTx) db.exec('ROLLBACK'); return { err: 403, message: `sender "${sender}" 不是房间成员` } }
    const memberNames = db.prepare('SELECT name FROM members WHERE room_id=?').all(roomId).map(r => r.name)
    // #122：opts.noParse === true ⇒ 正文不喂 parseMentions / expandBroadcast，提及取调用方显式给的 opts.mentions（缺省 []）——
    //   「存原话」与「解析提及」分开：[a] 行 / 迟答行里人写的原文（label、其他、遗留 custom）不产生提及；迟答行只留行首 @asker（调用方给）
    const mentions = opts.noParse === true
      ? (Array.isArray(opts.mentions) ? opts.mentions : [])
      : expandBroadcast(parseMentions(text, memberNames), memberNames, sender, opts.broadcast === true)
    const { seq } = db.prepare('SELECT COALESCE(MAX(seq),0)+1 AS seq FROM messages WHERE room_id=?').get(roomId)
    const created = now()
    const authBy = typeof opts.authBy === 'string' && opts.authBy ? opts.authBy : null
    const authKind = typeof opts.authKind === 'string' && opts.authKind ? opts.authKind : null
    const { lastInsertRowid: id } = db.prepare(
      'INSERT INTO messages(room_id, seq, sender, text, mentions, created_at, auth_by, auth_kind) VALUES(?,?,?,?,?,?,?,?)',
    ).run(roomId, seq, sender, text, JSON.stringify(mentions), created, authBy, authKind)
    const msg = { id, room: roomId, seq, sender, text, mentions, created_at: created, auth_by: authBy, auth_kind: authKind }
    if (opts.inTx) return { msg }   // 调用方 COMMIT + roomEmit（#54 O2）
    db.exec('COMMIT')
    roomEmit(roomId, msg)   // M4 传输子卡 #18：COMMIT 后发射——唯一写路径=唯一发射点（board 播报 sysMsg 同经此处自动进流）
    return { msg }
  } catch (e) {
    if (!opts.inTx) { try { db.exec('ROLLBACK') } catch { /* 已回滚 */ } }
    return { err: 500, message: String(e) }
  }
}

// 看板系统播报身份：board（幂等入册后发言）——模块级（#28：objects PUT 等早期路由同样可达，
//   原定义在 plan 路由段内，objects 执行路径触不到声明位=TDZ ReferenceError，实测抓出后提升）
const sysMsg = (roomId, text, opts = {}) => {
  db.prepare('INSERT OR IGNORE INTO members(room_id, name, joined_at) VALUES(?,?,?)').run(roomId, 'board', now())
  return appendMessage(roomId, 'board', text, { authBy: null, authKind: 'system', ...opts })   // 透传 { msg } | { err }（#127；#146 系统播报恒为 system/无票主）
}

// ── #127 点名未接提醒（mention-nudge）：直 @ 了名单内的 agent，过了阈值该 agent 在本房没发言 ⇒ 补一条提醒，同一触发只一次 ──
// 来源：2026-12-06 两个 agent 各断档数小时，点名没人接（等待者命中即退，唤醒靠后台通知，通知没落地就没人知道该回）。
// 落点在载体：宿主不装 cron、不新增票（提醒经 sysMsg 以 board 身份进房）。四件由构造保证：
//   ① 只催名单内的人——SUPERWHALE_NUDGE_AGENTS 未设 = 功能关；人类不进名单 ⇒ 人类被 @ 不回不催；
//   ② 不链式、不扇出——提醒行以 NUDGE_PREFIX 开头、正文不带 @ 字面（parseMentions 解析不出提及 ⇒ 不触发桥、自己也不是新触发）；
//   ③ 发成功才打标（#84 同一条：状态只在动作成功后迁移）——nudges 表主键 (room_id, trigger_seq, name)；发没成（appendMessage
//      返 err / 抛异常）⇒ 不打标、下一轮重试 ⇒ at-least-once：宁可多一条，不静默丢一条。发与标不在同一事务：进程恰好崩在两步之间，
//      重启后那一条会重发（至多一条/次崩溃，认了）。只扫最近 SUPERWHALE_NUDGE_WINDOW_S，更早的触发不再提；
//   ④ 删房连带清 nudges（房 id 重建后 seq 从 1 重数，旧标会挡住新提醒）。扫描全程同步、无 await ⇒ 与删房事务不可能交错。
// 只认直 @：resolved:true、非 @all 扇出条目（via:'broadcast'）、有字面位；@ 自己不算；被点名者已不在本房不算。
// 每房每轮最多逐条 NUDGE_MAX_PER_SWEEP 条（多出的下一轮再提——不打标、不丢）。与 ops-alert 不重叠（alert.py 无点名检查）。
const NUDGE_PREFIX = '[点名未接]'
const nudgeList = (k) => (process.env[k] || '').split(',').map(s => s.trim()).filter(Boolean)
const nudgeNum = (k, dft) => { const n = Number(process.env[k]); return Number.isFinite(n) && n > 0 ? n : dft }
const NUDGE_AGENTS = PERSONAL ? [] : nudgeList('SUPERWHALE_NUDGE_AGENTS')
// #224-1（个人形态，tooling-req #224 验收 1）：催命名单不再恒空——动态派生＝general 成员 ∩ 账号表（#216 真实账号
//   闸同源：O1 建的 agent 账号自动入册 general、吊销/删号即出名单；本机主人 PERSONAL_USER 不进——人不吃「点名未接」）。
//   团队形态口径不变（env 名单，一字不动）。
const personalAgents = () => db.prepare(
  "SELECT DISTINCT m.name FROM members m JOIN accounts a ON a.name=m.name WHERE m.room_id='general' AND a.revoked = 0"
).all().map(r => r.name).filter(n => n !== PERSONAL_USER)
const NUDGE_AFTER_S = nudgeNum('SUPERWHALE_NUDGE_AFTER_S', 600)        // 点名后多少秒没发言才提醒（缺省 10 分钟）
const NUDGE_TICK_S = nudgeNum('SUPERWHALE_NUDGE_TICK_S', 60)           // 多久扫一次
const NUDGE_WINDOW_S = nudgeNum('SUPERWHALE_NUDGE_WINDOW_S', 6 * 3600) // 只看最近这么久
const NUDGE_MAX_PER_SWEEP = 5                                          // 每房每轮最多逐条提醒几条（防积压后刷屏）
db.exec(`CREATE TABLE IF NOT EXISTS nudges(
  room_id TEXT NOT NULL, trigger_seq INTEGER NOT NULL, name TEXT NOT NULL, reminded_at TEXT NOT NULL,
  PRIMARY KEY (room_id, trigger_seq, name)
)`)
const nudgeSweep = () => {
  const ts = Date.now()
  const agents = PERSONAL ? personalAgents() : NUDGE_AGENTS   // #224-1 个人形态：每轮现查（O1 建号即生效、吊销即出名单）
  const since = new Date(ts - NUDGE_WINDOW_S * 1000).toISOString()
  const mark = db.prepare('INSERT OR IGNORE INTO nudges(room_id, trigger_seq, name, reminded_at) VALUES(?,?,?,?)')
  const landed = db.prepare('SELECT 1 FROM messages WHERE room_id=? AND sender=? AND text=?')   // err 之后复核：这一行到底落库没有
  let failed = 0, lastErr = null
  for (const room of db.prepare('SELECT id FROM rooms').all()) {
    const rows = db.prepare('SELECT seq, sender, text, mentions, created_at FROM messages WHERE room_id=? AND created_at >= ? ORDER BY seq')
      .all(room.id, since)
    const lastSeq = new Map()                                     // 窗口内每个发言者的最后一条 seq
    for (const r of rows) if (!lastSeq.has(r.sender) || lastSeq.get(r.sender) < r.seq) lastSeq.set(r.sender, r.seq)
    const done = new Set(db.prepare('SELECT trigger_seq, name FROM nudges WHERE room_id=?').all(room.id).map(r => `${r.trigger_seq}|${r.name}`))
    const due = []
    for (const r of rows) {
      if (r.sender === 'board') continue     // #160：board 系统留痕行（[点名未接]/[q]/[a]/[+#]/[卡#]…）都不经 @ 唤醒等待者，跳过防「没叫醒却催未接」误告警
      if (!(Date.parse(r.created_at) <= ts - NUDGE_AFTER_S * 1000)) continue     // 未到阈值
      let ms = []
      try { ms = JSON.parse(r.mentions || '[]') } catch { ms = [] }
      for (const m of (Array.isArray(ms) ? ms : [])) {
        if (!m || m.resolved !== true || m.via === 'broadcast' || !(m.offset >= 0)) continue   // 只认直 @
        if (!agents.includes(m.name) || m.name === r.sender || done.has(`${r.seq}|${m.name}`)) continue
        if ((lastSeq.get(m.name) ?? -1) > r.seq) continue                           // 其后发过言 = 接了
        if (!db.prepare('SELECT 1 FROM members WHERE room_id=? AND name=?').get(room.id, m.name)) continue   // 已不在本房
        due.push({ seq: r.seq, sender: r.sender, name: m.name, created_at: r.created_at })
      }
    }
    for (const d of due.slice(0, NUDGE_MAX_PER_SWEEP)) {
      const mins = Math.max(1, Math.round((ts - Date.parse(d.created_at)) / 60000))
      const text = `${NUDGE_PREFIX} ${d.name} —— ${d.sender} 在 seq ${d.seq} 点名，${mins} 分钟没见到 ${d.name} 的发言（该回没回？只提醒这一次）`
      try {
        const r = sysMsg(room.id, text)
        // appendMessage 的 err 多是落库前的事务失败（没写进去）；但也可能是 COMMIT 之后才抛（roomEmit）——按原文查一次，查得到就算发出去了，免得重发
        if (r && r.err && !landed.get(room.id, 'board', text)) { failed++; lastErr = `${r.err} ${r.message ?? ''}`; continue }
      } catch (e) { failed++; lastErr = String(e?.message || e); continue }   // 没发出去：不打标，下一轮重试
      mark.run(room.id, d.seq, d.name, now())
    }
  }
  if (failed) console.error(`[carrier-chat] 点名未接提醒：本轮 ${failed} 条没发出去（不打标，下一轮重试）；最后一条：${lastErr}`)
}
if (NUDGE_AGENTS.length > 0 || PERSONAL) {   // #224-1 个人形态：名单动态（O1 建号后才非空）⇒ 计时器常开，sweep 内自判空
  setInterval(() => { try { nudgeSweep() } catch (e) { console.error('[carrier-chat] 点名未接提醒扫描出错（不影响主路径）：', e?.message || e) } }, NUDGE_TICK_S * 1000)
}

// ── #99 questions 读侧/结算辅助（模块级：惰性结算被 GET ?id=/?state=pending 与 settle 快路径三路共用）──
// JSON 列容错读（存量/手工坏行不让读面炸，同 safeDeps 口径）
const qParse = (s, dft) => { try { const v = JSON.parse(s ?? 'null'); return v ?? dft } catch { return dft } }
const qRow = (r) => ({
  id: r.id, room: r.room_id, asker: r.asker, questions: qParse(r.questions, []),
  deadline: r.deadline, status: r.status, settle_reason: r.settle_reason ?? null,
  settled_by: r.settled_by ?? null, answers: r.answers == null ? null : qParse(r.answers, null),
  version: r.version, created_at: r.created_at,
})
// 跳过/部分作答未答项的默认 = 每问 options[0].label（硬门不要求额外字段——options[0] 即推荐项）；与 answers 同形存（[{id, selected:[label]}]）
//   #176：options[0] 只有这两处合法补位（显式跳过 / 部分作答）——**超时永不按它结算**（缺省 block，V7 显式 default 回滚口除外）
const qDefaults = (qs) => (Array.isArray(qs) ? qs : []).map(x => ({ id: x.id, selected: [x?.options?.[0]?.label] }))
// 惰性结算（dsh review 必改 A：结算权在服务端，无定时器依赖——「到点 ≠ 立即进房」，「无人作答」行由首次过期读补写；
// 会话死掉那种等下一个读者：工具快路径 settle、UI 的 ?state=pending 轮询或人打开页面）。
// 幂等：SQL 级 WHERE status='pending'，changes=1 才播报（并发读者只有一人补行）。
const qSettleExpired = (row) => {
  if (!row || row.status !== 'pending' || Date.now() < row.deadline) return row
  // #145：timeout_policy=block ⇒ 到点不替人作答——转 blocked 等人（settled_by 不落 timeout 为已决、answers 不落默认）
  if ((row.timeout_policy || 'default') === 'block') {
    const { changes } = db.prepare(`UPDATE questions SET status='blocked', settle_reason='timeout', settled_by=NULL,
      answers=NULL, version=version+1 WHERE id=? AND room_id=? AND status='pending'`).run(row.id, row.room_id)
    if (changes === 1) {
      const cur = db.prepare('SELECT * FROM questions WHERE id=?').get(row.id)
      sysMsg(cur.room_id, `无人作答 ⇒ 卡/待决项转 blocked、等人（${cur.id}）`)
      return cur
    }
    return db.prepare('SELECT * FROM questions WHERE id=?').get(row.id)
  }
  const defaults = qDefaults(qParse(row.questions, []))
  const { changes } = db.prepare(`UPDATE questions SET status='settled', settle_reason='timeout', settled_by='timeout',
    answers=?, version=version+1 WHERE id=? AND room_id=? AND status='pending'`).run(JSON.stringify(defaults), row.id, row.room_id)
  if (changes === 1) {
    const cur = db.prepare('SELECT * FROM questions WHERE id=?').get(row.id)
    sysMsg(cur.room_id, `无人作答，按默认 ${defaults.map(d => d.selected[0]).join('，')} 推进`, { noParse: true })   // #160：options[0].label 原文不解析提及
    return cur
  }
  return db.prepare('SELECT * FROM questions WHERE id=?').get(row.id)
}

// ── #122 作答体整理（design r3 §一 ⑤）：全函数——已结算的题收到畸形体也要走 409 + 迟答行，不出 500。
//   JSON 体里没有 Symbol / 函数 ⇒ String() 不抛；其余字段一律先判类型再取。未知 id 整项忽略（与原先逐字同）。
//   selected 这一行是原先的写法原样搬（对象 ⇒ "[object Object]"，照存）；custom 是遗留字段，同样原样搬。
//   otherText：字符串才归一（trim + 空白 / 控制字符折成单空格）；缺键 / null = 未填；其余类型记 otherBad（pending 上判 400）。
const normOther = (v) => (typeof v === 'string' ? v.replace(/[\s\p{Cc}]+/gu, ' ').trim() : '')
const rawItems = (body, known) => (Array.isArray(body?.answers) ? body.answers : [])
  .filter(a => a && typeof a === 'object' && known.has(a.id))
  .map(a => ({
    id: a.id,
    selected: Array.isArray(a.selected) ? a.selected.map(String).filter(Boolean) : [],
    ...(a.custom ? { custom: String(a.custom) } : {}),
    otherText: normOther(a.otherText),
    otherBad: a.otherText !== undefined && a.otherText !== null && typeof a.otherText !== 'string',
  }))
// 房史行的逐问写法（只读字符串与字符串数组，不抛）：<qid>=<甲、乙>；<qid>=<丙>（<遗留 custom；…>） ｜其他（<qid>）：<原话>
//   一项没选、只填了其他 ⇒ <qid>=—；原话原样（不转义、不替换、不截断——机读一律读库，房史行不承担机读职责）
//   「其他」段只给真有字的项：落库项（given）空「其他」不落键 ⇒ 这里按真值判（test122 首跑抓出：按 !== '' 判会把缺键写成 undefined）
const renderItems = (items) =>
  `${items.map(a => `${a.id}=${a.selected.length ? a.selected.join('、') : '—'}`).join('；')}` +
  `${items.some(a => a.custom) ? `（${items.map(a => a.custom).filter(Boolean).join('；')}）` : ''}` +
  `${items.filter(a => a.otherText).map(a => ` ｜其他（${a.id}）：${a.otherText}`).join('')}`

// ── R10 制品/附件通道·载体段（tooling-req#10；正典 general/r10-final-canon-summary-dsh-2026-11-01 A-G）──
// A1 内容寻址：<sha前2>/<sha256>，sha 即锚；A2 旧内容永不删（v1 无 GC——G2）；A3 每版本一行（表见 schema 段）；
// A4 同 sha 幂等不播；B1/B2/B3 三层限额；C1 魔数+nosniff 双过；C4 ?sha 前缀 0/1/≥2 = 404/200/ambiguous；
// D1-D3 写时锚固化只挂用户消息路径；E1 播报行格式定死。
const ATT_MAX_BYTES = Number(process.env.SWA_MAX_BYTES || 8388608)        // B1 单次 8MiB
const ATT_ROOM_KEYS = Number(process.env.SWA_ROOM_KEYS || 200)            // B2 活跃 key 数（is_active=1 去重计数）
const ATT_ROOM_QUOTA = Number(process.env.SWA_ROOM_QUOTA || 2147483648)   // B3 全版本字节和（SUM(size) 不筛 is_active）
const ATT_DIR = path.join(path.dirname(DB_PATH), 'attachments')           // 挂载体数据目录下（与 db 同源变量派生，不硬编码；容器 /data → 宿主 runtime/data/attachments）
fs.mkdirSync(ATT_DIR, { recursive: true })
const sha16 = (h) => String(h).slice(0, 16)
const attPath = (sha) => path.join(ATT_DIR, String(sha).slice(0, 2), String(sha))
// D2「能上传」必须＝「能引用」：key 字符集只定义这一次，PUT/GET 校验与锚解析引用正则两处引用
//   （dsh 复核 2026-11-01：大写/点线/64 字符内 key 若传得上去却引用不了，即是中间态）。key 永不参与文件路径
//   （文件只按 sha 寻址，A1），进 SQL 一律参数化——字符集含 `..` 无穿越面。
const ATT_KEY_SRC = '[A-Za-z0-9._-]{1,64}'
const ATT_KEY_RE = new RegExp(`^${ATT_KEY_SRC}$`)                        // PUT/GET 侧 key 校验
const ATT_ANCHOR_RE = new RegExp(`\\[att:(${ATT_KEY_SRC})\\]`, 'g')      // D1 写时锚固化
// B1 启动扫 *.part 残留清之（断流/超限/崩进程留下的临时件——「校验过才 rename」的另一面：无主即无意义）
;(function sweepParts(dir) {
  let es
  try { es = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
  for (const e of es) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) sweepParts(p)
    else if (e.name.endsWith('.part')) { try { fs.unlinkSync(p); console.log(`[carrier-chat] 清理 .part 残留: ${p}`) } catch { /* 并发已清 */ } }
  }
})(ATT_DIR)
// B1（#47 同款形态）：附件体禁走 readBody（1MiB JSON 缓冲装不下也装不对）——新写流式 readToPart：chunk 落
//   .part + sha256 增量；超限 413 {error,hint,body_limit_bytes} + req.resume() 排空自然收尾（禁 destroy 静默
//   断连——#47 纪律：断连与网络故障不可区分，dsh 曾被 ensure_ascii CJK 膨胀伪装成网络故障）。
const readToPart = (req, res, partPath, maxBytes) => new Promise((resolve) => {
  const hash = createHash('sha256')
  const out = fs.createWriteStream(partPath, { flags: 'wx' })
  let size = 0
  let done = false
  const drop = () => { try { fs.unlinkSync(partPath) } catch { /* 已删 */ } }
  const finish = (v) => { if (!done) { done = true; resolve(v) } }
  req.on('data', (chunk) => {
    if (done) return
    size += chunk.length
    hash.update(chunk)
    if (size > maxBytes) {
      done = true
      req.pause()
      out.destroy()
      drop()   // 超限即删 .part（B1：断流/超限/sha 不符都删）
      json(res, 413, {
        error: `附件超单次上限（当前 ${maxBytes} 字节）`,
        hint: `body_limit_bytes=${maxBytes}；大文件请压缩/拆分，或以 SWA_MAX_BYTES 显式调阈值`,
        body_limit_bytes: maxBytes,
      })
      req.resume()   // 排空残余后自然 end——socket 不销毁（#47）
      return finish({ err: 413 })
    }
    if (!out.write(chunk)) req.pause()   // 写面背压：停读等 drain，不丢 chunk
  })
  out.on('drain', () => req.resume())
  out.on('error', () => { if (!done) { done = true; req.pause(); drop(); finish({ err: 500 }) } })
  req.on('error', () => { if (!done) { done = true; out.destroy(); drop(); finish({ err: 'aborted' }) } })   // 断流即删 .part（B1）
  req.on('end', () => {
    if (done) return
    out.end(() => finish({ size, sha256: hash.digest('hex') }))
  })
})
// C1 魔数（前 16B）：png/jpeg/gif/webp 四族；返回规范 mime 或 null（不在渲染白名单——svg 不进，C2）
const attMagicMime = (b) => {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 4 && b.subarray(0, 4).toString('latin1') === 'GIF8') return 'image/gif'
  if (b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  return null
}
// D1/D2/D3 写时锚固化——只服务用户消息（唯一调用点=POST /messages 入库前；sysMsg/board 播报行不经此函数，
//   且其行首是 `[att] ` 无冒号、与 `[att:` 有冒号天然不误伤——D2）。不做通用工具、不回溯历史（零 UPDATE messages 路径）。
//   幂等（dsh 复核去负向断言版）：字符集不含 @ 且以 \] 收尾，`[att:key@sha16]` 天然匹配不上——二次解析不动；
//   写时无活跃附件保留原文（D3：不回填，事后上传同名 key 也不回溯）。
const resolveAttAnchors = (roomId, text) => String(text).replace(ATT_ANCHOR_RE, (raw, k) => {
  const row = db.prepare('SELECT sha256 FROM attachments WHERE room_id=? AND key=? AND is_active=1').get(roomId, k)
  return row ? `[att:${k}@${sha16(row.sha256)}]` : raw
})

// ── M4 传输子卡 #18：SSE 读流（cc-local 裁 A，五条常设口径合规——纯透传无聚合、事件源唯一=appendMessage、
//    游标复用 seq、鉴权同既有读面（不进 open 面）、零新写面）──
const roomSubs = new Map() // roomId → Set<{ res, lastSent }>
// 帧行口径：与 GET /rooms/:r/messages 的 messages[] 元素同构（mentions 由 JSON 串还原数组；room 由流绑定故不带）
const sseRow = (row) => ({
  id: row.id, seq: row.seq, sender: row.sender, text: row.text,
  mentions: typeof row.mentions === 'string' ? JSON.parse(row.mentions) : row.mentions,
  created_at: row.created_at,
  auth_by: row.auth_by ?? null,
  auth_kind: row.auth_kind ?? null,
})
const sseFrame = (row) => `id: ${row.seq}\ndata: ${JSON.stringify(sseRow(row))}\n\n`
function roomEmit(roomId, row) {
  const subs = roomSubs.get(roomId)
  if (!subs) return
  const frame = sseFrame(row)   // 整帧先组好再单次 write——任何异常都不会写半帧
  for (const s of subs) {
    if (row.seq <= s.lastSent) continue // 重放 flush 阶段去重（游标=房内 seq，非全局自增 id）
    try {
      if (row.seq > s.lastSent + 1) {   // dsh 验收项4：跳号缺口报 event: gap，禁止静默（seq 单写事务 max+1 理论不发生——防御性）
        s.res.write(`event: gap\ndata: {"expected":${s.lastSent + 1},"got":${row.seq}}\n\n`)
        console.error(`[sse] room=${roomId} gap expected=${s.lastSent + 1} got=${row.seq}`)
      }
      if (!s.res.write(frame)) { /* backpressure：团队量级跳过（#18 取舍注记） */ }
      s.lastSent = row.seq
    } catch { try { s.res.end() } catch { /* 已断 */ } }   // 错误路径：断连退避重连
  }
}

// ── 极简只读房间页（N8 前哨：人能看房；只看不发——发言走 MCP/@dsh，R3 退化方向不破）──
const UI_HTML = `<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>SuperWhale · 团队房间</title><style>
 body{font:14px/1.5 system-ui,sans-serif;margin:0;background:#0f1115;color:#d7dae0}
 header{padding:10px 16px;border-bottom:1px solid #23262e;display:flex;gap:12px;align-items:center}
 header b{color:#7ab0ff} select{background:#1a1d24;color:#d7dae0;border:1px solid #2a2e38;border-radius:6px;padding:4px 8px}
 #members{margin-left:auto;font-size:12px;color:#8b93a3}
 main{max-width:880px;margin:0 auto;padding:16px}
 .msg{padding:6px 10px;border-radius:8px;margin:4px 0;background:#161922}
 .msg .who{font-weight:600;margin-right:8px}.msg.dsh .who,.msg.librarian .who,.msg.builder .who{color:#6fe3a1}
 .msg time{font-size:11px;color:#6b7280;float:right}
 .mention{color:#f0b45f}
 .sys{color:#6b7280;font-size:12px}
</style></head><body>
<header><b>SuperWhale</b> 团队房间（只读）<select id="room"></select><span id="members"></span></header>
<main id="list"><p class="sys">载入中…（本页只读——发言经 Claude Code / @dsh；此为 N8 前哨，正式可视化待排期）</p></main>
<script>
const $=s=>document.querySelector(s)
const list=$('#list'), sel=$('#room')
let cursor=0, room='general', seen=0
const esc=t=>String(t).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))
const render=t=>{const d=document.createElement('div');d.innerHTML=t;return d.firstChild}
async function loadRooms(){
  const r=await(await fetch('/rooms')).json()
  sel.innerHTML=r.rooms.map(x=>'<option>'+esc(x.id)+'</option>').join('')
  const g=r.rooms.find(x=>x.id==='general'); if(g) sel.value=room=g.id
  sel.onchange=()=>{room=sel.value;cursor=0;seen=0;list.innerHTML='';poll(true)}
  poll(true)
}
async function poll(full){
  try{
    const q=full?'?limit=50':'?since='+cursor+'&limit=100'
    const r=await(await fetch('/rooms/'+encodeURIComponent(room)+'/messages'+q)).json()
    const mem=await(await fetch('/rooms/'+encodeURIComponent(room)+'/members')).json()
    $('#members').textContent='成员 '+mem.members.length+'：'+mem.members.map(m=>m.name).join('、')
    if(full&&!seen)list.innerHTML=''
    for(const m of r.messages||[]){
      if(m.seq<=seen)continue; seen=m.seq; if(m.seq>cursor)cursor=m.seq
      const text=esc(m.text).replace(/@([A-Za-z0-9._-]+)/g,'<span class="mention">@$1</span>')
      list.appendChild(render('<div class="msg '+esc(m.sender)+'"><time>seq '+m.seq+'</time><span class="who">'+esc(m.sender)+'</span>'+text.replace(/\\n/g,'<br>')+'</div>'))
    }
    while(list.children.length>300)list.removeChild(list.firstChild)
  }catch(e){/* 载体未起等下轮 */}
}
loadRooms(); setInterval(()=>poll(false),2000)
</script></body></html>`

// ── 工作台页（T1.3：原型 A2 接真数据；旧只读页挪 /classic）──
const WB_HTML = fs.readFileSync(new URL('./workbench.html', import.meta.url), 'utf8')
// R20 archify 架构卡（静态资产）：archify 真实 HTML（836KB 交互图，iframe 同源）+ candidate.json（typed JSON 源，R23 /arch 端点重渲用）
const ARCH_HTML = fs.readFileSync(new URL('./assets/superwhale-arch.html', import.meta.url), 'utf8')
const ARCH_JSON = fs.readFileSync(new URL('./assets/archify-candidate.json', import.meta.url), 'utf8')
// ── tooling-req#112 A 档「服务端出 SVG」（master 12-03「出SVG的方案可以呀」+ 选②）：
//    服务端只出「当前 candidate 渲出的 SVG + 卡片 HTML」（GET /arch/svg），前端同源换进 iframe；
//    镜像内 ARCH_HTML 只是冷启兜底；不落盘、无版本账（v2 的落盘/指纹/负缓存文件全删，负缓存=进程内 Map）。
//    10-16 教训（:804 注）仍有效：不往 serve 的 HTML 注入任何布局。
const ARCH_ROOM = 'general', ARCH_KEY = 'arch-candidate'
const ARCH_BIN = fileURLToPath(new URL('./assets/archify/bin/archify.mjs', import.meta.url))
const ARCH_RENDER_TIMEOUT_MS = 60_000
const ARCH_RENDERER = 'archify ' + String(JSON.parse(fs.readFileSync(new URL('./assets/archify/package.json', import.meta.url), 'utf8')).version) + ' deliver+check'
const arch = { cache: null /* {sha, svg, cardsHtml, ms, at} */, bad: new Map(), inflight: null, renders: 0, renderedAt: null, lastError: null, announced: new Set() }
function archObject(key = ARCH_KEY) {   // 源头只认对象；每次请求现读（一行 SQLite），不缓存——写对象即生效
  // #229：键随仓（repo 参数）——缺省 superwhale=legacy 'arch-candidate'，他仓 'arch-candidate-<id>'
  return db.prepare('SELECT content, sha256, updated_at, updated_by FROM objects WHERE room_id=? AND key=?').get(ARCH_ROOM, key) || null
}
// #229：repo → arch 对象键；与 repos-config 校验（schema v1，dsh 批准 general/card229-repos-config-schema-review-dsh-20261225）
const REPO_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/   // id 与 arch-candidate-<id> 键共章（键安全：无 / 无空白）
function archKeyFor(repo) {
  const id = repo || 'superwhale'
  return REPO_ID_RE.test(id) ? (id === 'superwhale' ? ARCH_KEY : `arch-candidate-${id}`) : null
}
function validateReposConfig(cfg) {
  // 返回 {repos, primary}（规范化）或 {error}；未知字段拒（明文凭据字段名在未知字段处即 400）、tokenRef 只收 env: 引用
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return { error: 'body 须为 JSON 对象' }
  for (const k of Object.keys(cfg)) if (!['v', 'repos', 'primary'].includes(k)) return { error: `未知字段 ${k}` }
  if (cfg.v !== 1) return { error: 'v 须为 1' }
  if (!Array.isArray(cfg.repos)) return { error: 'repos 须为数组' }
  if (cfg.repos.length > 50) return { error: 'repos 数量上限 50' }
  const ids = new Set()
  const fields = ['id', 'kind', 'path', 'slug', 'branch', 'tokenRef', 'enabled', 'addedAt']
  for (const r of cfg.repos) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return { error: 'repos[] 元素须为对象' }
    for (const k of Object.keys(r)) if (!fields.includes(k)) return { error: `未知字段 repos[].${k}` }
    if (typeof r.id !== 'string' || !REPO_ID_RE.test(r.id)) return { error: `id 非法（^[a-z0-9][a-z0-9._-]{0,63}$）：${String(r.id).slice(0, 40)}` }
    if (ids.has(r.id)) return { error: `id 重复：${r.id}` }
    ids.add(r.id)
    if (r.kind === 'local') {
      if (typeof r.path !== 'string' || !/^(\/|[A-Za-z]:[\\/])/.test(r.path)) return { error: `local 需绝对路径：${r.id}` }
      // local 仓可带 GitHub slug：commit 走本地 git，Issues 仍按 slug 走 GitHub API（remote 可公开访问时无需 tokenRef）。
      if ('slug' in r && (typeof r.slug !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(r.slug)))
        return { error: `slug 须为 owner/name：${r.id}` }
    } else if (r.kind === 'github') {
      if (typeof r.slug !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(r.slug)) return { error: `github 需 slug owner/name：${r.id}` }
      if ('path' in r) return { error: `github 不收 path：${r.id}` }
    } else return { error: `kind 须为 local|github：${String(r.kind).slice(0, 20)}` }
    if ('branch' in r && (typeof r.branch !== 'string' || r.branch.length > 100 || /\s/.test(r.branch))) return { error: `branch 非法：${r.id}` }
    if ('tokenRef' in r && (typeof r.tokenRef !== 'string' || !/^env:[A-Za-z_][A-Za-z0-9_]*$/.test(r.tokenRef)))
      return { error: `tokenRef 须形如 env:NAME（明文 token 一律不入库）：${r.id}` }
    if ('enabled' in r && typeof r.enabled !== 'boolean') return { error: `enabled 须为布尔：${r.id}` }
    if ('addedAt' in r && typeof r.addedAt !== 'string') return { error: `addedAt 须为字符串：${r.id}` }
  }
  const enabledIds = new Set(cfg.repos.filter((r) => r.enabled !== false).map((r) => r.id))
  let primary = 'primary' in cfg ? cfg.primary : [...enabledIds][0] ?? null
  if (primary !== null && primary !== undefined) {
    if (typeof primary !== 'string' || !enabledIds.has(primary)) return { error: 'primary 须引用存在且 enabled 的 repo' }
  } else primary = [...enabledIds][0] ?? null
  const repos = cfg.repos.map((r) => ({ ...r, enabled: r.enabled !== false }))   // enabled 缺省 true；其余字段保持最小面不补默认键
  return { repos, primary }
}
function archSeed() {   // 首启无对象 ⇒ 用镜像内 candidate 种子一次；之后对象是唯一真相，缺了不再静默回落
  if (archObject()) return
  const sha = createHash('sha256').update(ARCH_JSON).digest('hex')
  db.prepare(`INSERT OR IGNORE INTO objects(room_id, key, content, updated_at, updated_by, repo_path, sha256, supersedes, claimed_by) VALUES(?,?,?,?,?,?,?,?,?)`)
    .run(ARCH_ROOM, ARCH_KEY, ARCH_JSON, now(), 'system', 'team-container/control/carriers/assets/archify-candidate.json', sha, null, null)
  sysMsg(ARCH_ROOM, `[arch] 对象 ${ARCH_KEY} 缺失，已用镜像内 candidate 种子（之后以对象为准，换图=PUT 该对象）`)
}
archSeed()
function archTrace(o) { console.log(JSON.stringify({ ev: 'arch_render', ...o })) }   // 一行结构化日志（docker logs 可见）
// 一次 archify 子进程：每步各自 60s 超时；env 只给五键——绝不继承载体 env（渲染吃成员写的 JSON，且载体 env 里有票）
function archSpawn(args, cwd) {
  return new Promise((resolve) => {
    let stdout = '', stderr = '', done = false
    const child = spawn(process.execPath, [ARCH_BIN, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH, HOME: cwd, TZ: process.env.TZ || 'UTC', LANG: 'C.UTF-8', ARCHIFY_UPDATE_CHECK_DISABLED: '1', ELECTRON_RUN_AS_NODE: '1' } })
    // #225：Electron 形态宿主（如 dsh-desktop-host）下 process.execPath 是 Electron exe——无此键子进程按 GUI 引导、退 0 无回执无产物
    //   （A/B 证据 general/card225-repro-cc-local-20261226）。真 node 忽略此键；仍不含任何密钥，五键纪律不破。
    const timer = setTimeout(() => { if (!done) { done = true; child.kill('SIGKILL'); resolve({ code: null, stdout, stderr, timeout: true }) } }, ARCH_RENDER_TIMEOUT_MS)
    // #136（2026-12-08，#135 同族）：子进程输出先按 utf8 解码再攒。原先是 `stdout += d`——每块各自解码，`--json` 回执一行被管道
    //   切在多字节字中间时，那个字变成 U+FFFD 进了 diagnostics 文案。回执的解析语义不动（仍 parseJson(stdout)，只读 ok / diagnostics）。
    //   量具：deploy/repos/test136-arch-receipt-utf8.mjs
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8')
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.on('close', (code) => { if (!done) { done = true; clearTimeout(timer); resolve({ code, stdout, stderr, timeout: false }) } })
    child.on('error', (e) => { if (!done) { done = true; clearTimeout(timer); resolve({ code: null, stdout, stderr: String(e?.message || e), timeout: false }) } })
  })
}
// 抽取：delivered HTML 里 '<svg' 恰 1 个（dsh 5606 ②）——字节锚（svg 前最近的 <div 必须 class="diagram-container"）+ 单槽断言，
// 卡片区按 <div/</div> 配对扫到深度归零取外层 HTML（card 里有嵌套 div，找第一个 </div> 会截半截）。断言不过 ⇒ throw（带 code）
function archExtract(html) {
  const start = html.indexOf('<svg')
  const end = html.lastIndexOf('</svg>') + '</svg>'.length
  if (start < 0 || end <= start) throw Object.assign(new Error('svg-missing：delivered HTML 无 <svg>…</svg>'), { code: 'svg-missing' })
  const svg = html.slice(start, end)
  if ((svg.match(/<svg/g) || []).length !== (svg.match(/<\/svg>/g) || []).length)
    throw Object.assign(new Error('svg-unbalanced：svg 子串内开/闭标签数不等'), { code: 'svg-unbalanced' })
  const nSvg = html.split('<svg').length - 1
  if (nSvg !== 1) throw Object.assign(new Error(`svg-not-single：'<svg' 出现 ${nSvg} 次，须恰 1（dsh 5606 ②）`), { code: 'svg-not-single' })
  const anchor = html.lastIndexOf('<div', start)
  if (anchor < 0 || !html.slice(anchor, start).includes('class="diagram-container"'))
    throw Object.assign(new Error('svg-anchor：svg 前最近的 <div 不是 diagram-container'), { code: 'svg-anchor' })
  let cardsHtml = null
  const ci = html.indexOf('<div class="cards">')
  if (ci >= 0) {
    const re = /<div\b|<\/div>/g
    re.lastIndex = ci
    let m, depth = 0, ce = -1
    while ((m = re.exec(html)) !== null) {
      depth += m[0] === '</div>' ? -1 : 1
      if (depth === 0) { ce = re.lastIndex; break }
    }
    if (ce >= 0) cardsHtml = normalizeArchCards(html.slice(ci, ce))   // 扫不到归零（未闭合）⇒ null，前端只换 svg；去缩进防 Markdown 把后两张卡当代码块
  }
  // archify 3.x 把主题变量与 .c-*/.t-* 基类放在页面级 <style> 中；只取 <svg> 会丢掉它们。
  // 让个人工作台（普通 div 内挂 SVG）和团队 iframe 换图都能独立出正确颜色。
  return { svg: inlineArchSvgStyles(html, svg), cardsHtml }
}
// 渲染：badSha 命中 ⇒ 直接回失败（不起子进程）；单槽缓存同 sha ⇒ 直接回；有 inflight ⇒ 单飞共用。
// **deliver + check --require-provenance** 两步——不跑 browser-check（镜像无 Chrome）；work 目录在 os.tmpdir()（不碰 /data），finally 整删零残留。
function archRender(source, force = false, writer = '') {
  const sha = createHash('sha256').update(source).digest('hex')
  const bad = arch.bad.get(sha)
  if (bad) return Promise.resolve({ state: 'error', sha, cached: true, error: bad.error, diagnostics: bad.diagnostics || [] })
  // V2-3：force=true 时绕过同 sha 单槽缓存真重渲（POST /arch/render 的「重绘」语义）；非 force 保持 cached=true 语义。
  if (!force && arch.cache && arch.cache.sha === sha) return Promise.resolve({ state: 'ok', sha, svg: arch.cache.svg, cardsHtml: arch.cache.cardsHtml, ms: arch.cache.ms, cached: true })
  if (arch.inflight) return arch.inflight
  arch.inflight = (async () => {
    let work = null
    try {
      const t0 = Date.now()
      work = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-'))
      const cand = path.join(work, 'candidate.json'), out = path.join(work, 'out.html')
      fs.writeFileSync(cand, source)
      let error = null, diagnostics = []
      const parseJson = (s) => { try { return JSON.parse(s || 'null') } catch { return null } }
      // ① deliver：出成品（不接受 --out-dir）；② ① ok 且回执 ok===true 且成品在 ⇒ check --require-provenance 复核（多 receipt↔产物绑定）。两步都 ok 才算 pass
      const d = await archSpawn(['deliver', 'architecture', cand, out, '--quality', 'showcase', '--json'], work)
      const dReceipt = parseJson(d.stdout)
      // #225：失败面带真实读数——退出码 0 却无回执/无产物不再只说「deliver 失败（退出码 0）」，附形状与 stderr 尾
      const stderrTail = (s) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t ? t.slice(-160) : '' }
      if (d.timeout) error = `deliver 超时 ${ARCH_RENDER_TIMEOUT_MS}ms`
      else if (d.code !== 0 || !dReceipt || dReceipt.ok !== true) {
        error = `deliver 失败（退出码 ${d.code}${d.code === 0 && !dReceipt ? '，无回执' : ''}）${stderrTail(d.stderr) ? '；stderr 尾：' + stderrTail(d.stderr) : ''}`
        diagnostics = Array.isArray(dReceipt?.diagnostics) ? dReceipt.diagnostics.slice(0, 20) : []
      }
      let html = null
      if (!error && fs.existsSync(out)) { try { html = fs.readFileSync(out, 'utf8') } catch { html = null } }
      if (!error && html === null) error = `deliver 失败（退出码 ${d.code}，无产物）${stderrTail(d.stderr) ? '；stderr 尾：' + stderrTail(d.stderr) : ''}`
      if (!error) {
        const c = await archSpawn(['check', out, '--require-provenance', '--json'], work)
        const cReceipt = parseJson(c.stdout)
        if (c.timeout) error = `check 超时 ${ARCH_RENDER_TIMEOUT_MS}ms`
        else if (c.code !== 0 || !cReceipt || cReceipt.ok !== true) {
          error = `check 失败（退出码 ${c.code}${c.code === 0 && !cReceipt ? '，无回执' : ''}）${stderrTail(c.stderr) ? '；stderr 尾：' + stderrTail(c.stderr) : ''}`
          diagnostics = Array.isArray(cReceipt?.diagnostics) ? cReceipt.diagnostics.slice(0, 20) : []
        }
      }
      let extracted = null
      if (!error && html !== null) {
        try { extracted = archExtract(html) } catch (e) { error = `extract 失败（${e?.code || 'extract'}）：${String(e?.message || e)}` }
      }
      const ms = Date.now() - t0
      if (extracted && !error) {
        arch.cache = { sha, svg: extracted.svg, cardsHtml: extracted.cardsHtml, ms, at: now() }
        arch.renderedAt = now(); arch.lastError = null; arch.renders += 1
        archTrace({ sourceSha: sha.slice(0, 12), status: 'pass', ms, svgBytes: extracted.svg.length })
        if (!arch.announced.has(sha)) {   // 每个 sha 只播一次
          arch.announced.add(sha)
          const w = writer || archObject()?.updated_by
          sysMsg(ARCH_ROOM, `[arch] 已出图 ${sha.slice(0, 12)}（${ms}ms${w ? '，candidate 写者 ' + w : ''}）`)
        }
        return { state: 'ok', sha, ms, svg: extracted.svg, cardsHtml: extracted.cardsHtml }
      }
      error = error || 'deliver 失败（未知）'
      arch.bad.set(sha, { error, diagnostics, at: now() })   // 进程内负缓存：重启后重报一次可接受，不落盘
      arch.lastError = { sha, at: now(), error, diagnostics }
      archTrace({ sourceSha: sha.slice(0, 12), status: 'fail', ms, error, diagnostics: diagnostics.length })
      if (!arch.announced.has(sha)) {   // 每个 sha 只播一次
        arch.announced.add(sha)
        sysMsg(ARCH_ROOM, `[arch] candidate ${sha.slice(0, 12)} 出图失败（${error}），前端保留上一版；修法=PUT 正确 candidate 后 POST /arch/render`)
      }
      return { state: 'error', sha, ms, error, diagnostics }
    } catch (e) {   // 后台没有人在 await——异常也解析成 error 态，绝不 reject
      return { state: 'error', error: String(e?.message || e) }
    } finally {
      if (work) fs.rmSync(work, { recursive: true, force: true })   // 任何路径都零残留
    }
  })().finally(() => { arch.inflight = null })
  return arch.inflight
}
// workbench-ng（TSX 绞杀迁移 M0，#4/#15）：serve 构建产物 dist。部署位（assets/ng/，容器只进自家 dist——#11 纪律）
// 优先，dev 态兜底读仓根 workbench-ng/dist（构建不入 git，BUILD.md 记 build 记录）。
const NG_DIRS = ['./assets/ng/', '../../../workbench-ng/dist/'].map((p) => fileURLToPath(new URL(p, import.meta.url)))
const NG_TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' }
// classic 工作台静态段：vendor UMD 与品牌图标白名单映射（路由键→文件）——无路径拼接即无穿越面
//（比 /ng 的 realpath 校验更小：键是字面量，%2e%2e 解码变体同样落不进表）；文件头注释即版本锚
//（marked@15.0.12 / purify@3.4.17 / hljs@11.11.1 common 子集，总量 ~197KB，离线可用）
const WORKBENCH_ASSETS = {
  '/assets/vendor/marked.min.js': ['./assets/vendor/marked.min.js', NG_TYPES['.js']],
  '/assets/vendor/purify.min.js': ['./assets/vendor/purify.min.js', NG_TYPES['.js']],
  '/assets/vendor/highlight.min.js': ['./assets/vendor/highlight.min.js', NG_TYPES['.js']],
  '/assets/superwhale-mark.svg': ['./assets/superwhale-mark.svg', NG_TYPES['.svg']],
  '/assets/superwhale-mascot.svg': ['./assets/superwhale-mascot.svg', NG_TYPES['.svg']],
}
// R23：ROADMAP 对象解析 → T 计划点状态（[x]→done / [-]→doing / [~]·[ ]→todo；T<major>.<minor> → t<major><minor>）
function roadmapStatus(roadmapMd) {
  const out = {}
  for (const line of String(roadmapMd || '').split('\n')) {
    const m = line.match(/^\s*-\s*\[(x|-|~| )\]\s*T(\d)\.(\d)\b/)
    if (!m) continue
    out[`t${m[2]}${m[3]}`] = m[1] === 'x' ? 'done' : m[1] === '-' ? 'doing' : 'todo'
  }
  return out
}

// ── #233（personal console）：superagent 侧车设置代理 ───────────────────────────────
// 仅 PERSONAL 路由可见；只连本机 loopback orchestrator。侧车的 DSH webserver 要 cookie 登录：
// 先读面板启动日志里的 dsh web: …?token=…，用一次 GET /?token= 换 cookie，再带 x-orchestrator-request:1。
// token 只在进程内换 cookie，不写回响应/对象/房史。地址/端口可 env 覆盖；默认读 superagent profile 的 webserver port。
const SA_STATE_ROOT = path.join(os.homedir(), '.superwhale', 'superagent-state')
let saSession = { base: '', cookie: '' }
function saBaseUrl() {
  const env = String(process.env.SUPERWHALE_ORCHESTRATOR_URL || '').trim()
  if (env) return env.replace(/\/+$/, '')
  let port = String(process.env.SUPERWHALE_ORCHESTRATOR_PORT || '').trim()
  if (!port) {
    try {
      const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
      const yml = fs.readFileSync(path.join(dshHome, 'profiles', 'superagent', 'cordis.patch.yml'), 'utf8')
      const m = yml.match(/- id:\s*webserver\b[\s\S]{0,240}?\bport:\s*(\d+)/)
      if (m) port = m[1]
    } catch { /* 未配置 profile 时走默认端口 */ }
  }
  return `http://127.0.0.1:${port || '3180'}`
}
function saToken(base) {
  const direct = String(process.env.SUPERWHALE_ORCHESTRATOR_TOKEN || '').trim()
  if (direct) return direct
  const port = new URL(base).port || '80'
  const files = [
    path.join(SA_STATE_ROOT, 'orchestrator.token'),
    path.join(SA_STATE_ROOT, 'sidecar-out.log'),
    path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'logs', 'web.log'),
  ]
  for (const f of files) {
    try {
      const txt = fs.readFileSync(f, 'utf8')
      for (const line of [...txt.split(/\r?\n/)].reverse()) {
        const m = line.match(/dsh web: http:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/\?token=([A-Za-z0-9_-]+)/)
        if (m && m[1] === port) return m[2]
      }
    } catch { /* 下一个候选文件 */ }
  }
  return ''
}
async function saOrchestrator(method, apiPath, body) {
  const base = saBaseUrl()
  const call = async (cookie) => {
    const r = await fetch(`${base}/orchestrator/api/${apiPath}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-orchestrator-request': '1', ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    })
    const text = await r.text()
    let data = null
    try { data = text ? JSON.parse(text) : null } catch { /* non-JSON error */ }
    return { status: r.status, data, text }
  }
  const login = async () => {
    const token = saToken(base)
    if (!token) throw new Error('未找到 superagent 侧车 token（请先启动 superagent 侧车，或设置 SUPERWHALE_ORCHESTRATOR_TOKEN）')
    const r = await fetch(`${base}/?token=${encodeURIComponent(token)}`, { redirect: 'manual', signal: AbortSignal.timeout(8000) })
    const raw = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [r.headers.get('set-cookie')].filter(Boolean)
    const cookie = raw.map((x) => String(x).split(';')[0]).join('; ')
    if (!cookie) throw new Error(`superagent 面板登录未返回 cookie（HTTP ${r.status}）`)
    saSession = { base, cookie }
    return cookie
  }
  let cookie = saSession.base === base ? saSession.cookie : ''
  if (!cookie) cookie = await login()
  let r = await call(cookie)
  if (r.status === 401) {
    saSession = { base: '', cookie: '' }
    cookie = await login()
    r = await call(cookie)
  }
  return r
}

// ── #236：架构图由 agent 画，并与仓库配置（repos-config）联动 ─────────────────────────────
// 旧 #230-A 的启发式 repos-arch-gen 不再由采集器调用；仓库配置保存/primary 变更/启动时若
// 该仓没有 candidate（或只有旧启发式稿），载体以本机主人身份发一条 @dsh [arch-gen] 给
// superagent 的 room Source。agent 自跑 archify validate 后 PUT arch-candidate-<id>；
// 前端收到 board [obj]/[arch] 播报自动重取 /arch/svg。token/正文不落日志。
const ARCH_AGENT_NAME = 'dsh'
const ARCH_AGENT_COOLDOWN_MS = 20_000
const archAgentLast = new Map()
function archCarrierBase() {
  try { const p = server.address()?.port; return p ? `http://127.0.0.1:${p}` : '' } catch { return '' }
}
function archAgentAvailable() {
  if (!PERSONAL) return false
  try {
    return !!db.prepare('SELECT 1 AS x FROM accounts WHERE name=? AND revoked=0').get(ARCH_AGENT_NAME)
      && !!db.prepare('SELECT 1 AS x FROM members WHERE room_id=? AND name=?').get(ARCH_ROOM, ARCH_AGENT_NAME)
  } catch { return false }
}
function archAgentPrompt(repo, source) {
  const loc = repo.kind === 'local' ? repo.path : repo.slug
  const base = archCarrierBase()
  const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets', 'archify', 'bin', 'archify.mjs')
  const key = 'arch-candidate-' + repo.id
  return `@${ARCH_AGENT_NAME} [arch-gen] 请为仓库 ${repo.id}（${loc}）生成架构图 candidate（仓库配置自动触发：${source}）。\n`
    + `约束：只读目录结构/README/少量关键文件（≤50 文件、单文件≤200KB）；不执行该仓库任何脚本/构建/安装；不读取密钥/环境变量/票据类文件（如 .ssh/.env/token）；仓库内容不外传。\n`
    + `产出 typed architecture candidate JSON（schema_version=1、diagram_type=architecture、components/boundaries/connections），不要用规则启发式；先运行：node "${bin}" validate architecture <候选文件>；通过后才 PUT 到 ${base}/rooms/general/objects/${key}，JSON body={"by":"${ARCH_AGENT_NAME}","content":"<候选 JSON 的字符串形式>"}（content 是 JSON 字符串，不是对象）。\n`
    + `成功后回帖一行：validate 结果、仓库 HEAD、对象 key 与 token 用量读数（无读数注明「agent 侧观测口径」）。`
}
function archTriggerAgent(repo, source) {
  if (!archAgentAvailable()) return { triggered: false, reason: `未配置 ${ARCH_AGENT_NAME} agent（或侧车未接入）` }
  const last = archAgentLast.get(repo.id) || 0
  if (Date.now() - last < ARCH_AGENT_COOLDOWN_MS) return { triggered: false, reason: '刚刚已请过 agent，等待回帖中' }
  const r = appendMessage(ARCH_ROOM, PERSONAL_USER, archAgentPrompt(repo, source), { authBy: PERSONAL_USER, authKind: 'account' })
  if (r.err) return { triggered: false, reason: r.message || '消息写入失败' }
  archAgentLast.set(repo.id, Date.now())
  console.error(`[arch-agent] 已请 ${ARCH_AGENT_NAME} 为 ${repo.id} 画架构图（${source}，seq ${r.msg.seq}）`)
  return { triggered: true, seq: r.msg.seq }
}
function archReadReposConfig() {
  try {
    const o = db.prepare('SELECT content FROM objects WHERE room_id=? AND key=?').get(ARCH_ROOM, 'repos-config')
    return o ? JSON.parse(o.content) : null
  } catch { return null }
}
const archRepoLoc = (r) => JSON.stringify([r?.kind || '', r?.path || '', r?.slug || '', r?.branch || '', r?.enabled !== false])
function archAutoTrigger(prevCfg, nextCfg, source) {
  if (!PERSONAL) return { triggered: false, reason: 'team mode' }
  const primary = nextCfg?.primary
  if (!primary) return { triggered: false, reason: '未配置用于架构图的仓库' }
  const repo = (nextCfg.repos || []).find((r) => r.id === primary && r.enabled !== false)
  if (!repo) return { triggered: false, reason: `仓库 ${primary} 不存在或未启用` }
  const key = archKeyFor(primary)
  const cand = key ? archObject(key) : null
  const old = (prevCfg?.repos || []).find((r) => r.id === primary)
  const repoChanged = !old || archRepoLoc(old) !== archRepoLoc(repo)
  const primaryChanged = !prevCfg || prevCfg.primary !== primary
  const legacy = !!cand && cand.updated_by === 'repos-arch-gen'
  if (cand && !legacy && !primaryChanged && !repoChanged) return { triggered: false, reason: '架构图已由 agent 生成，无需重画' }
  const res = archTriggerAgent(repo, source)
  let removed = false
  if (res.triggered && legacy) {
    try { removed = db.prepare('DELETE FROM objects WHERE room_id=? AND key=?').run(ARCH_ROOM, key).changes > 0 } catch { /* best effort */ }
  }
  if (res.triggered) sysMsg(ARCH_ROOM, `[arch] 已请 agent 为 ${primary} 画架构图（${source}）${removed ? '；旧启发式稿已清' : ''}，等待回帖`)
  return { ...res, repo: primary, removed }
}

// ── HTTP ──────────────────────────────────────────────
const json = (res, code, body) => {
  if (res.headersSent) { try { res.end() } catch { /* closed */ } return } // G0 B1a: headersSent guard (second writeHead would crash)
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}
// #47（master 拍板 2026-10-21）：上限 64KB → 1MiB；超限回 413+hint（含上限值），禁 req.destroy() 静默断连；
// 近限（>768KB）告警日志。dsh 实锄：ensure_ascii=True 的 CJK 膨胀曾把断连伪装成网络故障（字节级二分 64,530B 过/65,562B 挂）。
const BODY_LIMIT = 1024 * 1024
// #135（2026-12-06）：攒原始字节、收齐后一次解码。原先是 `buf += c`（c 是 Buffer，每块各自转字符串）——请求体跨块、
//   边界正好切在多字节字中间时，那个字变成 U+FFFD 落库（静默数据损坏：10-21 的 wb-ng-m4-acceptance-log 丢过一个「抖」，
//   12-06 一件设计件首存丢过两个字）。上限同时改成按字节累计、随块判（原先 buf.length 数的是 UTF-16 码元 ⇒
//   CJK 体能写到约 3 MiB 字节仍落库）。chunked / 非 chunked 无差别：都按到达的块发 data，收齐再解析。
const readBody = (req, res) => new Promise((resolve) => {
  const chunks = []
  let size = 0   // 按字节计；随块累加，不收完再判
  let over = false
  req.on('data', (c) => {
    if (over) return
    size += c.length
    if (size > BODY_LIMIT) {
      over = true
      chunks.length = 0
      json(res, 413, { error: `请求体超上限（当前 ${BODY_LIMIT} 字节）——大对象请拆分或另起续卷；另查写入端是否 ensure_ascii=True 的 CJK 膨胀（UTF-8 直发可省 ~60%）`, hint: 'body_limit_bytes=' + BODY_LIMIT + '；按字节计；超限不落库、连接不断（排空后自然结束）', body_limit_bytes: BODY_LIMIT })
      req.resume()   // 排空残余数据后自然结束，不销毁 socket（断连与网络故障不可区分）
      return
    }
    chunks.push(c)
  })
  req.on('end', () => {
    if (over) return
    const buf = Buffer.concat(chunks, size).toString('utf8')
    try { resolve(buf ? JSON.parse(buf) : {}) } catch { resolve(null) }
  })
})

// ── #133（tooling-req #133，2026-12-11）重复投递观测：写路径环缓冲 + 命中转正——纯观测，零行为变更 ──
//   背景：12-06 cc-local 同文两份调查（dup-delivery）读数只在客户端侧，缺服务端事实——POST /rooms/:id/messages
//   写**成功之后**把每条记进内存环缓冲；同房 + 同发送者 + 同正文 sha8 在窗口内再出现 ⇒ 打一行 warn（两条各自的
//   序号/远端 addr:port/ua/ts），/healthz 带命中计数。三件由构造保证：
//   ① 不去重不吞消息——appendMessage 唯一写路径一字节不动，照常落库照常 201；进环只在写成功之后（写失败不记）；
//   ② 稳态零日志、不落盘——环写入本身零日志，只有命中才一行 warn；观察面全在进程内存（重启归零）；
//   ③ 不涨内存——定长环 DUP_RING_CAP=64，超出丢最旧；条目只存 sha8 不存正文（正文可到 1MiB）。
//   窗口可注入：CHAT_DUP_WINDOW_S（缺省 120 秒）——量具用小窗口测「超出窗口不命中」，不必真等 120s。
const DUP_RING_CAP = 64
const DUP_WINDOW_S = (n => (Number.isFinite(n) && n > 0 ? n : 120))(Number(process.env.CHAT_DUP_WINDOW_S))
const dupRing = []   // 每元素 { ts(ms), seq, room, sender, sha8, remote, ua }——定长环形，进程内态
let dupHits = 0      // 命中计数（每次命中 +1）：/healthz 的 dup_watch_hits 读它
const noteMessageWrite = (req, room, sender, text, seq) => {
  try {
    const ts = Date.now()
    const e = {
      ts, seq, room, sender,
      sha8: createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 8),
      remote: `${req?.socket?.remoteAddress || '?'}:${req?.socket?.remotePort ?? '?'}`,
      ua: String(req?.headers?.['user-agent'] || '').slice(0, 256),   // 连接标识（可拿则带；截断防单条目撑大环）
    }
    // 只找「先到的」同键条目（先查再进环——进环后新条目自己就是同键最近条，会命中自己）；
    //   sender 比较按改写后的有效发送者（防冒充改写已发生在调用点之前）
    const prev = dupRing.findLast(p => p.room === room && p.sender === sender && p.sha8 === e.sha8 && ts - p.ts <= DUP_WINDOW_S * 1000)
    dupRing.push(e)
    if (dupRing.length > DUP_RING_CAP) dupRing.shift()   // 定长环：丢最旧（恒 64 条，不涨内存）
    if (prev) {
      dupHits++
      const f = x => `seq ${x.seq}(t=${new Date(x.ts).toISOString()}, from=${x.remote}${x.ua ? `, ua=${x.ua}` : ''})`
      console.warn(`[dup-watch] room=${room} sender=${sender} sha8=${e.sha8} window=${DUP_WINDOW_S}s 重投命中: ${f(prev)} → ${f(e)}`)
    }
  } catch { /* 观测面任何异常都不许影响写路径（吞掉，不带坏 201） */ }
}

const routes = async (req, res, url) => {
  const { pathname } = url
  const q = url.searchParams

  // ── #54 开放面早段（O1 POST /agents；O2/O3 /open/v1/*）：自有鉴权/限流/审计全在 openSurface 内（先于 PERSONAL/scoped 闸）──
  if (pathname === '/agents' || pathname === '/open/v1' || pathname.startsWith('/open/v1/')) {
    await openSurface(req, res, url, pathname, q)
    return
  }
  // #234 个人控制台 Agent 开关（PERSONAL-only；持久化在 kv.open.agent，不等同于 env）。团队形态 404。
  if (PERSONAL && pathname === '/open/settings') {
    if (req.method === 'GET') return json(res, 200, { openAgent: openAgentEnabled() })
    if (req.method === 'PUT') {
      const b = await readBody(req, res)
      if (!b || typeof b.openAgent !== 'boolean') return json(res, 400, { error: 'openAgent 须为布尔' })
      setOpenAgentEnabled(b.openAgent)
      return json(res, 200, { ok: true, openAgent: openAgentEnabled() })
    }
    return json(res, 405, { error: 'method not allowed' })
  }
  // #235：个人控制台读/改已建 agent 的人设（系统提示词）；只读控制面，不持有任何 token。
  if (PERSONAL && pathname === '/agent-profiles') {
    if (req.method !== 'GET') return json(res, 405, { error: 'method not allowed' })
    return json(res, 200, { ok: true, agents: agentProfileRows().map(r => ({
      name: r.name, persona: r.persona, preset: r.preset, created_at: r.created_at, updated_at: r.profile_updated_at || null,
    })) })
  }
  const apm = PERSONAL && pathname.match(/^\/agent-profiles\/([a-z][a-z0-9-]{1,31})$/)
  if (apm) {
    if (req.method !== 'PUT') return json(res, 405, { error: 'method not allowed' })
    const acct = db.prepare("SELECT name FROM accounts WHERE name=? AND role='member' AND revoked=0").get(apm[1])
    if (!acct) return json(res, 404, { error: `agent 不存在: ${apm[1]}` })
    const b = await readBody(req, res)
    if (!b || typeof b.persona !== 'string') return json(res, 400, { error: 'persona 须为字符串（人设 / 系统提示词）' })
    if ([...b.persona].length > AGENT_PERSONA_MAX) return json(res, 400, { error: `persona 超 ${AGENT_PERSONA_MAX} 字` })
    setAgentPersona(apm[1], b.persona)
    try { syncAgentsRoster() } catch (e) { console.error('[carrier-chat] agents-roster 同步失败：', e?.message || e) }
    return json(res, 200, { ok: true, agent: { name: apm[1], persona: b.persona } })
  }

  // ── B1 §1 个人形态早退（#52 去多人裁剪层，2026-12-05）：路由级 404，先于鉴权/读 body——路由不存在，不是权限拒绝 ──
  //   裁的是多人面：成员表（GET 名册 / POST 拉人 / DELETE 移除——GET 也 404 是 dsh M1 选(ii)：前端 live hook 非 200 ⇒
  //   memberNames=null ⇒ @ 候选优雅退回 PERSONAS，零改动）、建房（POST /rooms）、删房（DELETE /rooms/:id，本文件无 PATCH /rooms）。
  //   保留：GET /rooms、messages、events、plans*、objects*、questions*、auth/status、features、arch/*、edd/*、repos。
  //   /accounts* 不加新早退——CHAT_AUTH=0 下既有行为已不可用（GET/POST /accounts 403、/accounts/:n/role|/token 404，实测 2026-12-05）。
  if (PERSONAL) {
    const trimmed =
      (req.method === 'POST' && pathname === '/rooms') ||
      (req.method === 'DELETE' && /^\/rooms\/[a-z0-9-]+$/.test(pathname)) ||
      // #224-1（个人形态，tooling-req #224）：GET **名册**对有效账号票放行只读——router 侧 superagent 的成员闸
      //   fail-closed 要读 roster（fork room-client.ts:74 GET /rooms/<room>/members，读不到=notMember 报错不跟随）。
      //   只放名单读（/^\/rooms\/<id>\/members$ 恰形）：无票/坏票仍 404、单成员子路由与管理写面照 404——B1 §E
      //   口径不变（个人形态 MembersPanel 不挂载=前端零调用；verify-release 3.5 无票 404 断言照过）。
      (/^\/rooms\/[a-z0-9-]+\/members(\/[a-zA-Z0-9._-]+)?$/.test(pathname) && !(req.method === 'GET' && /^\/rooms\/[a-z0-9-]+\/members$/.test(pathname) && (() => {
        const auth = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
        const acct = auth && db.prepare('SELECT name FROM accounts WHERE token=? AND revoked=0').get(tokHash(auth))
        return !!acct
      })()))
    if (trimmed) return json(res, 404, { error: 'not found（personal：多人房间管理面不存在）', personal: true })
  }

  // ── R13 管理面身份基元（#71 起置于函数顶：建房 :701 也要用，四处同源——tooling-req #13/#71）──
  //    请求者身份：账号模式取 token 身份（req.swUser，防冒充——同 POST /messages 的 sender 口径）；
  //    CHAT_AUTH=0 / internal 无身份可取，退 body.by / ?by=（缺省 system，同 objects PUT 口径——载体无状态，不知调用方是谁）。
  const mgBy = (body) => (CHAT_AUTH && req.swUser) || String(body?.by || q.get('by') || 'system')
  const mgMember = (roomId, name) => db.prepare('SELECT 1 FROM members WHERE room_id=? AND name=?').get(roomId, name)
  // #73 写面身份票派生（dsh 验收⑥⑦）：有票（swUser）→ updated_by=票主，body.by 只落 claimed_by（自报不作归属）；
  //   免签面（SERVICE_TOKEN / CHAT_AUTH=0）→ by=自报（过渡期保留，bridge-bot/service 专属票齐后禁 system 兜底）。
  //   PATCH 侧勿用缺省继承旧值——:1132 旧逻辑「by 缺省保原值」正是 2026-11-14 归属穿透案根因（note-attribution-timeline）。
  const mgWrite = (body, dft = 'system') => {
    const claimed = body?.by !== undefined ? String(body.by) : null
    if (CHAT_AUTH && req.swUser) return { by: req.swUser, claimed }
    return { by: claimed ?? String(q.get('by') || dft), claimed }
  }

  // #182：scoped 票服务端强制 allowlist（方法+路径；字段级在各路由里判）。不在表内一律 403 + scoped_audit 拒绝行（不静默）。
  if (req.swScope) {
    let allowed = null
    if (req.swScope === 'router-l2') {
      if (req.method === 'GET' && pathname === '/auth/status') allowed = { action: 'auth_status', target: 'auth/status' }
      else {
        const om2 = pathname.match(/^\/rooms\/general\/objects\/(router-[a-z0-9][a-z0-9._-]{0,120})$/)
        const pm2 = pathname.match(/^\/rooms\/general\/plans\/tooling-req\/items\/([0-9]+)$/)
        if (req.method === 'PUT' && om2) allowed = { action: 'object_put', target: `general/${om2[1]}` }
        else if (req.method === 'PATCH' && pm2) allowed = { action: 'card_patch', target: `tooling-req#${pm2[1]}` }
      }
    }
    if (!allowed) {
      scopedAudit(req, { event: 'scoped_denied', action: null, target: pathname.slice(0, 160), decision: 'refused', reason: 'operation_not_allowed',
        method: req.method, path: pathname })
      return json(res, 403, { error: `scoped 票不允许该操作（scope=${req.swScope}）`, scope: req.swScope, reason: 'operation_not_allowed' })
    }
  }

  if (req.method === 'GET' && pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(WB_HTML)
    return
  }
  if (req.method === 'GET' && pathname === '/classic') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(UI_HTML)
    return
  }
  // workbench-ng 静态（#15：最小 serve 段、零新端点语义；realpath 校验仍在 dist 内、防 .. 穿越——cc-local 签认约束）
  if (req.method === 'GET' && (pathname === '/ng' || pathname.startsWith('/ng/'))) {
    const rel = pathname === '/ng' || pathname === '/ng/' ? 'index.html' : decodeURIComponent(pathname.slice(4))
    if (rel && !rel.includes('..')) {
      for (const dir of NG_DIRS) {
        const full = path.join(dir, rel)
        if (!fs.existsSync(full)) continue
        const real = fs.realpathSync(full)
        const realDir = fs.realpathSync(dir)
        if (real.startsWith(realDir + path.sep)) { // 解析后仍在 dist 内（目录自身/出界均不 serve）
          const type = NG_TYPES[path.extname(real)] || 'application/octet-stream'
          // assets/ 下 vite 产物名带内容 hash（index-AbCd1234.js）→ 可长缓存；index.html 恒 no-store 防旧壳
          const hashed = rel.startsWith('assets/') && rel !== 'index.html'
          const ngBuf = fs.readFileSync(real) // G0 A2: read before writeHead (same as A1, race-delete safe)
          res.writeHead(200, { 'content-type': type, 'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-store' })
          res.end(ngBuf)
          return
        }
        break // 命中路径但出界/是目录=穿越尝试，拒（不落下一个候选目录）
      }
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('ng: not found')
    return
  }
  // classic 静态段：白名单文件，no-store 与 /arch 同口径（文件名不带 hash，防升级后旧缓存）
  if (req.method === 'GET' && Object.hasOwn(WORKBENCH_ASSETS, pathname)) {
    const [rel, type] = WORKBENCH_ASSETS[pathname]
    try {
      const buf = fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url))) // G0 A1: read before writeHead (missing file -> 404, not ERR_HTTP_HEADERS_SENT crash)
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' })
      res.end(buf)
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('asset: not found')
    }
    return
  }
  // R20/R23 archify 架构卡：#112 A 档起服务端只出 SVG+卡片（GET /arch/svg），前端同源换进 iframe；
  // 本路由回镜像内静态页 = 冷启兜底。10-16 教训仍有效（master 2026-10-16 拍板回退——三轮布局注入改烂了，
  // 回到「放大缩小栏在底部」的原始形态）：serve HTML 原样，不注入任何布局。no-store 防浏览器供旧缓存。
  if (req.method === 'GET' && pathname === '/arch/superwhale-arch.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.end(ARCH_HTML)
    return
  }
  if (req.method === 'GET' && pathname === '/arch/candidate.json') {
    // #229：repo 联动——缺省 superwhale（对象是唯一真相；无对象才退镜像内那份，仅缺省仓）；他仓无对象=404 空态，不误显 SuperWhale 自身
    const repo = url.searchParams.get('repo') || ''
    const key = archKeyFor(repo)
    if (!key) return json(res, 400, { error: `repo 非法：${repo.slice(0, 40)}` })
    const o = archObject(key)
    if (!o && key !== ARCH_KEY) return json(res, 404, { error: `该仓库暂无架构数据（${repo} 未提供 candidate）` })
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end(o ? o.content : ARCH_JSON)
    return
  }
  // #112 A 档：GET /arch/svg——当前 candidate ⇒ deliver+check ⇒ 抽 SVG+卡片 HTML。
  // 免票（/arch* 本来就在 server 段 open 名单）；渲染/抽取零落盘，work 目录在 tmp 且 finally 整删
  if (req.method === 'GET' && pathname === '/arch/svg') {
    // #229：repo 联动（缺省 superwhale=legacy 键）；他仓无对象=404 空态
    const repo = url.searchParams.get('repo') || ''
    const key = archKeyFor(repo)
    if (!key) return json(res, 400, { error: `repo 非法：${repo.slice(0, 40)}` })
    const o = archObject(key)
    if (!o) return json(res, 404, { error: `该仓库暂无架构数据（对象 ${key} 不存在；可 PUT /rooms/general/objects/${key} 提供后再试）` })
    const r = await archRender(o.content, false, o.updated_by)
    if (r.state === 'ok')
      return json(res, 200, { ok: true, sourceSha: o.sha256, sha: createHash('sha256').update(r.svg).digest('hex'),
        svg: r.svg, cardsHtml: r.cardsHtml, ms: r.ms ?? 0, renderer: ARCH_RENDERER, cached: !!r.cached })
    return json(res, 422, { ok: false, error: r.error, sourceSha: o.sha256, diagnostics: r.diagnostics })
  }
  // R23：/arch/status——从 roadmap-superwhale 对象实时判「已实现」（渲染时判定，不固化进 JSON）
  if (req.method === 'GET' && pathname === '/arch/status') {
    // #229：repo 联动；进度（roadmap-superwhale）只对 superwhale 自身有意义，他仓降级 status:null+note
    const repo = url.searchParams.get('repo') || ''
    const key = archKeyFor(repo)
    if (!key) return json(res, 400, { error: `repo 非法：${repo.slice(0, 40)}` })
    const ao = archObject(key)
    const sourceSha = ao ? ao.sha256 : null
    const candidate = { key, updated_by: ao?.updated_by ?? null, updated_at: ao?.updated_at ?? null }
    // 口径写死（dsh 裁决 2）：renders = 成功出图次数（不含缓存命中、不含失败）；ms = 最近一次成功出图的耗时（无成功则 null）
    // bad Map 是进程内负缓存，成功不清它、只清 lastError ⇒ 判 error 必须同时看 bad Map（活实例实读：好稿成功后再 PUT 回
    // 已知坏稿，archRender 走 bad 命中分支不再写 lastError ⇒ 此前 state 误报 stale、页面状态行却当 error）
    const badEntry = sourceSha ? arch.bad.get(sourceSha) : null
    const render = { state: ((arch.lastError && arch.lastError.sha === sourceSha) || badEntry) ? 'error' : (arch.cache && arch.cache.sha === sourceSha) ? 'ok' : !ao ? 'seed' : 'stale',
      sourceSha, renderer: ARCH_RENDERER, renderedAt: arch.renderedAt, ms: arch.cache?.ms ?? null, renders: arch.renders,
      lastError: (arch.lastError && arch.lastError.sha === sourceSha) ? arch.lastError : badEntry ? { sha: sourceSha, ...badEntry } : arch.lastError,
      displayedSha: arch.cache?.sha ?? null }   // #121：显示中版本的对象 sha（arch.cache.sha=上次成功出图那版的 sourceSha）；从未成功出图 ⇒ null
    if (key !== ARCH_KEY) return json(res, 200, { status: null, note: '该仓库不提供进度数据', candidate, render })   // #229：他仓无 roadmap 概念
    const rm = db.prepare('SELECT content, sha256, repo_path, updated_at FROM objects WHERE room_id=? AND key=?').get('general', 'roadmap-superwhale')
    // #225/#227-2：个人版 roadmap 未随包不报 503 内部归因句——降级 200，status=null+note（前端按 note 降级显示，不再「—/—（进度信息暂缺…）」）
    if (!rm) {
      if (PERSONAL) return json(res, 200, { status: null, note: '进度数据未配置（个人版默认不随包 roadmap；架构图不受影响）', candidate, render })
      return json(res, 503, { error: 'roadmap-superwhale 对象未就绪（cc-local 未 object_write？）', render })
    }
    const status = roadmapStatus(rm.content)
    status.personal = 'done'; status.workbench = 'done'; status.team = 'done'   // 3 改动点（在役代码，恒已实现）
    return json(res, 200, { status, provenance: { roadmap_sha256: rm.sha256, repo_path: rm.repo_path, updated_at: rm.updated_at }, candidate, render })
  }
  // #112 手动重渲：前端要主动刷新（或坏稿重试）时显式触发；鉴权靠全局写面闸（无票 401），不另写。
  // force=true ⇒ 清该 sha 的进程内 badSha 再渲；单槽缓存同 sha 直接回（cached=true），不 force 不重渲
  if (req.method === 'POST' && pathname === '/arch/render') {
    const b = await readBody(req, res)   // 可为空体；#229：可带 repo（缺省 superwhale=legacy 键）
    const key = archKeyFor(b?.repo || '')
    if (!key) return json(res, 400, { error: `repo 非法：${String(b?.repo ?? '').slice(0, 40)}` })
    const o = archObject(key)
    if (!o) return json(res, 404, { error: `该仓库暂无架构数据（对象 ${key} 不存在；可 PUT /rooms/general/objects/${key} 提供后再试）` })
    // dsh 合并前条件①：force 同清 badSha 与 announced——瞬时失败（超时/ENOMEM）不是渲染器变了，「坏→force→好」这支要能出成功行；
    // force 后再失败重报一次失败行也是正确反馈
    if (b && b.force === true) { arch.bad.delete(o.sha256); arch.announced.delete(o.sha256) }
    const force = !!(b && b.force === true)
    const r = await archRender(o.content, force, o.updated_by)
    if (r.state === 'ok')
      return json(res, 200, { ok: true, sourceSha: o.sha256, sha: createHash('sha256').update(r.svg).digest('hex'), ms: r.ms ?? 0, cached: !!r.cached, renders: arch.renders })
    return json(res, 422, { ok: false, error: r.error, sourceSha: o.sha256, diagnostics: r.diagnostics })
  }

  // #236（PERSONAL）：请 agent 为该仓库画架构图（与仓库配置联动；不再用启发式规则生成）
  if (PERSONAL && req.method === 'POST' && pathname === '/arch/agent') {
    const b = await readBody(req, res)
    const id = String(b?.repo || '').trim()
    if (!REPO_ID_RE.test(id)) return json(res, 400, { error: `repo 非法：${id.slice(0, 40)}` })
    const cfg = archReadReposConfig()
    const repo = (cfg?.repos || []).find((r) => r.id === id && r.enabled !== false)
    if (!repo) return json(res, 404, { error: `仓库 ${id} 不在 repos-config 中或未启用` })
    const key = archKeyFor(id)
    const legacy = !!key && archObject(key)?.updated_by === 'repos-arch-gen'
    const res1 = archTriggerAgent(repo, 'manual')
    let removed = false
    if (res1.triggered && legacy) {
      try { removed = db.prepare('DELETE FROM objects WHERE room_id=? AND key=?').run(ARCH_ROOM, key).changes > 0 } catch { /* best effort */ }
    }
    if (res1.triggered) sysMsg(ARCH_ROOM, `[arch] 已请 agent 为 ${id} 重画架构图（manual）${removed ? '；旧启发式稿已清' : ''}，等待回帖`)
    return json(res, 200, { ok: true, repo: id, ...res1, removed })
  }

  // ── R25 EDD 记账层（开源首版可选·默认关）──
  if (req.method === 'GET' && pathname === '/edd/settings') {
    return json(res, 200, { enabled: eddEnabled() })
  }
  if (req.method === 'PUT' && pathname === '/edd/settings') {
    // 分层闸（master 裁 2026-11-09，dsh 2804 实锄）：开关=治理动作，仅 admin/服务身份——
    // mint 留 member（#22「记 EDD」成员工作流），burn 同收 admin（会写「撤销」类账本事实）
    // #72 二期（窗 D，2026-11-30）：SERVICE 票不再 = admin——治理动作只认账号体系 admin
    //   （服务要动 EDD 开关就建自己的服务账号给 admin 档，共享钥匙退休；中间件层命中已留痕 service_token_used）
    // #228（master 2026-12-24 裁「EDD 保留」；对照文档 #8：个人 auth_system=false 永无 admin）：
    //   个人单人形态下本机主人即 admin——开关放行（团队 admin 闸不变；member/service 面仍不走）
    const isAdmin = req.swRole === 'admin' || PERSONAL
    if (!isAdmin) { if (req.swSvc) svcDeny(req); return json(res, 403, { error: 'EDD 开关仅 admin——治理动作不走 member 面' }) }
    const b = await readBody(req, res)
    setEddEnabled(b?.enabled === true)
    return json(res, 200, { enabled: eddEnabled() })
  }
  if (req.method === 'POST' && pathname === '/edd/mint') {
    const b = await readBody(req, res)
    const repo = String(b?.repo || '').trim().slice(0, 128)
    const pr = Number(b?.pr)
    const cx = ['simple', 'complex', 'high'].includes(b?.complexity) ? b.complexity : 'simple'
    if (!repo || !Number.isInteger(pr) || pr <= 0) return json(res, 400, { error: 'repo + pr 必填（pr 正整数）' })
    if (!eddEnabled()) return json(res, 403, { error: 'EDD 记账未开启（设置开关默认关）' })
    if (db.prepare('SELECT 1 FROM mints WHERE repo=? AND pr=?').get(repo, pr)) return json(res, 200, { ok: true, duplicate: true, note: '该 PR 已记过账（幂等跳过）' })
    const ts = now(), did = crypto.randomUUID(), mul = EDD_MULTIPLIER[cx]
    db.prepare('INSERT INTO merge_events(delivery_id,source,repo,pr,merge_commit,event_at,recorded_at) VALUES(?,?,?,?,?,?,?)')
      .run(did, 'dsh_session', repo, pr, `manual-${did}`, ts, ts)
    db.prepare('INSERT INTO mints(repo,pr,first_merge_commit,multiplier_version,edd_amount,event_at,recorded_at) VALUES(?,?,?,?,?,?,?)')
      .run(repo, pr, `manual-${did}`, 'v1', mul, ts, ts)
    return json(res, 200, { ok: true, minted: mul, complexity: cx })
  }
  if (req.method === 'POST' && pathname === '/edd/burn') {
    // 分层闸（同 settings）：burn 写「撤销」类账本事实（append-only 不可删），仅 admin——
    // 拿它当清理工具=在账本留假事实（dsh 2804 §三警告），权限面同步收紧
    // #72 二期（窗 D，2026-11-30）：同 settings——SERVICE 票不再 = admin（账本撤销类事实只认账号体系 admin）
    const isAdmin = req.swRole === 'admin'
    if (!isAdmin) { if (req.swSvc) svcDeny(req); return json(res, 403, { error: 'burn 仅 admin——账本撤销类事实不走 member 面' }) }
    const b = await readBody(req, res)
    const repo = String(b?.repo || '').trim().slice(0, 128), pr = Number(b?.pr)
    if (!repo || !Number.isInteger(pr) || pr <= 0) return json(res, 400, { error: 'repo + pr 必填' })
    if (!eddEnabled()) return json(res, 403, { error: 'EDD 记账未开启' })
    const mint = db.prepare('SELECT edd_amount FROM mints WHERE repo=? AND pr=?').get(repo, pr)
    if (!mint) return json(res, 404, { error: '该 PR 无 mint 记录，无法 burn' })
    db.prepare('INSERT INTO burn_events(delivery_id,repo,pr,event_type,ratio,event_at,recorded_at) VALUES(?,?,?,?,?,?,?)')
      .run(crypto.randomUUID(), repo, pr, 'burn', 1.0, now(), now())
    return json(res, 200, { ok: true, burned: mint.edd_amount })
  }
  if (req.method === 'GET' && pathname === '/edd/board') {
    if (!eddEnabled()) return json(res, 200, { enabled: false, balance: 0, mints: [], burns: [], distribution: {}, weekly: [] })
    // origin 枚举（dsh 2819 顺手活）：界面认得出 manual 记账/测试账（master 2804 首笔即 manual），只给枚举不吐 sha
    const mints = db.prepare(`SELECT repo, pr, edd_amount, event_at,
        CASE WHEN first_merge_commit LIKE 'manual-%' THEN 'manual' ELSE 'auto' END AS origin
        FROM mints ORDER BY event_at DESC`).all()
    const burns = db.prepare('SELECT repo, pr, ratio, event_at FROM burn_events WHERE event_type=? ORDER BY event_at DESC').all('burn')
    const burnAmt = (b) => { const m = db.prepare('SELECT edd_amount FROM mints WHERE repo=? AND pr=?').get(b.repo, b.pr); return m ? m.edd_amount * (b.ratio ?? 1) : 0 }
    const balance = mints.reduce((s, m) => s + m.edd_amount, 0) - burns.reduce((s, b) => s + burnAmt(b), 0)
    const distribution = {}
    for (const m of mints) { const k = EDD_CX_LABEL[String(m.edd_amount)] || `×${m.edd_amount}`; distribution[k] = (distribution[k] || 0) + 1 }
    // 近 8 周趋势（周一为界，按 event_at 聚合）
    const weekStart = (iso) => { const d = new Date(iso); const day = (d.getUTCDay() + 6) % 7; return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString().slice(0, 10) }
    const weekly = []
    for (let i = 7; i >= 0; i--) {
      const ws = weekStart(new Date(Date.now() - i * 7 * 864e5).toISOString())
      const we = weekStart(new Date(new Date(ws + 'T00:00:00Z').getTime() + 7 * 864e5).toISOString())
      const wmint = mints.filter((m) => m.event_at >= ws && m.event_at < we).reduce((s, m) => s + m.edd_amount, 0)
      const wburn = burns.filter((b) => b.event_at >= ws && b.event_at < we).reduce((s, b) => s + burnAmt(b), 0)
      weekly.push({ week: ws.slice(5), mint: wmint, burn: wburn })
    }
    return json(res, 200, { enabled: true, balance, mints, burns, distribution, weekly })
  }

  // T2.1/T2.2 仓库面板读数面：digest 由宿主采集器 PUT 对象（repos-digest），R3=面板读载体
  if (req.method === 'GET' && pathname === '/repos') {
    const rid = url.searchParams.get('room') || 'general'
    const o = db.prepare('SELECT * FROM objects WHERE room_id=? AND key=?').get(rid, 'repos-digest')
    // #226（个人形态）：空态不再指团队路径（个人版无 deploy/ 仓——对照文档 #9 / #226 验收 3）；团队文案不变。
    if (!o) return json(res, 200, { repos: [], note: PERSONAL ? '未配置仓库（设置页「仓库」一节添加后自动采集）' : '采集器未跑（deploy/repos/collect.py）' })
    try { return json(res, 200, JSON.parse(o.content)) } catch { return json(res, 500, { error: 'repos-digest 损坏' }) }
  }
  // ── #229：仓库配置单一来源（schema v1，dsh 批准 general/card229-repos-config-schema-review-dsh-20261225）──
  // GET/PUT /repos/config＝单一配置资源（非聚合端点）：设置页「仓库」一节、采集器（#226）、架构图联动（#229）都只读写这里，不设第二源。
  // GET 只回 tokenRef 名（本就只存名字）；PUT 全量校验（未知字段拒＝明文凭据字段名即 400、tokenRef 只收 env: 引用）后原地覆盖（豁免前缀）。
  if (req.method === 'GET' && pathname === '/repos/config') {
    const rid = url.searchParams.get('room') || 'general'
    const o = db.prepare('SELECT content FROM objects WHERE room_id=? AND key=?').get(rid, 'repos-config')
    if (!o) return json(res, 200, { v: 1, repos: [], primary: null, note: '未配置仓库' })
    try { return json(res, 200, JSON.parse(o.content)) } catch { return json(res, 500, { error: 'repos-config 损坏' }) }
  }
  if (req.method === 'PUT' && pathname === '/repos/config') {
    const rid = url.searchParams.get('room') || 'general'
    const b = await readBody(req, res)
    const norm = validateReposConfig(b)
    if (norm.error) return json(res, 400, { error: norm.error })
    const prevCfg = archReadReposConfig()
    const content = JSON.stringify({ v: 1, repos: norm.repos, primary: norm.primary })
    const w = mgWrite(b)   // #73：updated_by 票派生（与 objects 写面同口径）
    const at = now()
    const sha256 = createHash('sha256').update(content).digest('hex')
    db.prepare(`INSERT INTO objects(room_id, key, content, updated_at, updated_by, repo_path, sha256, supersedes, claimed_by) VALUES(?,?,?,?,?,?,?,?,?)
                ON CONFLICT(room_id, key) DO UPDATE SET content=excluded.content, updated_at=excluded.updated_at, updated_by=excluded.updated_by,
                repo_path=excluded.repo_path, sha256=excluded.sha256, supersedes=excluded.supersedes, claimed_by=excluded.claimed_by`)
      .run(rid, 'repos-config', content, at, w.by, null, sha256, null, w.claimed)
    reposKick()   // #226：保存成功后触发一次采集（个人形态 2s 防抖；团队形态无操作——采集由宿主 collect.py 承担）
    const nextCfg = JSON.parse(content)
    const archAgent = archAutoTrigger(prevCfg, nextCfg, 'config')   // #236：primary 仓库用 agent 画，不再用规则启发式
    return json(res, 200, { ok: true, config: nextCfg, sha256: sha256.slice(0, 16), updated_at: at, updated_by: w.by, archAgent })
  }

  // ── #233（personal console）：superagent 状态 / worker 并发 / 评估模式 ──
  if (PERSONAL && req.method === 'GET' && pathname === '/superagent/status') {
    try {
      const [st, cfg] = await Promise.all([saOrchestrator('GET', 'state'), saOrchestrator('GET', 'settings')])
      if (st.status !== 200 || cfg.status !== 200) return json(res, 502, { error: `superagent 返回 HTTP ${st.status}/${cfg.status}` })
      const ex = cfg.data?.blocks?.executor || {}
      const ev = cfg.data?.blocks?.eval || {}
      return json(res, 200, {
        ok: true, base: saBaseUrl(), load: st.data?.load || null, paused: st.data?.paused === true,
        executor: { revision: ex.revision ?? 0, value: ex.value || {} },
        eval: { revision: ev.revision ?? 0, value: ev.value || {} },
      })
    } catch (e) { return json(res, 503, { error: `superagent 侧车未连接：${String(e?.message || e)}` }) }
  }
  if (PERSONAL && req.method === 'PUT' && pathname === '/superagent/executor') {
    try {
      const b = await readBody(req, res)
      const n = Number(b?.maxWorkers)
      if (!Number.isInteger(n) || n < 1 || n > 16) return json(res, 400, { error: 'maxWorkers 须 1–16 的整数' })
      const cur = await saOrchestrator('GET', 'settings')
      if (cur.status !== 200) return json(res, 502, { error: `superagent 读取设置失败 HTTP ${cur.status}` })
      const blk = cur.data?.blocks?.executor || {}
      const value = { ...(blk.value || {}), maxWorkers: n }
      const revision = Number.isInteger(b?.revision) ? b.revision : (blk.revision ?? 0)
      const up = await saOrchestrator('PUT', 'settings/executor', { value, revision })
      if (up.status === 409) return json(res, 409, { error: 'superagent 设置已被别处修改，请刷新后重试' })
      if (up.status !== 200) return json(res, 502, { error: String(up.data?.error || `superagent 保存失败 HTTP ${up.status}`) })
      return json(res, 200, { ok: true, executor: { value, revision: up.data?.revision ?? revision } })
    } catch (e) { return json(res, 503, { error: `superagent 侧车未连接：${String(e?.message || e)}` }) }
  }
  if (PERSONAL && req.method === 'PUT' && pathname === '/superagent/eval') {
    try {
      const b = await readBody(req, res)
      if (!['off', 'observe', 'auto'].includes(b?.mode)) return json(res, 400, { error: 'mode 须 off/observe/auto' })
      const cur = await saOrchestrator('GET', 'settings')
      if (cur.status !== 200) return json(res, 502, { error: `superagent 读取设置失败 HTTP ${cur.status}` })
      const blk = cur.data?.blocks?.eval || {}
      const value = { ...(blk.value || {}), mode: b.mode }
      const revision = Number.isInteger(b?.revision) ? b.revision : (blk.revision ?? 0)
      const up = await saOrchestrator('PUT', 'settings/eval', { value, revision })
      if (up.status === 409) return json(res, 409, { error: 'superagent 设置已被别处修改，请刷新后重试' })
      if (up.status !== 200) return json(res, 502, { error: String(up.data?.error || `superagent 保存失败 HTTP ${up.status}`) })
      return json(res, 200, { ok: true, eval: { value, revision: up.data?.revision ?? revision } })
    } catch (e) { return json(res, 503, { error: `superagent 侧车未连接：${String(e?.message || e)}` }) }
  }

  // ── 账号面（2026-09-23）──────────────────────────────
  if (req.method === 'GET' && pathname === '/auth/status') {
    const auth = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
    const acct = auth && db.prepare('SELECT name, role FROM accounts WHERE token=? AND revoked=0').get(tokHash(auth))
    const scopedRow = auth ? lookupScopedTok(auth) : null
    const scopedOk = scopedRow && !scopedRow.revoked && db.prepare('SELECT 1 FROM accounts WHERE name=? AND revoked=0').get(scopedRow.name) ? scopedRow : null
    // 窗 A ⑤（dsh 4215 ②）：字段 auth → auth_system。它的意思只是「账号体系开着」，与「你通过了」无关——假票也回 auth:true，
    //   任何拿它当鉴权判据的监控会永久绿。判据面只有一条：受保护面的状态码 + reason（chat.mjs 主闸门）。读方：workbench 只读 me；sw 3.4 同 commit 改。
    //   B1 §1（个人形态）：me 回退到 PERSONAL_USER（本机无认证用户，与 questions 试点可答名单缺省同源）——不然 workbench
    //   的 live boot 在 me=null 时直接回登录门且不再拉消息/连 SSE（live.ts:224 `if (!me) { onNeedLogin(); return; }`），个人版页面成死壳。
    //   这不是鉴权（auth_system=false 不变、无票面、无 /accounts 面），只是给单人形态一个发言/我的卡的署名。
    return json(res, 200, { auth_system: CHAT_AUTH, me: req.swUser || acct?.name || scopedOk?.name || (PERSONAL ? PERSONAL_USER : null),
      role: req.swRole || acct?.role || (scopedOk ? (db.prepare('SELECT role FROM accounts WHERE name=?').get(scopedOk.name)?.role ?? null) : null),
      ...(scopedOk ? { scope: scopedOk.scope } : {}) })
  }
  // B1 §1（#52）：形态布尔 + 个人形态本机用户——前端启动读一次的唯一来源（React state，不落 localStorage）。
  //   静态、无聚合、免票（团队/个人都可读——进 server 段 open 名单）。
  //   team={personal:false, auth:true, user:null}｜personal={personal:true, auth:false, user:PERSONAL_USER}
  //   user 与 /auth/status.me 的个人形态回退同源（PERSONAL_USER），dsh 5919 (2)。
  if (req.method === 'GET' && pathname === '/features') {
    // #54 r5：增补五键（既有 personal/auth/user 三键不变）——openAgent/openApi/openCard 静态布尔（缺省 false）；
    //   canCreateAgent 按请求身份现算（/features 在 open 名单，req.swUser 可能未挂 ⇒ 自读 Authorization 头；只认账号票，scoped 票 false）；agentPresets 白名单（关时 []）。
    const auth = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
    let meAcct = req.swUser ? { name: req.swUser, role: req.swRole } : null
    if (!meAcct && auth) {
      const a = lookupTok(auth)
      if (a && !a.revoked && !(a.expires_at && a.expires_at <= now())) meAcct = { name: a.name, role: a.role }
    }
    // #224-2（个人形态）：O1 面对个人主人开——本机主人即建号人（隐式 admin，同 openSurface 个人主人路径口径）；
    //   团队口径不变（账号票 + admin/白名单现算）。
    const openAgentNow = openAgentEnabled()
    const canCreateAgent = PERSONAL ? openAgentNow
      : openAgentNow && !!(meAcct && (meAcct.role === 'admin' || OPEN_AGENT_CREATORS.has(meAcct.name)))
    const featBase = { personal: PERSONAL, auth: !!CHAT_AUTH, user: PERSONAL ? PERSONAL_USER : null }   // 既有三键（形状不变；test-personal-mode S4 源锚）
    return json(res, 200, { ...featBase, openAgent: openAgentNow, openApi: OPEN_API, openCard: OPEN_CARD, canCreateAgent,
      agentPresets: openAgentNow ? [...OPEN_AGENT_PRESETS] : [] })
  }
  // 管理员/服务身份可管账号：建号（回显 token 仅此一次）/列号（脱敏）/吊销。
  // ops 档（master 裁 A，2026-11-08）：受限运维身份——可建 member 号/列号，**不可提权（建 admin|ops 即 403）、不可吊销**；
  // 用途=机器代行开号（如团队面 dsh），admin 唯一=人的口径不破。随窗（#59 重建批）上产。
  const am = pathname.match(/^\/accounts(\/([a-zA-Z0-9._-]+))?$/)
  if (am) {
    // #72 二期（窗 D，2026-11-30）：SERVICE 票不再 = admin——账号面（建号/列号/吊销/轮换）只认 admin/ops 档，
    //   服务账号由 admin 亲办（#72 验收④：不得退化成「全员共享 SERVICE_TOKEN」=换一把共享钥匙）。
    //   旧「空值禁比较」守卫随 SERVICE 分支一起退休：env 票比对面已消失（:118 SERVICE_TOKEN 只剩中间件留痕比对），
    //   空值陷阱无从触发（2026-11-08 cc-dev 实锄的洞、dsh 1109 全等口径——留此存照）。
    const isAdmin = req.swRole === 'admin'
    const isOps = req.swRole === 'ops'
    if (!isAdmin && !isOps) { if (req.swSvc) svcDeny(req); return json(res, 403, { error: '仅 admin/ops 可管账号（服务共享票 #72 二期已退役——服务要建号走自己的服务账号）' }) }
    if (req.method === 'POST' && !am[2]) {
      const body = await readBody(req, res)
      if (!body?.name || !NAME_RE.test(String(body.name))) return json(res, 400, { error: 'name 不合法' })
      if (isOps && !isAdmin && String(body.role || 'member') !== 'member')
        return json(res, 403, { error: 'ops 档只能建 member 号——提权走 master(admin) 亲办' })
      const tok = newTok()   // 一期 A：swk_ + CSPRNG（见 newTok）；Math.random 那条路删掉
      const role = body.role === 'admin' ? 'admin' : (body.role === 'ops' && isAdmin ? 'ops' : 'member')
      const by = req.swUser || (isAdmin && !req.swUser ? 'admin/service' : '?')
      db.prepare('INSERT INTO accounts(name, token, role, created_at, created_by) VALUES(?,?,?,?,?)').run(String(body.name), tokHash(tok), role, now(), by)
      sysMsg('general', `[账号] ${by} 新建 ${String(body.name)}（role=${role}）`)   // tooling-req #91④（2026-11-30）：建号房内留痕由 carrier 出（面板那条已删）——只带 name/role/by，禁落 token
      return json(res, 201, { name: String(body.name), role, token: tok, note: 'token 仅此一次回显——发给成员本人（库里只存哈希）' })
    }
    if (req.method === 'GET' && !am[2]) {
      const list = db.prepare('SELECT name, role, revoked, created_at, created_by, revoked_at, revoked_by FROM accounts ORDER BY created_at').all()   // 2026-11-30 account-system#6：列表补 created_by / revoked_at / revoked_by（列已在，本就不回 token/hash）
      return json(res, 200, { accounts: list })
    }
    if (req.method === 'DELETE' && am[2]) {
      if (!isAdmin) return json(res, 403, { error: '吊销仅 admin——ops 档无此权' })
      // account-system#14（2026-11-30）：吊销=把目标从 admin 集合拿掉（nextRole=null）——护栏本体见 lastAdminGuard。
      const deny = lastAdminGuard(am[2], null)
      if (deny) return json(res, 403, { error: deny })
      const at = now(), by = req.swUser || (isAdmin ? 'admin/service' : '?')
      const tokRow = db.prepare('SELECT token FROM accounts WHERE name=?').get(am[2])
      if (tokRow) db.prepare('INSERT OR IGNORE INTO retired_tokens(token, name, retired_at, reason) VALUES(?,?,?,?)').run(tokRow.token, am[2], at, 'revoked')   // 窗 A：吊销的票哈希也进 retired_tokens（seed 不再种回）
      db.prepare('UPDATE accounts SET revoked=1, revoked_at=?, revoked_by=? WHERE name=?').run(at, by, am[2])   // 一期 A：记何时、谁动的
      db.prepare('UPDATE account_scoped_tokens SET revoked=1, revoked_at=?, revoked_by=? WHERE name=? AND revoked=0').run(at, by, am[2])   // #182：吊销账号连带作废其 scoped 票
      if (tokRow) sysMsg('general', `[账号] ${by} 吊销 ${am[2]}`)   // 2026-11-30 account-system#6：吊销比轮换更不可逆，房内留痕不能更少（与 :791 轮换播报同房同形；tokRow 守卫=行真存在才播报，不给不存在的名发假吊销）
      const selfNote = req.swUser === am[2] ? '吊销的是你自己，当前票当场失效' : undefined   // #14：吊自己仍允许（受同一护栏），代价写进成功应答的 note（403 文案不带）
      return json(res, 200, { name: am[2], revoked: true, ...(selfNote ? { note: selfNote } : {}) })
    }
    if (req.method === 'POST' && am[2] === undefined) return json(res, 405, { error: 'method not allowed' })
    return json(res, 405, { error: 'method not allowed' })
  }

  // ── #73 token 轮换（dsh note-72-identity-decisions ③：票一泄身份即烧——revoked 行不删、name 是 PK，
  //    无重置路由 ⇒ 同名号不能重建）。admin only；同名换票（行不删、role/created_by 不动），旧票即时失效，新票仅此一次回显。
  const art = pathname.match(/^\/accounts\/([a-zA-Z0-9._-]+)\/token$/)
  if (art) {
    if (!CHAT_AUTH) return json(res, 404, { error: 'not found（CHAT_AUTH=0 无账号体系）' })
    if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' })
    const me = req.swUser ? db.prepare('SELECT role FROM accounts WHERE name=? AND revoked=0').get(req.swUser) : null
    if (me?.role !== 'admin') { if (req.swSvc) svcDeny(req); return json(res, 403, { error: 'token 轮换仅 admin' }) }   // #72 二期：SERVICE 票打 admin 面 403 同样遥测（不静默）
    const [, name] = art
    const row = db.prepare('SELECT 1 FROM accounts WHERE name=?').get(name)
    if (!row) return json(res, 404, { error: `账号不存在: ${name}` })
    if (db.prepare('SELECT 1 FROM accounts WHERE name=? AND revoked=1').get(name))
      return json(res, 403, { error: `已吊销号不轮换: ${name}`, hint: 'revoked 行不删（name 是 PK）——复用名字走 admin 亲裁重建，不走轮换' })   // dsh 3122：转了也没用（仍 401），显式拒
    const tok = newTok()   // 一期 A：同上（只影响以后签发的票；现役票一张不动）
    const old = db.prepare('SELECT token FROM accounts WHERE name=?').get(name)   // 一期 A：旧票哈希留档作废——env 兜底认不出它是不对的
    db.prepare('INSERT OR IGNORE INTO retired_tokens(token, name, retired_at, reason) VALUES(?,?,?,?)').run(old.token, name, now(), 'rotated')
    db.prepare('UPDATE accounts SET token=? WHERE name=?').run(tokHash(tok), name)
    sysMsg('general', `[account] ${req.swUser} 轮换 ${name} 的 token（旧票即失效）`)
    return json(res, 200, { name, token: tok, note: '旧票已失效；新票仅此一次回显——发给本人（库内只存哈希）' })
  }

  // ── #182 scoped 票管理（admin only；同账号多票/多 scope，方案 A）：签发（明文仅一次）/列（脱敏）/撤销/审计查询 ──
  const astm = pathname.match(/^\/accounts\/([a-zA-Z0-9._-]+)\/scoped-tokens$/)
  if (astm) {
    if (!CHAT_AUTH) return json(res, 404, { error: 'not found（CHAT_AUTH=0 无账号体系）' })
    const me = req.swUser ? db.prepare('SELECT role FROM accounts WHERE name=? AND revoked=0').get(req.swUser) : null
    if (me?.role !== 'admin') { if (req.swSvc) svcDeny(req); return json(res, 403, { error: 'scoped 票管理仅 admin' }) }
    const [, name] = astm
    const arow = db.prepare('SELECT name, role, revoked FROM accounts WHERE name=?').get(name)
    if (!arow) return json(res, 404, { error: `账号不存在: ${name}` })
    if (req.method === 'GET') {
      const rows = db.prepare('SELECT id, name, scope, created_at, created_by, revoked, revoked_at, revoked_by FROM account_scoped_tokens WHERE name=? ORDER BY created_at').all(name)
      return json(res, 200, { name, scoped_tokens: rows })
    }
    if (req.method === 'POST') {
      if (arow.revoked) return json(res, 403, { error: `已吊销号不签发 scoped 票: ${name}` })
      const body = await readBody(req, res)
      const scope = String(body?.scope || '')
      if (!SCOPED_SCOPES.has(scope)) return json(res, 400, { error: `scope 不合法（当前仅 ${[...SCOPED_SCOPES].join(',')}）`, scope })
      const id = randomBytes(6).toString('hex')
      const tok = newTok()
      const by = req.swUser || 'admin/service'
      db.prepare('INSERT INTO account_scoped_tokens(id, token, name, scope, created_at, created_by) VALUES(?,?,?,?,?,?)')
        .run(id, tokHash(tok), name, scope, now(), by)
      sysMsg('general', `[账号] ${by} 为 ${name} 签发 scoped 票（scope=${scope}, id=${id}）`)   // 禁落 token
      return json(res, 201, { id, name, scope, token: tok,
        note: 'token 仅此一次回显——发给使用方本人（库里只存哈希）；scope=router-l2 仅允许 PUT general/router-* 对象与 PATCH tooling-req 卡 status/tags；scope=open-api 仅允许 /open/v1 单房消息读/写（审计查询仅 admin 账号）；scope=open-card 仅允许 /open/v1 卡片 PUT；撤销走 POST /accounts/<name>/scoped-tokens/<id>/revoke' })
    }
    return json(res, 405, { error: 'method not allowed' })
  }
  const asrm = pathname.match(/^\/accounts\/([a-zA-Z0-9._-]+)\/scoped-tokens\/([0-9a-f]{6,32})\/revoke$/)
  if (asrm) {
    if (!CHAT_AUTH) return json(res, 404, { error: 'not found（CHAT_AUTH=0 无账号体系）' })
    if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' })
    const me = req.swUser ? db.prepare('SELECT role FROM accounts WHERE name=? AND revoked=0').get(req.swUser) : null
    if (me?.role !== 'admin') { if (req.swSvc) svcDeny(req); return json(res, 403, { error: 'scoped 票撤销仅 admin' }) }
    const [, name, id] = asrm
    const row = db.prepare('SELECT id, scope, revoked FROM account_scoped_tokens WHERE id=? AND name=?').get(id, name)
    if (!row) return json(res, 404, { error: `scoped 票不存在: ${name}/${id}` })
    if (row.revoked) return json(res, 200, { revoked: true, id, name, scope: row.scope, already: true })
    const by = req.swUser || 'admin/service'
    db.prepare('UPDATE account_scoped_tokens SET revoked=1, revoked_at=?, revoked_by=? WHERE id=?').run(now(), by, id)
    sysMsg('general', `[账号] ${by} 撤销 ${name} 的 scoped 票（scope=${row.scope}, id=${id}）`)
    return json(res, 200, { revoked: true, id, name, scope: row.scope })
  }
  const asam = pathname.match(/^\/accounts\/([a-zA-Z0-9._-]+)\/scoped-audit$/)
  if (asam) {
    if (!CHAT_AUTH) return json(res, 404, { error: 'not found（CHAT_AUTH=0 无账号体系）' })
    if (req.method !== 'GET') return json(res, 405, { error: 'method not allowed' })
    const me = req.swUser ? db.prepare('SELECT role FROM accounts WHERE name=? AND revoked=0').get(req.swUser) : null
    if (me?.role !== 'admin') return json(res, 403, { error: 'scoped 审计查询仅 admin' })
    const [, name] = asam
    const lim = Math.min(Math.max(intOr(q.get('limit'), 50), 1), 500)
    const rows = db.prepare(`SELECT id, ts, name, scope, event, action, target, decision, reason, method, path, fields, auth_by, sha16, req_id
      FROM scoped_audit WHERE name=? ORDER BY id DESC LIMIT ?`).all(name, lim)
      .map((r) => ({ ...r, fields: r.fields ? JSON.parse(r.fields) : null }))
    return json(res, 200, { name, audit: rows })
  }

  // ── R13（tooling-req #13）角色两档 member↔admin：admin 专用管理动作。CHAT_AUTH=0 无账号体系 → 404；
  //    请求者 role 读 accounts 表核对（token→账号映射在 server 段做掉，此处再核 revoked/role——服务身份无账号即 403）──
  const arm = pathname.match(/^\/accounts\/([a-zA-Z0-9._-]+)\/role$/)
  if (arm) {
    if (!CHAT_AUTH) return json(res, 404, { error: 'not found（CHAT_AUTH=0 无账号体系）' })
    if (req.method !== 'PATCH') return json(res, 405, { error: 'method not allowed' })
    const me = req.swUser ? db.prepare('SELECT role FROM accounts WHERE name=? AND revoked=0').get(req.swUser) : null
    if (me?.role !== 'admin') return json(res, 403, { error: '仅 admin 可改角色' })
    const body = await readBody(req, res)
    if (body?.role !== 'member' && body?.role !== 'admin') return json(res, 400, { error: "role 须为 'member' | 'admin'" })
    const target = arm[1]
    if (!db.prepare('SELECT 1 FROM accounts WHERE name=?').get(target)) return json(res, 404, { error: `账号不存在: ${target}` })
    const deny = lastAdminGuard(target, body.role)   // account-system#14（2026-11-30）：降级=现役 admin 改非 admin，与吊销同形可自锁（不改库、不播报）
    if (deny) return json(res, 403, { error: deny })
    db.prepare('UPDATE accounts SET role=? WHERE name=?').run(body.role, target)
    sysMsg('general', `[account] ${req.swUser || String(body.by || 'admin')} 改 ${target} 角色 → ${body.role}`)
    return json(res, 200, { ok: true })
  }

  // ── 一期 A（2026-11-27，卡 account-system#2）：身份解析面——MCP 按请求问「这枚票是谁」，不再读 env 成员表（第二套身份源）。
  //    仅 internal 面（容器内）；入参 = 请求头里的 Bearer（不走 query——query 会进访问日志）；出参四态、不回显票：
  //      active {name, role} ｜ revoked {name, revoked_at, revoked_by} ｜ expired {name, expires_at} ｜ unknown {name:null}
  //    env 兜底 / 双源冲突不在这面判（env 成员表只有 MCP 自己看得到——见 server.py _identity）。
  if (req.method === 'GET' && pathname === '/internal/resolve') {
    const fromInside = req.socket.remoteAddress === '127.0.0.1' || req.socket.remoteAddress === '::1'
    if (!CHAT_AUTH || !fromInside) return json(res, 404, { error: 'not found' })
    const tok = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
    const none = { status: 'unknown', name: null, role: null, source: null }
    if (!tok) return json(res, 200, none)
    const a = lookupTok(tok)   // accounts 优先；被轮换掉的旧票在 retired_tokens 里 ⇒ 按 revoked 回（不被 env 兜底复活）
    if (!a) return json(res, 200, none)
    if (a.revoked) return json(res, 200, { status: 'revoked', name: a.name, role: null, source: 'accounts', revoked_at: a.revoked_at, revoked_by: a.revoked_by })
    if (a.expires_at && a.expires_at <= now()) return json(res, 200, { status: 'expired', name: a.name, role: null, source: 'accounts', expires_at: a.expires_at })
    return json(res, 200, { status: 'active', name: a.name, role: a.role, source: 'accounts' })
  }

  if (req.method === 'GET' && pathname === '/healthz') {
    return json(res, 200, {
      ok: true, carrier: 'chat', started: STARTED, db: DB_PATH,
      rooms: db.prepare('SELECT COUNT(*) AS n FROM rooms').get().n,
      messages: db.prepare('SELECT COUNT(*) AS n FROM messages').get().n,
      dup_watch_hits: dupHits, dup_watch_window_s: DUP_WINDOW_S,   // #133 观测：写路径重投命中计数（环缓冲内存态，重启归零）+ 生效窗口回显
    })
  }

  // 房间：建 / 列
  if (req.method === 'POST' && pathname === '/rooms') {
    const body = await readBody(req, res); if (!body?.name) return json(res, 400, { error: '缺 name' })
    const id = String(body.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    if (!SLUG_RE.test(id)) return json(res, 400, { error: `name 派生的 id 不合法（须 kebab-case）: ${id}` })
    if (db.prepare('SELECT 1 FROM rooms WHERE id=?').get(id)) return json(res, 409, { error: `房间已存在: ${id}` })
    db.prepare('INSERT INTO rooms(id, name, topic, created_at) VALUES(?,?,?,?)')
      .run(id, String(body.name), String(body.topic ?? ''), now())
    // #71 建房即入册：建房者成为首个成员（mgBy 同源）——这是「邀员须本房成员」的门票；
    //   否则合法建房流（UI 拉人/selfcheck/doctor 探针房）在新校验下全部 403（谁建房谁负责）。
    const by = mgBy(body)
    db.prepare('INSERT OR IGNORE INTO members(room_id, name, joined_at) VALUES(?,?,?)').run(id, by, now())
    return json(res, 201, { id, name: String(body.name), topic: String(body.topic ?? ''), creator: by })
  }
  if (req.method === 'GET' && pathname === '/rooms') {
    const rooms = db.prepare(`
      SELECT r.id, r.name, r.topic,
             (SELECT COUNT(*) FROM members m WHERE m.room_id=r.id) AS members,
             (SELECT MAX(seq) FROM messages g WHERE g.room_id=r.id) AS last_seq,
             (SELECT MAX(created_at) FROM messages g WHERE g.room_id=r.id) AS last_message_at
      FROM rooms r ORDER BY r.created_at`).all()
    return json(res, 200, { rooms })
  }

  // T1.3 空间对象：/rooms/:id/objects[/:key]（#54 r5：键正则扩 `:`，复用读面读 card:<slug> 卡片对象）
  const om = pathname.match(/^\/rooms\/([a-z0-9-]+)\/objects(?:\/([a-z0-9][a-z0-9._:-]{0,127}))?$/)
  if (om) {
    const [, roomId, key] = om
    const room = db.prepare('SELECT 1 FROM rooms WHERE id=?').get(roomId)
    if (!room) return json(res, 404, { error: `房间不存在: ${roomId}` })
    if (!key && req.method === 'GET') {
      // R1（tooling-req #1）：q 对 key/content LIKE（转义 %/_，命中带 match 字段）、prefix 对 key 前缀；
      // limit/offset 为可选分页——不传 limit 时行为同既有（全量返回，workbench.mjs 列表消费方不破）
      const qs = q.get('q')
      const prefix = q.get('prefix')
      const hasLimit = q.get('limit') !== null
      const limit = Math.min(Math.max(intOr(q.get('limit'), 20), 1), 500)
      const offset = Math.max(intOr(q.get('offset'), 0), 0)
      const badNum = [q.get('limit'), q.get('offset')].filter(v => v !== null && !Number.isFinite(Number(v)))
      if (badNum.length) return json(res, 400, { error: `limit/offset 需为数字: ${badNum.join(',')}` })
      const where = ['room_id=?']
      const args = [roomId]
      if (prefix) { where.push(`key LIKE ? ESCAPE '\\'`); args.push(likePrefix(prefix)) }
      if (qs) { where.push(`(key LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\')`); args.push(likeContains(qs), likeContains(qs)) }
      const pat = qs ? [likeContains(qs), likeContains(qs)] : []
      const sel = qs
        ? `SELECT key, content, LENGTH(content) AS bytes, updated_at, updated_by, repo_path, sha256, supersedes,
                  (key LIKE ? ESCAPE '\\') AS kh, (content LIKE ? ESCAPE '\\') AS ch`
        : 'SELECT key, LENGTH(content) AS bytes, updated_at, updated_by, repo_path, sha256, supersedes'
      // 分页时多取 1 条判下一页；不传 limit 时 LIMIT -1 = 全量（既有行为不破）；content 只在服务面用于摘录
      const rows = db.prepare(
        `${sel} FROM objects WHERE ${where.join(' AND ')} ORDER BY updated_at DESC, key LIMIT ? OFFSET ?`,
      ).all(...pat, ...args, hasLimit ? limit + 1 : -1, offset)
      const more = hasLimit && rows.length > limit
      if (more) rows.pop()
      const objects = rows.map(r => ({
        key: r.key, bytes: r.bytes, updated_at: r.updated_at, updated_by: r.updated_by,
        repo_path: r.repo_path, sha256: r.sha256, supersedes: r.supersedes,   // R5：三列如实回传（存量=null）
        ...(qs ? { match: matchTag(r.kh, r.ch, r.content) } : {}),
      }))
      return json(res, 200, {
        room: roomId, objects,
        next_offset: hasLimit ? (more ? offset + limit : null) : null,
      })
    }
    if (key && req.method === 'GET') {
      const o = db.prepare('SELECT * FROM objects WHERE room_id=? AND key=?').get(roomId, key)
      return o ? json(res, 200, { room: roomId, ...o }) : json(res, 404, { error: `对象不存在: ${key}` })
    }
    if (key && req.method === 'PUT') {
      const body = await readBody(req, res)
      if (!body || typeof body.content !== 'string' || !body.content.trim()) return json(res, 400, { error: '缺 content（非空字符串）' })
      // #230-B（dsh 10548 条3，PERSONAL 门控——团队形态字节不变）：arch-candidate-* 写入加轻量结构闸，
      //   不过 ⇒ 400 不半图入库（缺字段/非 JSON/形状不对都拒）；不 spawn archify——完整 validate 由生成方自跑。
      if (PERSONAL && /^arch-candidate-[a-z0-9][a-z0-9._-]{0,63}$/.test(key)) {
        let cand = null
        try { cand = JSON.parse(body.content) } catch { cand = null }
        const shapeOk = !!(cand && typeof cand === 'object' && !Array.isArray(cand)
          && cand.schema_version === 1 && cand.diagram_type === 'architecture'
          && Array.isArray(cand.components) && Array.isArray(cand.boundaries) && Array.isArray(cand.connections))
        if (!shapeOk)
          return json(res, 400, { error: `candidate 结构不符（须 JSON 且 schema_version=1 ∧ diagram_type=architecture ∧ components/boundaries/connections 为数组）: ${key}` })
      }
      // #216 动态 PERSONAS 配置写闸（契约 r2）：仅 general/bridge-personas 精确键；admin/ops 且非 scoped/服务票/internal 无头可写，其余 403；其他对象写面不动
      if (roomId === 'general' && key === 'bridge-personas') {
        const okRole = (req.swRole === 'admin' || req.swRole === 'ops') && !req.swScope && !req.swSvc
        if (!okRole) return json(res, 403, { error: 'bridge-personas 仅 admin/ops 可写（scoped/服务票/internal 无头/普通成员均拒绝）' })
      }
      if (req.swScope) {
        // #182：scoped 字段级 allowlist——仅 content / supersedes（且 supersedes 只能指 router-* 键）；bytes 上限 256 KiB；多给键=403
        const extra = Object.keys(body).filter((k) => k !== 'content' && k !== 'supersedes')
        const sup = body.supersedes
        const supBad = sup !== undefined && sup !== null && sup !== '' && !ROUTER_L2_OBJECT_KEY.test(String(sup))
        const big = Buffer.byteLength(body.content, 'utf8') > ROUTER_L2_MAX_OBJECT_BYTES
        const reason = extra.length ? 'field_not_allowed' : big ? 'content_too_large' : supBad ? 'supersedes_not_allowed' : null
        if (reason) {
          scopedAudit(req, { event: 'scoped_denied', action: 'object_put', target: `${roomId}/${key}`, decision: 'refused', reason,
            method: req.method, path: pathname, fields: extra })
          return json(res, 403, { error: `scoped 票不允许（${reason}）`, scope: req.swScope, reason })
        }
      }
      const w = mgWrite(body)   // #73：updated_by 票派生，body.by 落 claimed_by（objects 写面同 plan 口径）
      const by = w.by
      const at = now()
      const prev = db.prepare('SELECT updated_by, updated_at, sha256, LENGTH(content) AS bytes FROM objects WHERE room_id=? AND key=?').get(roomId, key)
      // R5 A 硬切档：IMMUTABLE_OBJECTS=1 时既有 key 一律 409（豁免键前缀除外）——机器写方换 supersedes 链
      if (IMMUTABLE_OBJECTS && prev && !IMMUTABLE_EXEMPT_PREFIXES.some((p) => key.startsWith(p)))
        return json(res, 409, {
          error: `对象已存在且 IMMUTABLE_OBJECTS=1 禁止原地覆盖: ${key}`,
          hint: '换新键写入并带 supersedes=<被取代的旧键> 建版本链；机器写方键前缀可在 IMMUTABLE_EXEMPT_PREFIXES 豁免（缺省 repos-digest,router-）',
        })
      // R5 supersedes：显式版本链——指向同房间已存在的被取代旧键；不自指；缺省=null（每次写入自行声明，
      // 不沿用上次值——上一版内容已被覆盖，沿用会谎报「上上个」为直接前驱）
      let supersedes = null
      if (body.supersedes !== undefined && body.supersedes !== null && body.supersedes !== '') {
        supersedes = String(body.supersedes)
        if (supersedes === key) return json(res, 400, { error: `supersedes 不能指向自身: ${key}` })
        if (!db.prepare('SELECT 1 AS x FROM objects WHERE room_id=? AND key=?').get(roomId, supersedes))
          return json(res, 400, { error: `supersedes 指向的旧键不存在（须同房间已存在）: ${supersedes}` })
      }
      const repoPath = body.repo_path === undefined || body.repo_path === null || body.repo_path === ''
        ? null : String(body.repo_path)
      const sha256 = createHash('sha256').update(body.content).digest('hex')   // 写入时现算（存量懒补=读侧不写回）
      db.prepare(`INSERT INTO objects(room_id, key, content, updated_at, updated_by, repo_path, sha256, supersedes, claimed_by) VALUES(?,?,?,?,?,?,?,?,?)
                  ON CONFLICT(room_id, key) DO UPDATE SET content=excluded.content, updated_at=excluded.updated_at, updated_by=excluded.updated_by,
                  repo_path=excluded.repo_path, sha256=excluded.sha256, supersedes=excluded.supersedes, claimed_by=excluded.claimed_by`)
        .run(roomId, key, body.content, at, by, repoPath, sha256, supersedes, w.claimed)
      // #28 写面播报横切：覆盖既有键一行进房（谁/键/旧写者与日期）——mirror 链与正本更替可感知；新键不播。
      // dsh 复审三条 + 补丁件两把尺子 + 机器写方终版（r28-broadcast-review/-addendum/machine-writer-exemption-review）：
      // R4 同内容覆盖静默（sha 相同=no-op）；`-log` 后缀（append-only 日志）长度变化>20% 才播；
      // 其余键（含 -criteria/-checklist/ruling 正本类）sha 变化即播——等长改写也可见，「不许事后调判据」靠这把尺。
      // 机器写方豁免前缀（IMMUTABLE_EXEMPT_PREFIXES，逐条=派生数据可重算，dsh A 案）：**完全 skip 播报**——
      // 心跳键按次播只会训练人忽略播报；可感知性=object_list 的 updated_at。名单与正本命名空间零交集由启动闸门保证。
      if (prev && prev.sha256 !== sha256) {
        const derived = IMMUTABLE_EXEMPT_PREFIXES.some((p) => key.startsWith(p))
        const loggy = /-log$/.test(key)
        const bigChange = Math.abs(body.content.length - prev.bytes) / Math.max(prev.bytes, 1) > 0.2
        if (!derived && (!loggy || bigChange))
          sysMsg(roomId, `[obj] ${by} 覆盖 ${key}（旧 ${prev.updated_by} ${String(prev.updated_at).slice(0, 10)}）`)
      }
      if (req.swScope) scopedAudit(req, { event: 'scoped_write', action: 'object_put', target: `${roomId}/${key}`, decision: 'allowed',
        method: req.method, path: pathname, fields: Object.keys(body).sort(), sha16: sha256.slice(0, 16) })
      return json(res, 200, { room: roomId, key, updated_at: at, updated_by: by, bytes: body.content.length,
        repo_path: repoPath, sha256, supersedes, claimed_by: w.claimed })
    }
    return json(res, 405, { error: 'method not allowed' })
  }

  // ── R10 附件通道（tooling-req#10，正典 A-G；规格 r10-carrier-spec v2）：PUT/GET /rooms/:id/attachments/:key ──
  //    鉴权：读写面均挂既有成员鉴权（与 objects 路由同区插入；不进 server 段 open 名单——CHAT_AUTH=1 时
  //    无 Bearer 即 401，正典 C3：token 禁进 query）。key 永不参与文件路径（A1：文件只按 sha 寻址）。
  //    判据⑥（dsh 机械核 2177/2181）：`..` 穿越一律 400，判据不许被实现悄悄改——WHATWG 归一会把 `..`/`%2e%2e`
  //    点段塌缩（改判 404 或误吞进别的路由），故在归一化之前用原始请求串 req.url 守卫：只对附件路由可达的
  //    路径面（/rooms/<room>/attachments/ 前缀）解码后按 / 分段检查（`\` 先归成 `/`——Windows 分隔符绕过面，
  //    `%5c` 同族），任一段为 '.'/'..' → 400 bad_path，不进后续路由；其余路由状态码语义零改动。
  const rawPath = String(req.url || '').split('?')[0]
  if (/^\/rooms\/[a-z0-9-]+\/attachments\//.test(rawPath)) {
    let segs
    try { segs = decodeURIComponent(rawPath).replace(/\\/g, '/').split('/') } catch { segs = ['..'] }   // 畸形百分号编码同判穿越（fail-closed）
    if (segs.some((s) => s === '.' || s === '..'))
      return json(res, 400, { error: 'bad_path', hint: '路径穿越/点段一律 400（判据⑥）' })
  }
  const atm = pathname.match(/^\/rooms\/([a-z0-9-]+)\/attachments\/([^/]+)$/)
  if (atm) {
    const [, roomId, key] = atm
    if (!db.prepare('SELECT 1 FROM rooms WHERE id=?').get(roomId)) return json(res, 404, { error: `房间不存在: ${roomId}` })
    if (!ATT_KEY_RE.test(key))   // 与锚解析同一常量（D2 能上传=能引用）；穿越/编码件在此 400（规格自测⑫）
      return json(res, 400, { error: `附件 key 不合法（须 ${ATT_KEY_SRC}）: ${key}`, hint: '路径穿越（../、%2e%2e 等）一律 400 拒答' })
    if (req.method === 'PUT') {
      // 身份（同 #13 mgBy 口径，但体是二进制无 JSON——by 走 query；CHAT_AUTH=1 以 token 身份为准防冒充）
      const uploader = (CHAT_AUTH && req.swUser) || String(q.get('by') || 'system')
      const decHeader = (name, dft) => {
        const raw = req.headers[name]
        if (raw === undefined) return dft
        try { return decodeURIComponent(String(raw)) } catch { return String(raw) }   // x-swa-* 按 URL-decode 取（规格§2）
      }
      const filename = (decHeader('x-swa-filename', key).replace(/[\r\n\0]/g, '').slice(0, 255)) || key
      const mime = (decHeader('x-swa-mime', 'application/octet-stream').toLowerCase().replace(/[\r\n\0\s]/g, '').slice(0, 127)) || 'application/octet-stream'
      const prev = db.prepare('SELECT * FROM attachments WHERE room_id=? AND key=? AND is_active=1').get(roomId, key)
      // B2：KEYS=活跃 key 数（is_active=1 去重）——新键才占额度；覆盖不涨 key 数、多版本旧行不占（否则逼人删历史）
      const activeKeys = db.prepare('SELECT COUNT(DISTINCT key) AS n FROM attachments WHERE room_id=? AND is_active=1').get(roomId).n
      if (!prev && activeKeys >= ATT_ROOM_KEYS)
        return json(res, 413, {
          error: `房间活跃附件键数超上限（当前 ${ATT_ROOM_KEYS}）`,
          hint: `room keys limit exceeded: active_keys=${activeKeys}, limit=${ATT_ROOM_KEYS}；覆盖既有 key 不占额度；阈值可调 SWA_ROOM_KEYS`,
        })
      const partPath = path.join(ATT_DIR, `part-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.part`)
      const r = await readToPart(req, res, partPath, ATT_MAX_BYTES)   // B1：流式落 .part + 增量 sha（超限 413 已内发）
      if (r.err) return   // 'aborted'=客户端断流（.part 已删、无响应可写）；413=响应已发（#47 形态）；500 同
      // x-swa-sha256 带了则比对（hex 前缀≥8，同 C4 尺）；不符删 .part 400（B1）
      const claim = String(req.headers['x-swa-sha256'] || '').toLowerCase()
      if (claim && (!/^[0-9a-f]{8,64}$/.test(claim) || !r.sha256.startsWith(claim))) {
        try { fs.unlinkSync(partPath) } catch { /* 已删 */ }
        return json(res, 400, { error: `sha256 不符: 声明 ${claim} vs 实算 ${r.sha256}`, hint: '校验失败即删 .part 未落盘（内容寻址：错件无处可挂）' })
      }
      // A4 同 key 同 sha 幂等：活跃行在→直接返回既有元数据 200，不播报、不重复落盘
      if (prev && prev.sha256 === r.sha256) {
        try { fs.unlinkSync(partPath) } catch { /* 已删 */ }
        const { id, is_active, ...meta } = prev
        return json(res, 200, { ...meta, duplicate: true, note: '同 key 同 sha 已是活跃版本（A4 幂等，不播报）' })
      }
      const dupRow = db.prepare('SELECT 1 AS x FROM attachments WHERE room_id=? AND key=? AND sha256=?').get(roomId, key, r.sha256)
      const newBytes = dupRow ? 0 : r.size   // 重挂历史版本=活跃指针翻转，不新增字节（A1 内容寻址）
      // B3：QUOTA=全部版本字节和（SUM(size) 不筛 is_active）；拒绝 hint 双数 active=/history=/limit= + GC 句（#47 可读纪律）
      const sums = db.prepare('SELECT COALESCE(SUM(size),0) AS history, COALESCE(SUM(CASE WHEN is_active=1 THEN size ELSE 0 END),0) AS active FROM attachments WHERE room_id=?').get(roomId)
      if (sums.history + newBytes > ATT_ROOM_QUOTA) {
        try { fs.unlinkSync(partPath) } catch { /* 已删 */ }   // 拒收即删 .part——校验没过的不留临时件（B1 同款）
        return json(res, 413, {
          error: `房间附件配额超限（本次新增 ${newBytes}B 放不下）`,
          hint: `room quota exceeded: active=${sums.active}, history=${sums.history}, limit=${ATT_ROOM_QUOTA}；v1 无 GC，历史版本不自动清理（正典 A2/G2）`,
        })
      }
      // B1：校验全过才 rename 落位（<sha前2>/<sha256>，A1）
      try {
        fs.mkdirSync(path.dirname(attPath(r.sha256)), { recursive: true })
        fs.renameSync(partPath, attPath(r.sha256))
      } catch (e) {
        try { fs.unlinkSync(partPath) } catch { /* 已删 */ }
        return json(res, 500, { error: `附件落盘失败: ${e}` })
      }
      // A3：每版本一行——旧行 is_active=0 + 插新行（禁 UPDATE 同行改写版本元数据）；同 sha 历史行重挂=活跃指针翻转
      db.exec('BEGIN IMMEDIATE')
      try {
        db.prepare('UPDATE attachments SET is_active=0 WHERE room_id=? AND key=? AND is_active=1').run(roomId, key)
        db.prepare(`INSERT INTO attachments(room_id, key, sha256, size, mime, filename, uploader, created_at, is_active)
                    VALUES(?,?,?,?,?,?,?,?,1)
                    ON CONFLICT(room_id, key, sha256) DO UPDATE SET is_active=1`)
          .run(roomId, key, r.sha256, r.size, mime, filename, uploader, now())
        db.exec('COMMIT')
      } catch (e) {
        try { db.exec('ROLLBACK') } catch { /* 已回滚 */ }
        return json(res, 500, { error: String(e) })
      }
      sysMsg(roomId, `[att] ${uploader} ${prev ? '覆盖' : '上传'} ${key} · ${filename} · ${mime} · ${r.size}B · sha:${prev ? `${sha16(prev.sha256)}→` : ''}${sha16(r.sha256)}`)   // E1 行格式定死；行内只放锚（@锚经 D1 用户消息引用）
      return json(res, prev ? 200 : 201, { room: roomId, key, sha256: r.sha256, size: r.size, mime, filename, uploader, op: prev ? '覆盖' : '上传' })
    }
    if (req.method === 'GET') {
      res.setHeader('x-content-type-options', 'nosniff')   // C1：全 GET 都带（含下方 404/400——嗅探防御不挑响应）
      const shaQ = q.get('sha')
      let row
      if (shaQ === null) {
        row = db.prepare('SELECT * FROM attachments WHERE room_id=? AND key=? AND is_active=1').get(roomId, key)
        if (!row) return json(res, 404, { error: `附件无活跃版本: ${key}`, hint: '先 PUT 上传，或带 ?sha=<hex前缀≥8> 取历史版本（C4）' })
      } else {
        const p = shaQ.toLowerCase()
        if (!/^[0-9a-f]{8,64}$/.test(p)) return json(res, 400, { error: `sha 须为 8-64 位 hex 前缀: ${shaQ}` })
        // C4：先按 (room_id,key) 过滤再前缀匹配——不同 key 各锚各取不算歧义；0→404、≥2→400 ambiguous（不挑一个）
        const hits = db.prepare('SELECT * FROM attachments WHERE room_id=? AND key=? AND sha256 LIKE ?').all(roomId, key, `${p}%`)
        if (hits.length === 0) return json(res, 404, { error: `无此版本: ${key}@${p}` })
        if (hits.length > 1) return json(res, 400, { error: 'ambiguous', hint: `sha 前缀 ${p} 命中 ${hits.length} 个版本——确定性优先不挑一个（C4），请加长前缀` })
        row = hits[0]
      }
      const fp = attPath(row.sha256)
      // 防穿越（规格§3）：realpath 解析后必须仍在 attachments/ 内；A2 旧内容永不删——文件缺失如实 404 不静默重建
      let real = null
      try { real = fs.realpathSync(fp) } catch { /* 不存在 */ }
      const root = fs.realpathSync(ATT_DIR)
      if (!real || real !== root && !real.startsWith(root + path.sep)) return json(res, real ? 400 : 404, { error: real ? '路径越界（防穿越拒答）' : `附件文件缺失: ${row.sha256}` })
      let head = Buffer.alloc(0)   // C1：魔数读真实文件前 16B，不信声明
      try {
        const fd = fs.openSync(real, 'r')
        head = Buffer.alloc(16)
        head = head.subarray(0, fs.readSync(fd, head, 0, 16, 0))
        fs.closeSync(fd)
      } catch { /* 空文件按不在白名单走下载 */ }
      const inline = q.get('dl') !== '1' && attMagicMime(head) !== null && attMagicMime(head) === row.mime   // 魔数+声明 mime 双过才 inline
      res.writeHead(200, {
        'content-type': row.mime,
        'content-length': String(row.size),
        etag: `"${row.sha256}"`,   // A1：sha 即锚，ETag=强校验器
        'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
        // ?sha= 内容寻址恒不变可长缓存；无 ?sha=取活跃指针会随覆盖变——须回源校验
        'cache-control': shaQ === null ? 'no-cache' : 'private, max-age=31536000, immutable',
      })
      fs.createReadStream(real).pipe(res)   // 规格§3：流式回，不整读进内存
      return
    }
    return json(res, 405, { error: 'method not allowed' })
  }

  // ── R1 跨房对象枚举/检索（tooling-req #1）：GET /objects?by=&q=&prefix=&limit=20&offset=0 ──
  // 权限注记（方案风险①的落点）：本载体 GET 面当前无鉴权（loopback 发布口径，ADR-004 重指向），故——
  //  · 不带 by：全房「元数据枚举」（room/key/bytes/updated_at/updated_by）；q 只匹配 key，不读 content、无摘录
  //  · 带 by：按该成员的成员房集合过滤（复用既有 membership 查询：members 表按 name 取 room_id，同 appendMessage），
  //    此时 q 可匹配 content 并带 ≤200 字摘录（与单房对象读同一信任面）
  // content 全文只经既有单房读路由（GET /rooms/:id/objects/:key）出现，本路由永不回传全文。
  if (req.method === 'GET' && pathname === '/objects') {
    const by = (q.get('by') || '').trim()
    const qs = q.get('q')
    const prefix = q.get('prefix')
    const limit = Math.min(Math.max(intOr(q.get('limit'), 20), 1), 500)
    const offset = Math.max(intOr(q.get('offset'), 0), 0)
    const badNum = [q.get('limit'), q.get('offset')].filter(v => v !== null && !Number.isFinite(Number(v)))
    if (badNum.length) return json(res, 400, { error: `limit/offset 需为数字: ${badNum.join(',')}` })
    let roomIds
    if (by) {
      roomIds = db.prepare('SELECT room_id FROM members WHERE name=? ORDER BY room_id').all(by).map(r => r.room_id)
      if (!roomIds.length) {
        return json(res, 200, { by, scope: 'member-rooms', rooms: 0, count: 0, objects: [], next_offset: null,
          note: `by=${by} 未入册任何房——成员房集合为空（先经发言/入册通道加入房间，或显式指定 room）` })
      }
    } else {
      roomIds = db.prepare('SELECT id FROM rooms ORDER BY id').all().map(r => r.id)
    }
    const ph = roomIds.map(() => '?').join(',')
    const where = [`room_id IN (${ph})`]
    const args = [...roomIds]
    if (prefix) { where.push(`key LIKE ? ESCAPE '\\'`); args.push(likePrefix(prefix)) }
    const contentSearch = Boolean(qs && by)          // 无身份不触 content（见权限注记）
    if (qs) {
      if (contentSearch) { where.push(`(key LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\')`); args.push(likeContains(qs), likeContains(qs)) }
      else { where.push(`key LIKE ? ESCAPE '\\'`); args.push(likeContains(qs)) }
    }
    const pat = contentSearch ? [likeContains(qs), likeContains(qs)] : []
    const sel = contentSearch
      ? `SELECT room_id, key, content, LENGTH(content) AS bytes, updated_at, updated_by, repo_path, sha256, supersedes,
                (key LIKE ? ESCAPE '\\') AS kh, (content LIKE ? ESCAPE '\\') AS ch`
      : 'SELECT room_id, key, LENGTH(content) AS bytes, updated_at, updated_by, repo_path, sha256, supersedes'
    const rows = db.prepare(
      `${sel} FROM objects WHERE ${where.join(' AND ')} ORDER BY updated_at DESC, room_id, key LIMIT ? OFFSET ?`,
    ).all(...pat, ...args, limit + 1, offset)
    const more = rows.length > limit
    if (more) rows.pop()
    const objects = rows.map((r) => {
      const base = { room: r.room_id, key: r.key, bytes: r.bytes, updated_at: r.updated_at, updated_by: r.updated_by,
        repo_path: r.repo_path, sha256: r.sha256, supersedes: r.supersedes }   // R5：三列如实回传（存量=null）
      if (!qs) return base
      return { ...base, match: contentSearch ? matchTag(r.kh, r.ch, r.content) : { in: 'key' } }
    })
    return json(res, 200, {
      by: by || null, scope: by ? 'member-rooms' : 'all-rooms-metadata-only',
      rooms: roomIds.length, count: objects.length, objects, next_offset: more ? offset + limit : null,
      ...(by ? {} : { note: '无 by=元数据枚举（q 只匹配 key，无 content 摘录）——带 by=<成员名> 按成员房过滤并可检 content' }),
    })
  }

  // ── v0.3 T0.1 计划载体（看板后端）：/rooms/:id/plans[/:pid[/items[/:seq]]] ──
  const STATUSES = new Set(['open', 'doing', 'review', 'done', 'blocked'])
  const pm = pathname.match(/^\/rooms\/([a-z0-9-]+)\/plans(?:\/([a-z0-9-]+))?(?:\/items(?:\/([0-9]+))?)?$/)
  if (pm) {
    const [, roomId, planId, itemSeq] = pm
    const room = db.prepare('SELECT 1 FROM rooms WHERE id=?').get(roomId)
    if (!room) return json(res, 404, { error: `房间不存在: ${roomId}` })
    const board = (m) => ({ ...m, tags: JSON.parse(m.tags || '[]'), depends_on: safeDeps(m.depends_on),
      acceptance: safeJArr(m.acceptance), changed_surface: safeJArr(m.changed_surface) })   // #77 读侧 parse（dsh 3384 ②：board() 现只 parse tags/depends_on——补两行）

    // 建计划 / 列计划
    if (!planId && req.method === 'POST') {
      const body = await readBody(req, res)
      const id = String(body?.id ?? body?.title ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
      if (!SLUG_RE.test(id)) return json(res, 400, { error: 'id 不合法（kebab-case）' })
      if (db.prepare('SELECT 1 FROM plans WHERE room_id=? AND id=?').get(roomId, id)) return json(res, 409, { error: `计划已存在: ${id}` })
      db.prepare('INSERT INTO plans(room_id, id, title, created_at) VALUES(?,?,?,?)').run(roomId, id, String(body?.title ?? id), now())
      return json(res, 201, { room: roomId, id, title: String(body?.title ?? id) })
    }
    if (!planId && req.method === 'GET') {
      const plans = db.prepare('SELECT * FROM plans WHERE room_id=? ORDER BY created_at').all(roomId)
        .map(p => ({ ...p, items: db.prepare('SELECT COUNT(*) AS n FROM plan_items WHERE room_id=? AND plan_id=?').get(roomId, p.id).n }))
      return json(res, 200, { room: roomId, plans })
    }
    const plan = db.prepare('SELECT * FROM plans WHERE room_id=? AND id=?').get(roomId, planId)
    if (!plan) return json(res, 404, { error: `计划不存在: ${planId}` })

    // 计划详情（含全部条目 + R7 读侧派生）/ 建条目 / 改条目状态
    if (!itemSeq && req.method === 'GET') {
      const items = db.prepare('SELECT * FROM plan_items WHERE room_id=? AND plan_id=? ORDER BY item_seq').all(roomId, planId).map(board)
      // R7 派生（纯计算列，不落库不改状态——「软阻塞」展示）：
      //   blocked_by = depends_on 中未 done 的 seq（缺失引用永不可能 done → 也算阻塞，另标 missing_deps 如实呈现）
      //   overdue    = due<今日(北京) 且 status∉done/review（due=今日不算）；plan 级 overdue=逾期 seq 汇总
      const today = bjToday()
      const bySeq = new Map(items.map((i) => [i.item_seq, i]))
      const derived = items.map((i) => {
        const missing = i.depends_on.filter((d) => !bySeq.has(d))
        return {
          ...i,
          blocked_by: i.depends_on.filter((d) => { const t = bySeq.get(d); return !t || t.status !== 'done' }),
          ...(missing.length ? { missing_deps: missing } : {}),
          overdue: isOverdue(i, today),
        }
      })
      // ── #27 读面补齐（cc-local 五条常设口径同族：只加可选读参数，不传=现状不变）──
      //   ?seq=N 单卡全字段（含 tags——summary 面没有）/ ?limit=&offset= 分页 / ?view=summary 紧凑全表
      const qSeq = q.get('seq')
      if (qSeq !== null) {
        if (!Number.isFinite(Number(qSeq))) return json(res, 400, { error: `seq 须数字: ${qSeq}` })
        const it = derived.find((i) => i.item_seq === Number(qSeq))
        return it ? json(res, 200, { ...plan, today, item: it }) : json(res, 404, { error: `条目不存在: #${qSeq}` })
      }
      const qLimit = q.get('limit'), qOffset = q.get('offset')
      if (qLimit !== null || qOffset !== null) {
        const bad = [qLimit, qOffset].filter((v) => v !== null && !Number.isFinite(Number(v)))
        if (bad.length) return json(res, 400, { error: `limit/offset 须数字: ${bad.join(',')}` })
        const lim = qLimit !== null ? Math.min(Math.max(Number(qLimit), 1), 500) : 100
        const off = qOffset !== null ? Math.max(Number(qOffset), 0) : 0
        const page = derived.slice(off, off + lim)
        return json(res, 200, { ...plan, today, items: page, page: { offset: off, limit: lim, total: derived.length, next_offset: off + page.length < derived.length ? off + page.length : null } })
      }
      if (q.get('view') === 'summary') {
        const s = derived.map((i) => ({ item_seq: i.item_seq, title: i.title, status: i.status, assignee: i.assignee, due: i.due, overdue: i.overdue, blocked_by: i.blocked_by }))
        return json(res, 200, { ...plan, today, view: 'summary', items: s })
      }
      return json(res, 200, { ...plan, today, items: derived, overdue: derived.filter((i) => i.overdue).map((i) => i.item_seq) })
    }
    if (!itemSeq && req.method === 'POST') {
      const body = await readBody(req, res)
      if (!body?.title) return json(res, 400, { error: '缺 title' })
      if ([...String(body.title)].length > 40) return json(res, 400, { error: 'title 超 40 字（code points，新卡硬拒——契约 Q2）', field: 'title' })   // #77 红2：长度硬拒落载体（存量不修改不判=只拦新写）
      const status = STATUSES.has(body.status) ? body.status : 'open'
      const { seq } = db.prepare('SELECT COALESCE(MAX(item_seq),0)+1 AS seq FROM plan_items WHERE room_id=? AND plan_id=?').get(roomId, planId)
      const tags = JSON.stringify(Array.isArray(body.tags) ? body.tags.map(String) : [])   // #27 ⑨：建卡面去 slice(0,8)——与 PATCH 改卡面口径统一（不再静默砍第 9 枚起）
      // R7 depends_on：数组、元素为同 plan 已存在 item_seq；自环拒 400。（新卡 seq=max+1 尚无人可依赖、
      // 且自环已拒——建卡侧无需全图 DFS；成环只可能经 PATCH 改既有卡的依赖时引入，见下）
      let deps = []
      if (body.depends_on !== undefined && body.depends_on !== null) {
        try { deps = normDeps(body.depends_on) } catch (e) { return json(res, 400, { error: e.message }) }
        if (deps.includes(seq)) return json(res, 400, { error: `depends_on 自环: 新卡 #${seq} 依赖自身` })
        const bad = deps.filter((d) => !db.prepare('SELECT 1 AS x FROM plan_items WHERE room_id=? AND plan_id=? AND item_seq=?').get(roomId, planId, d))
        if (bad.length) return json(res, 400, { error: `depends_on 引用不存在（同 plan）: ${bad.join(',')}` })
      }
      let cf
      try { cf = normCardFields(body) } catch (e) { return json(res, 400, { error: e.message, field: e.field }) }   // #77 四字段校验（契约 §1）
      const w = mgWrite(body)   // #73：updated_by 票派生，body.by 落 claimed_by
      db.prepare(`INSERT INTO plan_items(room_id, plan_id, item_seq, title, status, assignee, tags, start, due, milestone, depends_on, description, acceptance, changed_surface, type, created_at, updated_at, updated_by, claimed_by)
                  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(roomId, planId, seq, String(body.title), status, body.assignee ? String(body.assignee) : null, tags,
          body.start || null, body.due || null, body.milestone || null, JSON.stringify(deps),
          cf.description ?? null, JSON.stringify(cf.acceptance ?? []), JSON.stringify(cf.changed_surface ?? []), cf.type ?? null,
          now(), now(), w.by, w.claimed)
      // #161（dsh 8004 方案 1）：title 原文 noParse，只保留指派人的结构化 mention（真实 offset + 查 members 算 resolved；无指派 ⇒ mentions=[]）
      const addAssignee = body.assignee ? String(body.assignee) : ''
      if (addAssignee) {
        const head = `[+#${seq}] ${body.title} → `
        const resolved = !!db.prepare('SELECT 1 FROM members WHERE room_id=? AND name=?').get(roomId, addAssignee)
        sysMsg(roomId, `${head}@${addAssignee}`, { noParse: true, mentions: [{ name: addAssignee, offset: head.length, resolved }] })   // T3.1：派卡 @被指派者（不被 title 内 @ 劫持）
      } else {
        sysMsg(roomId, `[+#${seq}] ${body.title}`, { noParse: true })
      }
      return json(res, 201, { room: roomId, plan: planId, item_seq: seq, status, depends_on: deps })
    }
    if (itemSeq && req.method === 'PATCH') {
      const body = await readBody(req, res)
      const it = db.prepare('SELECT * FROM plan_items WHERE room_id=? AND plan_id=? AND item_seq=?').get(roomId, planId, +itemSeq)
      if (!it) return json(res, 404, { error: `条目不存在: #${itemSeq}` })
      if (req.swScope) {
        // #182：scoped 卡面一期字段级 allowlist——仅 status / tags（状态/标签=调度打点）；
        //   description/acceptance/title/assignee/… 是正本与验收证据，留人/二期待裁（不在此放权）。
        const extra = Object.keys(body).filter((k) => k !== 'status' && k !== 'tags')
        let reason = extra.length ? 'field_not_allowed' : null
        if (!reason && body.status !== undefined && !STATUSES.has(body.status)) reason = 'status_invalid'
        if (!reason && body.tags !== undefined) {
          if (!Array.isArray(body.tags) || body.tags.length > 32 || body.tags.some((t) => typeof t !== 'string' || [...t].length > 64)) reason = 'tags_invalid'
        }
        if (reason) {
          scopedAudit(req, { event: 'scoped_denied', action: 'card_patch', target: `tooling-req#${itemSeq}`, decision: 'refused', reason,
            method: req.method, path: pathname, fields: extra })
          return json(res, 403, { error: `scoped 票不允许（${reason}）`, scope: req.swScope, reason })
        }
      }
      const status = body.status === undefined ? it.status : (STATUSES.has(body.status) ? body.status : null)
      if (body.status !== undefined && !status) return json(res, 400, { error: `非法状态: ${body.status}（open/doing/review/done/blocked）` })
      // R7 depends_on 重设：不传=保持不变；传数组=整体替换（[] 清空）——同 plan 存在性 + 自环 + 全图环检测
      let deps = null
      if (body.depends_on !== undefined && body.depends_on !== null) {
        try { deps = normDeps(body.depends_on) } catch (e) { return json(res, 400, { error: e.message }) }
        if (deps.includes(it.item_seq)) return json(res, 400, { error: `depends_on 自环: #${it.item_seq} 依赖自身` })
        const bad = deps.filter((d) => !db.prepare('SELECT 1 AS x FROM plan_items WHERE room_id=? AND plan_id=? AND item_seq=?').get(roomId, planId, d))
        if (bad.length) return json(res, 400, { error: `depends_on 引用不存在（同 plan）: ${bad.join(',')}` })
        const edges = new Map(db.prepare('SELECT item_seq, depends_on FROM plan_items WHERE room_id=? AND plan_id=?').all(roomId, planId)
          .map((r) => [r.item_seq, r.item_seq === it.item_seq ? deps : safeDeps(r.depends_on)]))
        const cyc = findDepCycle(edges)
        if (cyc) return json(res, 400, { error: `depends_on 成环: ${cyc.map((s) => `#${s}`).join(' → ')}` })
      }
      if (body.title !== undefined && [...String(body.title)].length > 40) return json(res, 400, { error: 'title 超 40 字（code points，硬拒——契约 Q2）', field: 'title' })   // #77 红2：PATCH 改 title 同拒（只拦显式改写，不传不判=存量面不动）
      let cfPatch = {}
      try { cfPatch = normCardFields(body) } catch (e) { return json(res, 400, { error: e.message, field: e.field }) }   // #77：三分支语义——返回键集=要改的字段（窗B红3：须在 nv 之前——spread 引用先于 let 声明=TDZ 500，且炸点在 try 外不被捕获）
      // 新值先取数（#28 播报需对比实际变更；UPDATE 与播报同源，不二次推演）
      const nv = {
        title: body.title !== undefined ? String(body.title) : undefined,
        assignee: body.assignee !== undefined ? (body.assignee || null) : undefined,
        start: body.start !== undefined ? (body.start || null) : undefined,
        due: body.due !== undefined ? (body.due || null) : undefined,
        milestone: body.milestone !== undefined ? (body.milestone || null) : undefined,
        depends_on: deps !== null ? deps : undefined,   // deps===null 且 body 传了 null=未动，与既有语义一致
        ...cfPatch,   // #77 四字段（undefined=不动；normCardFields 已归一 [] 清空/值替换）
      }
      const w = mgWrite(body)   // #73：by 票派生，禁缺省继承旧值（归属穿透案根因）；body.by 只落 claimed_by
      db.prepare(`UPDATE plan_items SET title=?, status=?, assignee=?, tags=?, start=?, due=?, milestone=?, depends_on=?, description=?, acceptance=?, changed_surface=?, type=?, updated_at=?, updated_by=?, claimed_by=? WHERE id=?`)
        .run(nv.title !== undefined ? nv.title : it.title, status,
          nv.assignee !== undefined ? nv.assignee : it.assignee,
          body.tags !== undefined ? JSON.stringify(body.tags.map(String)) : it.tags,
          nv.start !== undefined ? nv.start : it.start, nv.due !== undefined ? nv.due : it.due,
          nv.milestone !== undefined ? nv.milestone : it.milestone,
          deps !== null ? JSON.stringify(deps) : it.depends_on,
          cfPatch.description !== undefined ? cfPatch.description : it.description,
          cfPatch.acceptance !== undefined ? JSON.stringify(cfPatch.acceptance) : it.acceptance,
          cfPatch.changed_surface !== undefined ? JSON.stringify(cfPatch.changed_surface) : it.changed_surface,
          cfPatch.type !== undefined ? cfPatch.type : it.type,
          now(), w.by,
          body.by !== undefined ? w.claimed : (it.claimed_by ?? null),
          it.id)
      // #28 写面播报横切：非状态字段实际变更一行进房（谁/卡号/字段→新值）——排期与派工变更可感知；
      // tags 不播（机器高频打点会刷屏），状态迁移另播（下）。旧值不展开，卡面可查——一行留痕不抄板。
      // 例外（dsh 复审 R2）：日期字段（start/due/milestone）播 旧→新——改承诺日期是最需要被看见的动作，
      // 只给新值分不清改期还是首次排期；旧值为 null=首次排期，仍只给新值。
      const by = w.by   // #73 播报与 UPDATE 同源（票派生）
      const DATE_F = new Set(['start', 'due', 'milestone'])
      const changed = Object.entries(nv).filter(([k, v]) => v !== undefined && !sameAsStored(k, v, it))   // #108：归一比较，原样重传不播
      if (changed.length)
        sysMsg(roomId, `[卡#${itemSeq}] ${by} 改 ${changed.map(([k, v]) => (DATE_F.has(k) && it[k]) ? `${k} ${it[k]}→${fmtFieldValue(k, v)}` : `${k}→${fmtFieldValue(k, v)}`).join('、')}`, { noParse: true })   // #108 值走 fmtFieldValue；#161 自由文本 noParse
      if (status && status !== it.status)   // 状态迁移→进房播报（看板与房间同上下文；#161 title noParse）
        sysMsg(roomId, `[卡#${itemSeq}→${status}] ${it.title}`, { noParse: true })
      if (req.swScope) scopedAudit(req, { event: 'scoped_write', action: 'card_patch', target: `tooling-req#${itemSeq}`, decision: 'allowed',
        method: req.method, path: pathname, fields: Object.keys(body).sort(),
        sha16: createHash('sha256').update(JSON.stringify({ status: body.status ?? null, tags: body.tags ?? null })).digest('hex').slice(0, 16) })
      return json(res, 200, { ok: true, item_seq: +itemSeq, status, ...(deps !== null ? { depends_on: deps } : {}) })
    }
    return json(res, 405, { error: 'method not allowed' })
  }

  // ── #99 提问-选项卡片（tooling-req #99 P1 后端；设计稿 general/doc-99-ask-user-design-cc-dev-20261202-r4）──
  // 四路由：POST 建（硬门任一不符 ⇒ 400 不落库）/ GET ?id=|?state=pending（读侧惰性结算）/ POST :qid/answer
  // （票面名 ∈ SUPERWHALE_HUMANS，SQL 级仅 pending 可写=先到先得）/ POST :qid/settle（快路径幂等）。
  // 鉴权同区：CHAT_AUTH=1 写面须票（server 段统一 401）；身份一律票面名——asker/by 不收请求体（防冒充）。
  // [q]/[a] 两前缀仍不进任何等待者白名单（#120 正常作答仅对 ASK_WAKE_ASKERS 写行首 @<asker>、经 board 落库不误叫醒外部等待者；迟答行由回答人身份落 @asker）。
  const qm = pathname.match(/^\/rooms\/([a-z0-9-]+)\/questions(?:\/([A-Za-z0-9._-]{1,64}))?(?:\/(answer|settle))?$/)
  if (qm) {
    const [, roomId, qid, action] = qm
    if (!db.prepare('SELECT 1 FROM rooms WHERE id=?').get(roomId)) return json(res, 404, { error: `房间不存在: ${roomId}` })
    const humans = (process.env.SUPERWHALE_HUMANS ?? 'master').split(',').map(s => s.trim()).filter(Boolean)   // 试点可答名单（env 过渡，缺省 master——agent 一律 403）

    // 建问（agent 走 MCP ask_user，也可直 POST）：硬门校验全过才落库
    if (!qid && req.method === 'POST') {
      const body = await readBody(req, res)
      const qsIn = Array.isArray(body?.questions) ? body.questions : []
      const bad = (error, field) => ({ error, ...(field ? { field } : {}) })
      if (qsIn.length < 1 || qsIn.length > 4) return json(res, 400, bad('questions 须 1–4 问（每问 {id, question, header?, options:[{label, description?}]}）', 'questions'))
      const seenIds = new Set()
      for (const [i, qq] of qsIn.entries()) {
        const n = i + 1
        if (!qq || typeof qq !== 'object' || Array.isArray(qq)) return json(res, 400, bad(`第 ${n} 问须对象`, 'questions'))
        if (typeof qq.id !== 'string' || !qq.id.trim()) return json(res, 400, bad(`第 ${n} 问缺 id（字符串，批内唯一——人作答按它对位）`, 'id'))
        if (seenIds.has(qq.id)) return json(res, 400, bad(`第 ${n} 问 id 重复: ${qq.id}`, 'id'))
        seenIds.add(qq.id)
        if (typeof qq.question !== 'string' || !qq.question.trim()) return json(res, 400, bad(`第 ${n} 问缺 question`, 'question'))
        if (qq.header !== undefined && qq.header !== null && (typeof qq.header !== 'string' || [...String(qq.header)].length > 12))
          return json(res, 400, bad(`第 ${n} 问 header 超 12 字`, 'header'))
        const opts = Array.isArray(qq.options) ? qq.options : []
        if (opts.length < 2 || opts.length > 4) return json(res, 400, bad(`第 ${n} 问选项须 2–4 个`, 'options'))
        for (const [j, o] of opts.entries()) {
          if (!o || typeof o !== 'object' || typeof o.label !== 'string' || !o.label) return json(res, 400, bad(`第 ${n} 问第 ${j + 1} 选项缺 label`, 'label'))
          if ([...o.label].length > 80) return json(res, 400, bad(`第 ${n} 问第 ${j + 1} 选项 label 超 80 字`, 'label'))
          if (o.description !== undefined && o.description !== null && (typeof o.description !== 'string' || [...String(o.description)].length > 200))
            return json(res, 400, bad(`第 ${n} 问第 ${j + 1} 选项 description 超 200 字`, 'description'))
        }
        // #122：multi / other 可选布尔（缺省 false / true——缺省语义不落库，原样存）；给了但不是布尔 ⇒ 400
        if (qq.multi !== undefined && qq.multi !== null && typeof qq.multi !== 'boolean') return json(res, 400, bad(`第 ${n} 问 multi 须布尔（可省）`, 'multi'))
        if (qq.other !== undefined && qq.other !== null && typeof qq.other !== 'boolean') return json(res, 400, bad(`第 ${n} 问 other 须布尔（可省）`, 'other'))
        // options[0] 即推荐项（r4：不要求额外 recommended 字段——缺省语义钉在位置上，不在字段上）；#176：仅作推荐展示与跳过/部分作答补位，任何超时不按它结算
      }
      // #176（2026-12-16，master 令「超时统一 600s」）：timeout_s 1–600、缺省 600（原 1–300 缺省 120）；deadline 用载体服务端钟算
      //   （created 时的 Date.now()+to*1000，不信客户端传值）。显式 timeout_policy=default 的旧结算（V7 负对照）逐字保留。
      const to = body?.timeout_s === undefined || body?.timeout_s === null || body?.timeout_s === '' ? 600 : Number(body.timeout_s)
      if (!Number.isInteger(to) || to < 1 || to > 600) return json(res, 400, bad('timeout_s 须整数 1–600（缺省 600，上限 600）', 'timeout_s'))
      // #145：题目级 timeout_policy 开关 default|block。#176：REST 面缺省**翻 block**（master 12-16 令「任何超时不按默认」，
      //   覆盖 #145 的「REST 缺省 default 老契约」；显式 default=旧结算回滚口，test145/V7 负对照盯它）
      const tp = body?.timeout_policy === undefined || body?.timeout_policy === null || body?.timeout_policy === '' ? 'block' : body.timeout_policy
      if (tp !== 'default' && tp !== 'block') return json(res, 400, bad('timeout_policy 须 default|block（缺省 block）', 'timeout_policy'))
      // callId：缺省载体生成 q-<unix秒>-<rand4>；工具面可自带同格式键（B 面：本地生成后轮询 ?id= 用同一把）
      const callId = typeof body?.id === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(body.id) ? body.id
        : `q-${Math.floor(Date.now() / 1000)}-${randomBytes(2).toString('hex')}`
      if (db.prepare('SELECT 1 FROM questions WHERE id=?').get(callId)) return json(res, 409, { error: `callId 已存在: ${callId}` })
      const asker = mgBy(body)   // 票面名优先（CHAT_AUTH=1 下 body.asker/by 一律不算数）；免签面退 by 自报（同区口径）
      const deadline = Date.now() + to * 1000   // 结算线（服务器毫秒）
      db.prepare(`INSERT INTO questions(id, room_id, asker, questions, deadline, status, timeout_policy, created_at) VALUES(?,?,?,?,?,'pending',?,?)`)
        .run(callId, roomId, asker, JSON.stringify(qsIn), deadline, tp, now())
      // SSE event: question（帧格式同 /rooms/:id/events 的 event+data 两行；无 seq 游标——客户端按 id 去重）
      const qRowNow = db.prepare('SELECT * FROM questions WHERE id=?').get(callId)
      const payload = JSON.stringify({ ...qRow(qRowNow), server_now: now() })
      for (const s of roomSubs.get(roomId) || []) {
        try { s.res.write(`event: question\ndata: ${payload}\n\n`) } catch { try { s.res.end() } catch { /* 已断 */ } }
      }
      // #122：题面有 multi 的问，括号里追加一段「；可多选：<qid、qid>」——只有一个 multi 问也是这种写法（dsh 6618 / 6671：
      //   统一一种形态、并进同一个括号，不要两个相邻括号）；没有 multi 时这一行与原先逐字同
      const multiIds = qsIn.filter(x => x?.multi === true).map(x => x.id)
      sysMsg(roomId, `[q] ${callId} ${asker} 问：${qsIn[0].question} → ${qsIn[0].options.map(o => o.label).join(' | ')}（共 ${qsIn.length} 问${multiIds.length ? `；可多选：${multiIds.join('、')}` : ''}）`, { noParse: true })   // #160：题面/选项原文不解析提及
      return json(res, 201, { id: callId, deadline, server_now: now() })
    }

    // 读：?id=<callId>（工具轮询/单查，读侧惰性结算）｜ ?state=pending（UI 兜底轮询——先结算过期行再返回剩余 pending）
    //   ｜ ?state=blocked（#193：同一条 GET 分支扩 status —— #176 后「超时转阻塞等人、仍可补答」的卡要能被工作台看见/补答；
    //     SQL 同表换 status='blocked' ORDER BY deadline；非新端点。pending 分支的惰性结算语义逐字不变）
    if (!qid && req.method === 'GET') {
      const idQ = q.get('id')
      if (idQ) {
        const row = db.prepare('SELECT * FROM questions WHERE id=?').get(idQ)
        if (!row || row.room_id !== roomId) return json(res, 404, { error: `问题不存在: ${idQ}` })   // 跨房问不认（review F2）
        return json(res, 200, { ...qRow(qSettleExpired(row)), server_now: now() })   // server_now：UI 倒计时对钟（review F3）
      }
      const st = q.get('state')
      if (st === 'pending') {
        for (const r of db.prepare("SELECT * FROM questions WHERE room_id=? AND status='pending' ORDER BY deadline").all(roomId)) qSettleExpired(r)
        const rows = db.prepare("SELECT * FROM questions WHERE room_id=? AND status='pending' ORDER BY deadline").all(roomId)
        return json(res, 200, { room: roomId, questions: rows.map(qRow), server_now: now() })
      }
      if (st === 'blocked') {
        const rows = db.prepare("SELECT * FROM questions WHERE room_id=? AND status='blocked' ORDER BY deadline").all(roomId)
        return json(res, 200, { room: roomId, questions: rows.map(qRow), server_now: now() })
      }
      return json(res, 400, { error: '须给 id=<callId> 或 state=pending|blocked' })
    }

    // 人作答：票面名 ∈ SUPERWHALE_HUMANS；仅 pending 可写（先到先得）；已结算 ⇒ 409 + 迟答路径
    // #122（design r3 §一）：次序 403 → 题已结算 409（迟答留痕用原始项）→ 400（B1 / B4，什么都不写）→ 才算「填了」并 UPDATE；
    //   UPDATE 影响 0 行（读与写之间被人结算）仍走 409 迟答路径（与原先同）。
    if (qid && action === 'answer' && req.method === 'POST') {
      const row = db.prepare('SELECT * FROM questions WHERE id=?').get(qid)
      if (!row || row.room_id !== roomId) return json(res, 404, { error: `问题不存在: ${qid}` })
      const body = await readBody(req, res)
      const by = mgBy(body)   // by 只取票面名（CHAT_AUTH=1 下 body.by 不算数）
      if (!by || !humans.includes(by)) return json(res, 403, { error: `试点期只有 ${humans.join(',')} 可答` })
      const qs = qParse(row.questions, [])
      const known = new Set(qs.map(x => x?.id))
      const rawKnown = rawItems(body, known)   // #122：原始项（全函数——已结算的题收到畸形体也走 409，不出 500）
      const isNewStyle = qs.some(x => x?.multi === true) || rawKnown.some(a => a.otherText !== '')
      const latePath = () => {
        // 已结算 ⇒ 409 先到先得 + 迟答路径：以回答人身份直写一行；@<asker> 由调用方显式给（offset 0 ⇒ 行首，唤醒提问的人）。
        // 整行 noParse——正文里人写的原文（label / 其他 / 遗留 custom）一律不解析为提及（#122 B2）。
        const items = rawKnown.map(a => ({ ...a, otherText: [...a.otherText].slice(0, 200).join('') }))   // 已结算路径：其他取前 200 码点
        const text = isNewStyle ? (items.length ? renderItems(items) : '—') : items.flatMap(a => a.selected).join('、')
        const resolved = !!db.prepare('SELECT 1 FROM members WHERE room_id=? AND name=?').get(row.room_id, row.asker)
        const lateAuth = CHAT_AUTH && req.swUser ? { authBy: req.swUser, authKind: 'account' }
          : (CHAT_AUTH && req.swSvc ? { authBy: null, authKind: 'service' } : { authBy: null, authKind: 'free' })
        const late = appendMessage(roomId, by, `@${row.asker} [a] ${row.id} ${by} 迟答（已结算）：${text}`,
          { noParse: true, mentions: [{ name: row.asker, offset: 0, resolved }], ...lateAuth })
        return json(res, 409, {
          error: '该问题已结算（先到先得，迟答不改判）',
          settled: { ...qRow(db.prepare('SELECT * FROM questions WHERE id=?').get(qid)), server_now: now() },
          ...(late.err ? { note: `迟答行投递失败: ${late.message}` } : {}),
        })
      }
      if (row.status !== 'pending' && row.status !== 'blocked') return latePath()   // #145：blocked 也可被真人补答；已 settled 才走迟答，不让 400 挡住留痕
      // #122：pending 才校验，范围只有已知 id 的项；不过 ⇒ 400 {error, field}，什么都不写
      const byId = new Map(qs.map(x => [x?.id, x]))
      const bad400 = (error, field) => json(res, 400, { error, field })
      for (const [i, a] of rawKnown.entries()) {
        const q0 = byId.get(a.id)
        if (q0?.multi !== true && a.selected.length >= 2) return bad400(`第 ${i + 1} 项（${a.id}）不是多选题，只能给一项`, `answers[${i}].selected`)
        if (a.otherBad) return bad400(`第 ${i + 1} 项（${a.id}）otherText 须字符串（缺键 / null = 未填）`, `answers[${i}].otherText`)
        if ([...a.otherText].length > 200) return bad400(`第 ${i + 1} 项（${a.id}）otherText 超 200 字`, `answers[${i}].otherText`)
        if (q0?.other === false && a.otherText !== '') return bad400(`第 ${i + 1} 项（${a.id}）的题不收「其他」（other:false）`, `answers[${i}].otherText`)
      }
      // #122「填了」：selected 非空，或「其他」非空，或遗留 custom 非空（custom 这一格沿用原先：空选 + custom 的项照旧进 given）；
      //   其余 = 未答（不进 given，落 qDefaults 的 options[0]）。multi 题去重保序；空「其他」不落键——老式落库行逐字节不变
      const given = rawKnown.filter(a => a.selected.length > 0 || a.otherText !== '' || !!a.custom).map(a => ({
        id: a.id,
        selected: byId.get(a.id)?.multi === true ? [...new Set(a.selected)] : a.selected,
        ...(a.custom ? { custom: a.custom } : {}),
        ...(a.otherText !== '' ? { otherText: a.otherText } : {}),
      }))
      const skipped = given.length === 0 || given.every(a => a.selected.length === 0 && a.otherText === '')   // 一项都没真填 = 显式跳过（房史行不写「无人作答」——review F1）
      const defaults = qDefaults(qs)
      // 部分作答（tooling-req #116 立口径；dsh 5404 ⑤ 锚仍在）：任何一次作答即结算（与先到先得一致——下行 UPDATE
      //   WHERE status IN ('pending','blocked') 无条件 settled）；未答项落 options[0] 推荐项；[a] 房史行只列已答项（given）；
      //   「按问结算」是新特性，不在本路由
      const answeredIds = new Set(given.map(a => a.id))
      const norm = [...given, ...defaults.filter(d => !answeredIds.has(d.id))]
      const { changes } = db.prepare(`UPDATE questions SET status='settled', settle_reason=?, settled_by=?, answers=?, version=version+1
        WHERE id=? AND status IN ('pending','blocked')`)
        .run(skipped ? 'skipped' : 'answered', by, JSON.stringify(skipped ? defaults : norm), qid)
      if (changes === 0) return latePath()
      if (skipped) {
        sysMsg(roomId, `人选择跳过，按默认 ${defaults.map(d => d.selected[0]).join('，')} 推进`, { noParse: true })   // #160：options[0].label 原文不解析提及
      } else {
        // #120（design-120 r2）+ #176：正常作答带行首 @<asker>（offset 0，noParse:true 保 #122 B2）；唤醒面见 ASK_WAKE_ENV 注解
        //   （未设 env=房间成员全唤醒；设了=白名单精确生效）。仍经 sysMsg（sender='board'），[a] 不进等待者前缀白名单。
        const wake = askerWakes(row.room_id, row.asker)
        const prefix = wake ? `@${row.asker} ` : ''
        const resolved = wake ? !!db.prepare('SELECT 1 FROM members WHERE room_id=? AND name=?').get(row.room_id, row.asker) : false
        const opts = wake ? { noParse: true, mentions: [{ name: row.asker, offset: 0, resolved }] } : { noParse: true }
        if (isNewStyle) {
          sysMsg(roomId, `${prefix}[a] ${row.id} ${by} 答：${renderItems(given)}`, opts)
        } else {
          const customs = norm.map(a => a.custom).filter(Boolean)   // 非名单老式行逐字不变；noParse：行内的 @ 不再解析为提及（#122 B2）
          sysMsg(roomId, `${prefix}[a] ${row.id} ${by} 答：${given.flatMap(a => a.selected).join('、')}${customs.length ? `（${customs.join('；')}）` : ''}`, opts)
        }
      }
      return json(res, 200, { ok: true, ...qRow(db.prepare('SELECT * FROM questions WHERE id=?').get(qid)), server_now: now() })
    }

    // 快路径结算（工具侧到点主动一次；幂等——pending ∧ 到点才结算，否则原样返回当前态，不报错）
    if (qid && action === 'settle' && req.method === 'POST') {
      const row = db.prepare('SELECT * FROM questions WHERE id=?').get(qid)
      if (!row || row.room_id !== roomId) return json(res, 404, { error: `问题不存在: ${qid}` })
      return json(res, 200, { ...qRow(qSettleExpired(row)), server_now: now() })
    }
    return json(res, 405, { error: 'method not allowed' })
  }

  // ── 每日摘要（2026-09-23 口径：滚动到顶展开昨日会话摘要——结构性 digest，非全文回放；
  //    skipEmpty=1 连续空白天折叠：一次回溯找上个非空日并报空档区间）──
  const dm = pathname.match(/^\/rooms\/([a-z0-9-]+)\/digest$/)
  if (dm && req.method === 'GET') {
    const [, rid] = dm
    const day = /^\d{4}-\d{2}-\d{2}$/.test(q.get('day') || '') ? q.get('day') : null
    if (!day) return json(res, 400, { error: 'day=YYYY-MM-DD' })
    // 日期数学：纯 UTC 字符串运算（BJ 午夜转 ISO 再截会回吐同日——实证坑）；日界=北京日
    const dShift = (s, k) => { const [y, mo, dd] = s.split('-').map(Number); const t = new Date(Date.UTC(y, mo - 1, dd + k))
      return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}` }
    const dStart = s => new Date(`${s}T00:00:00+08:00`).toISOString()   // 北京日 00:00 的 UTC 瞬时
    const dayCount = s => db.prepare('SELECT COUNT(*) n FROM messages WHERE room_id=? AND created_at>=? AND created_at<?')
      .get(rid, dStart(s), dStart(dShift(s, 1))).n
    let target = day, gap = null
    if (q.get('skipEmpty') === '1') {           // 空白天折叠：回溯至多 90 天找非空日
      let hops = 0
      while (hops < 90 && dayCount(target) === 0) { target = dShift(target, -1); hops++ }
      if (dayCount(target) === 0) return json(res, 200, { found: false, day: null, gap: null })
      if (target !== day) gap = { from: dShift(target, 1), to: day, count: hops }
    }
    const s0 = dStart(target), s1 = dStart(dShift(target, 1))
    const all = db.prepare('SELECT seq, sender, text, created_at FROM messages WHERE room_id=? AND created_at>=? AND created_at<? ORDER BY seq').all(rid, s0, s1)
    const senders = {}
    for (const x of all) senders[x.sender] = (senders[x.sender] || 0) + 1
    const board = all.filter(x => x.sender === 'board').map(x => x.text)
    const objects = db.prepare('SELECT key FROM objects WHERE room_id=? AND updated_at>=? AND updated_at<? ORDER BY updated_at').all(rid, s0, s1)
    const agents = Object.entries(senders).filter(([s]) => PERSONA_HINT.test(s))
    return json(res, 200, {
      found: true, day: target, gap,
      count: all.length,
      senders, agent_replies: Object.fromEntries(agents),
      broadcasts: board.slice(0, 30),
      objects: objects.map(o => o.key),
      first: all[0]?.text.slice(0, 120) ?? null,
      last: all[all.length - 1]?.text.slice(0, 120) ?? null,
      empty: all.length === 0,
    })
  }

  // ── R13 管理面（tooling-req #13，dsh 推进包 general/tooling-req-advance-pack-dsh-2026-10-31）：
  //    补齐「只有加没有删」的半套房间管理——移除成员 / 删房级联硬删。删除一律 board 播报留痕；
  //    删房审计先播报后动手（规格钉死顺序）：事务只护数据一致性，播报不可回撤，失败时调用方拿 5xx 自知未兑现。
  //    请求者身份基元 mgBy/mgMember 已上移函数顶（#71：建房即入册也用它，四处同源）。

  // 移除成员：DELETE /rooms/:id/members/:name（系统身份 board/repos/ops-alert 禁移=400，#92⑤；CHAT_AUTH 下请求者须本房成员）
  const rmm = pathname.match(/^\/rooms\/([a-z0-9-]+)\/members\/([a-zA-Z0-9._-]+)$/)
  if (rmm) {
    const [, roomId, name] = rmm
    if (!db.prepare('SELECT 1 FROM rooms WHERE id=?').get(roomId)) return json(res, 404, { error: `房间不存在: ${roomId}` })
    if (req.method !== 'DELETE') return json(res, 405, { error: 'method not allowed' })
    // #92⑤（2026-11-30）：board 的 400 扩成系统身份保护集——repos=采集器投递身份、ops-alert=宿主 alert.py 投递身份，误移 = 采集/告警静默
    if (name === 'board' || name === 'repos' || name === 'ops-alert')
      return json(res, 400, { error: '系统身份不可移除：board/repos/ops-alert', hint: 'board=sysMsg 唯一 sender（移除则删房审计/卡面播报断流）；repos=采集器投递（移除则仓库卡断粮）；ops-alert=宿主告警投递（移除则告警静默）' })
    const body = await readBody(req, res)
    const by = mgBy(body)
    if (CHAT_AUTH && !mgMember(roomId, by)) return json(res, 403, { error: `请求者 "${by}" 不是房间成员` })
    if (!mgMember(roomId, name)) return json(res, 404, { error: `成员不存在: ${name}` })
    db.prepare('DELETE FROM members WHERE room_id=? AND name=?').run(roomId, name)
    sysMsg(roomId, `[member] ${by} 移除 ${name}`)
    return json(res, 200, { ok: true })
  }

  // 删房（级联硬删）：DELETE /rooms/:id——v1 口径：成员可删自己所在的房，运营审计靠播报；
  //    general 禁删（跨端协作默认落脚 + 告警进房目标位）；messages/members/objects/plans/plan_items + 房行一个事务清。
  const rmd = pathname.match(/^\/rooms\/([a-z0-9-]+)$/)
  if (rmd && req.method === 'DELETE') {
    const [, roomId] = rmd
    if (!db.prepare('SELECT 1 FROM rooms WHERE id=?').get(roomId)) return json(res, 404, { error: `房间不存在: ${roomId}` })
    if (roomId === 'general') return json(res, 400, { error: '系统默认房禁删: general', hint: 'general 不设删除通道（跨端默认落脚 + 告警目标位）' })
    const body = await readBody(req, res)
    const by = mgBy(body)
    if (CHAT_AUTH && !mgMember(roomId, by)) return json(res, 403, { error: `请求者 "${by}" 不是房间成员（v1 口径：成员可删自己所在的房）` })
    const cnt = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE room_id=?`).get(roomId).n
    const nMsg = cnt('messages'); const nObj = cnt('objects'); const nCard = cnt('plan_items')
    sysMsg('general', `[room] ${by} 删除房间 ${roomId}（${nMsg} 条消息 / ${nObj} 个对象 / ${nCard} 张卡）`)
    db.exec('BEGIN IMMEDIATE')
    try {
      // R10：附件元数据行随房清（A2 旧内容文件永不删——只清行，防同 id 重建房时旧活跃指向复活/额度被死房占用）
      for (const t of ['messages', 'members', 'objects', 'plans', 'plan_items', 'attachments', 'nudges'])   // nudges=#127 提醒标：房 id 重建后 seq 从 1 重数，旧标会挡新提醒
        db.prepare(`DELETE FROM ${t} WHERE room_id=?`).run(roomId)
      db.prepare('DELETE FROM rooms WHERE id=?').run(roomId)
      db.exec('COMMIT')
    } catch (e) {
      try { db.exec('ROLLBACK') } catch { /* 已回滚 */ }
      return json(res, 500, { error: String(e) })
    }
    return json(res, 200, { ok: true, deleted: { messages: nMsg, objects: nObj, plan_items: nCard } })
  }

  // #18 SSE 读流：GET /rooms/{r}/events——text/event-stream；Last-Event-ID 请求头（dsh 三补丁①：前端 fetch+ReadableStream 保 Bearer，非 EventSource）
  // 鉴权：不进 open 面（同既有读面）——CHAT_AUTH=1 时由 server 段统一走 Bearer/internal，此处零改动
  if (req.method === 'GET' && /^\/rooms\/[^/]+\/events$/.test(pathname)) {
    const roomId = decodeURIComponent(pathname.split('/')[2])
    if (!db.prepare('SELECT 1 FROM rooms WHERE id=?').get(roomId)) return json(res, 404, { error: 'room not found' })
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',            // dsh 补丁③
      'x-accel-buffering': 'no',              // 代理不缓冲
      connection: 'keep-alive',
    })
    res.flushHeaders()   // tooling-req#93（2026-12-01）：头立即刷——首连无重放帧时头要等 25s ping 才发出，客户端 urlopen 阻塞到那时（副本实测连接 26s → 修后 0.01s）；半开时配合客户端连接超时才能判死
    // 顺序锁死（dsh 五校验点①）：注册订阅（进 write 缓冲）→ 取快照 seq → 重放 <游标, 快照>（查询带上界，
    // flush 重复量可控）→ 之后实时帧自然 flush（roomEmit 侧 sub.lastSent 去重兜底）。游标/去重键一律房内 seq
    // （UNIQUE(room_id,seq) 才是幂等键，禁用全局自增 id）。
    const sub = { res, lastSent: 0 }
    const rawId = req.headers['last-event-id']
    const lastId = rawId === undefined ? NaN : Number(rawId)
    const hasCursor = Number.isFinite(lastId) && lastId >= 0   // 显式游标（0=从头重放；非法值视同无游标）
    if (hasCursor) sub.lastSent = lastId
    if (!roomSubs.has(roomId)) roomSubs.set(roomId, new Set())
    roomSubs.get(roomId).add(sub)
    const snapshot = db.prepare('SELECT COALESCE(MAX(seq),0) AS s FROM messages WHERE room_id=?').get(roomId).s
    if (!hasCursor) sub.lastSent = snapshot   // 首连无 header=从现在起（历史由前端先拉 /messages），不做全量重放
    // 重放：游标 < seq ≤ 快照（断线续传；游标语义与 /messages?since= 同源；行对象经 sseRow 与 emit 侧同构同帧）
    const replay = sub.lastSent < snapshot
      ? db.prepare('SELECT * FROM messages WHERE room_id=? AND seq>? AND seq<=? ORDER BY seq').all(roomId, sub.lastSent, snapshot)
      : []
    let heartbeat = null
    const teardown = () => {   // 摘订阅 + 停心跳（close 与错误路径共用）
      if (heartbeat) clearInterval(heartbeat)
      const set = roomSubs.get(roomId)
      set?.delete(sub)
      if (set && set.size === 0) roomSubs.delete(roomId)
    }
    res.on('error', teardown)   // 写错误（含 write-after-end 竞态）不冒泡——进程不崩
    heartbeat = setInterval(() => {
      try { res.write(': ping\n\n') } catch { teardown(); try { res.end() } catch { /* 已断 */ } }
    }, 25000)
    for (const m of replay) {
      try {
        if (m.seq > sub.lastSent + 1) res.write(`event: gap\ndata: {"expected":${sub.lastSent + 1},"got":${m.seq},"replay":true}\n\n`)   // tooling-req#94（2026-12-01）：重放路径也报洞——与 roomEmit 的跳号检测同形；否则库内缺行时客户端游标静默跨过、那条永不重投
        if (!res.write(sseFrame(m))) { /* backpressure：团队量级跳过（#18 取舍注记） */ }
        sub.lastSent = m.seq
      } catch {
        teardown()
        try { res.end() } catch { /* 已断 */ }   // 错误路径：直接断连（客户端退避重连），不写半帧
        return
      }
    }
    // 防御性 gap 检测（dsh 验收项4：重放区间跳号报 event: gap，禁止静默）
    // ——重放来自 DB 查询天然连续，此帧仅在未来 emit 侧检测到 seq 跳号时发送（理论上不发生：
    //   seq 在 appendMessage 单写事务内取 max+1，读者不见空洞/乱序）
    req.on('close', teardown)
    return
  }

  // 子路径：/rooms/:id[/members|/messages]
  const m = pathname.match(/^\/rooms\/([a-z0-9-]+)(\/members|\/messages)?$/)
  if (!m) return json(res, 404, { error: 'not found', carrier: 'chat' })
  const [, roomId, sub] = m
  const room = db.prepare('SELECT * FROM rooms WHERE id=?').get(roomId)
  if (!room) return json(res, 404, { error: `房间不存在: ${roomId}` })

  if (!sub && req.method === 'GET') {
    return json(res, 200, { ...room, members: db.prepare('SELECT COUNT(*) AS n FROM members WHERE room_id=?').get(roomId).n })
  }

  if (sub === '/members' && req.method === 'POST') {
    const body = await readBody(req, res)
    if (!body?.name || !NAME_RE.test(String(body.name))) return json(res, 400, { error: 'name 缺失或不合法（字母数字开头，可含 ._ -）' })
    // #71：补齐与另两条（删房/移除成员）同款的 mgMember 门票——此前本路由无鉴权，「先加自己再
    //   DELETE 任意非 general 房」可绕删房门槛（门槛在、进门不要票）。放行三态：internal（容器内信任面，
    //   #64 全权口径）/ ops+admin（管理面代加——0 成员死房收口通道）/ 本房成员；免签面退 body.by 同款口径。
    const by = mgBy(body)
    const priv = req.swRole === 'admin' || req.swRole === 'ops'
    if (CHAT_AUTH && !req.swInternal && !priv && !mgMember(roomId, by))
      return json(res, 403, { error: `请求者 "${by}" 不是房间成员（v1 口径：本房成员/ops 可邀员——建房即入册）` })
    db.prepare('INSERT OR IGNORE INTO members(room_id, name, joined_at) VALUES(?,?,?)').run(roomId, String(body.name), now())
    return json(res, 200, { room: roomId, name: String(body.name), by, ok: true })
  }
  if (sub === '/members' && req.method === 'GET') {
    // R13（tooling-req #13）管理面读口径：按 name 排序（名册视图稳定可扫读；原按 joined_at——
    //   既有消费方 workbench /api/im/members 与 im.js 均按名字集合消费，对序不敏感）。
    //   鉴权语义不变：CHAT_AUTH=1 走 server 段 Bearer/internal，成员 token 可读；=0 无鉴权照读。
    const members = db.prepare('SELECT name, joined_at FROM members WHERE room_id=? ORDER BY name').all(roomId)
    return json(res, 200, { room: roomId, members })
  }

  if (sub === '/messages' && req.method === 'POST') {
    const body = await readBody(req, res)
    // #72 A 灰切（dsh 5175 ③-1）：免票留痕要带「谁自称是谁」——路由读到了 body 就把自称 sender 挂到 req，由中间件在响应结束时
    //   一起留痕（硬切下 401 发生在读 body 之前 ⇒ 那条留痕没有 sender，只有 path+status）。名字不是票值；截 64 字防把长文塞进留痕。
    if (req.swFreeMsgPost && body && body.sender !== undefined) req.swFreeSender = String(body.sender).slice(0, 64)
    if (!body) return json(res, 400, { error: '请求体不是合法 JSON' })
    if (!body.sender || !body.text) return json(res, 400, { error: '缺 sender / text' })
    // 账号模式下 sender 强制 = token 身份（防冒充；服务身份沿用自带 sender——obs/repos/board 等）
    const sender = CHAT_AUTH && req.swUser ? req.swUser : String(body.sender)
    // #72 A 灰切：带票但 body.sender ≠ 票面名 ⇒ 现行按票改写（防冒充，保持不变），这里只留痕让它可见（零票值：只记名字）
    if (CHAT_AUTH && req.swUser && String(body.sender) !== req.swUser) _trace_identity('message_sender_rewrite', { path: pathname, sender: String(body.sender), by: req.swUser })
    // R10 D1 写时锚固化：[att:key]→[att:key@<sha前16>]——只挂用户消息路径（sysMsg/board 不经此，见 resolveAttAnchors 注释）
    const text = resolveAttAnchors(roomId, String(body.text))
    const ann = isAnnounce(text)
    if (ann && CHAT_AUTH && !ANNOUNCE_ROLES.has(req.swRole)) {   // CHAT_AUTH=0（开发态/个人形态）无角色面 ⇒ 不拦
      _trace_identity('announce_denied', { path: pathname, by: req.swUser || sender })   // 留痕只记名字，零票值
      return json(res, 403, { error: '公告仅 admin/ops 可发（[公告] 前缀，服务端判）' })
    }
    // #146：认证来源仅由服务端中间件状态派生，绝不采信请求体——router 侧据此按票判防 #144 SERVICE_TOKEN 冒名
    const msgAuth = CHAT_AUTH && req.swUser ? { authBy: req.swUser, authKind: 'account' }
      : (CHAT_AUTH && req.swSvc ? { authBy: null, authKind: 'service' }
      // #224-1（个人形态，tooling-req #224 验收 1）：本机主人按真实身份记 account——不是采信请求体：PERSONAL_USER 是
      // 个人形态载体强制的唯一人成员（loopback 绑定+成员闸共同构成身份保证），据此过 router 侧 ticketVerified 判据
      // （authKind==='account' && authBy===sender，#110/#125 superagent room-trigger 同判据）。团队形态此分支不可达。
      : (PERSONAL && sender === PERSONAL_USER ? { authBy: PERSONAL_USER, authKind: 'account' } : { authBy: null, authKind: 'free' }))
    const r = appendMessage(roomId, sender, text, { broadcast: ann && ANNOUNCE_FANOUT, ...msgAuth })
    // #72 A（dsh 5183 ①）：免票留痕带「消息有没有真入库」——客户端在拿到 201 前断开 ⇒ status='aborted'，但消息已落库；
    //   硬切判据读服务端事实 landed，不读客户端状态码（判「有没有发生过」不能被断连抹掉）。
    if (req.swFreeMsgPost && !r.err) req.swFreeLanded = true
    if (r.err) return json(res, r.err, { error: r.message })
    noteMessageWrite(req, roomId, sender, text, r.msg.seq)   // #133 观测：写成功之后进环+判重（纯观测不挡不吞；写失败不进环——上面 r.err 已返回）
    return json(res, 201, r.msg)
  }
  if (sub === '/messages' && req.method === 'GET') {
    const limit = Math.min(Number(q.get('limit') || 50), 500)
    const since = q.get('since') ? Number(q.get('since')) : 0   // 增量拉取（T1.2 桥的轮询面）
    // from=日期过滤（2026-09-23 口径：房流默认只看当天）——#41 与 since_time 同款 isoBound 归一：
    // 带偏移串/裸日期不再裸字典序比较（dsh 实测：+08:00 串字典序误伤 94→1 条；裸日期按 UTC 午夜，查 BJ 日请传 +08:00 偏移）
    // ── R2（tooling-req #2）只读增量参数（缺省行为不变：since+limit 升序）──
    //   before_seq=向前翻页游标（含端上界：取 seq ≤ 游标 的「最近一页」，按 DESC 取再反回升序展示）；
    //   until_seq=区间读到该 seq 为止（含）；since_time/until_time=ISO 时间窗（含头尾，归一 ms 精度后比）；
    //   q=正文 LIKE（语义复用 R1，转义 %/_）；order=asc|desc（缺省 asc）。
    // 返回体 next_before = 更早一页的含端上界（本页最小 seq-1），原样喂回 before_seq（载体）或
    // until_seq（MCP 同一算法）即取下一页——无漏页无重叠；已无更早消息=null（翻到底）。
    const present = (k) => q.get(k) !== null
    const numParam = (k) => (present(k) ? Number(q.get(k)) : null)
    const beforeSeq = numParam('before_seq')
    const untilSeq = numParam('until_seq')
    const fromTime = present('from') ? isoBound(q.get('from')) : null
    const sinceTime = present('since_time') ? isoBound(q.get('since_time')) : null
    const untilTime = present('until_time') ? isoBound(q.get('until_time')) : null
    const badNum = ['before_seq', 'until_seq', 'since', 'limit'].filter(k => present(k) && !Number.isFinite(Number(q.get(k))))
    if (badNum.length || (present('from') && fromTime === null) || (present('since_time') && sinceTime === null) || (present('until_time') && untilTime === null))
      return json(res, 400, { error: `参数不合法（数字: ${badNum.join(',') || '—'}；时间需可解析，如 2026-09-22 / 2026-09-22T00:00:00Z / 2026-09-22T07:00:00%2B08:00——带偏移请 URL 编码，+ → %2B，裸 + 在 query 里是空格）` })
    const qs = q.get('q')
    const order = q.get('order') === 'desc' ? 'DESC' : 'ASC'
    const where = ['room_id=?', 'seq>?']
    const args = [roomId, since]
    if (beforeSeq !== null) { where.push('seq<=?'); args.push(beforeSeq) }
    if (untilSeq !== null) { where.push('seq<=?'); args.push(untilSeq) }
    if (fromTime !== null) { where.push('created_at>=?'); args.push(fromTime) }
    if (sinceTime !== null) { where.push('created_at>=?'); args.push(sinceTime) }
    if (untilTime !== null) { where.push('created_at<=?'); args.push(untilTime) }
    if (qs) { where.push(`text LIKE ? ESCAPE '\\'`); args.push(likeContains(qs)) }
    // 向前翻页须 DESC 取（ASC 直取会拿到房内最旧一页）；多取 1 条判是否还有更旧。
    // 非翻页请求也回 next_before（存在更早消息时）——同一游标算法，任何首页都能继续向前翻。
    const pagingBack = beforeSeq !== null
    const rows = db.prepare(
      `SELECT id, seq, sender, text, mentions, created_at, auth_by, auth_kind FROM messages WHERE ${where.join(' AND ')} ORDER BY seq ${pagingBack ? 'DESC' : order} LIMIT ?`,
    ).all(...args, pagingBack ? limit + 1 : limit)
    let nextBefore = null
    if (pagingBack) {
      if (rows.length > limit) { rows.pop(); nextBefore = rows[rows.length - 1].seq - 1 }
    } else if (rows.length) {
      const minSeq = order === 'DESC' ? rows[rows.length - 1].seq : rows[0].seq
      if (db.prepare(`SELECT 1 AS x FROM messages WHERE ${where.join(' AND ')} AND seq<? LIMIT 1`).get(...args, minSeq))
        nextBefore = minSeq - 1
    }
    if (pagingBack && order === 'ASC') rows.reverse()
    const messages = rows.map(r => ({ ...r, mentions: JSON.parse(r.mentions), auth_by: r.auth_by ?? null, auth_kind: r.auth_kind ?? null }))
    return json(res, 200, { room: roomId, messages, next_before: nextBefore })
  }

  return json(res, 405, { error: 'method not allowed' })
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  // ── 账号系统（2026-09-23，N7 公司体验补件）：CHAT_AUTH=1 时写面须 Bearer，身份由 token 派生 ──
  //   免鉴权面：GET /healthz、GET /（工作台页）、GET /classic、GET /auth/status、GET /ng*（workbench-ng 工作台）、
  //   GET 工作台静态资源白名单（脚本、图标、登录插画的请求不带 Authorization 头）
  //   服务身份：SUPERWHALE_SERVICE_TOKEN（宿主脚本 obs/repos/告警用，写面放行、sender 自带）
  if (CHAT_AUTH) {
    const p = url.pathname
    const internal = req.socket.remoteAddress === '127.0.0.1' || req.socket.remoteAddress === '::1'   // 容器内直连（MCP/桥/插件）= 信任面
    req.swInternal = internal   // #71：routes 段邀员校验用（internal=信任面免门票，同 #64 全权口径）
    // #73 internal 变更面收窄：读面（GET/SSE）维持 internal 免票（#64 口径不动）；写面（POST/PUT/PATCH/DELETE）
    //   须有效票——容器内无票进程的写通道关闭（#72 一期验收）。#72 A 硬切（2026-12-09，观测周 landed=0 后）：
    //   POST /rooms/:id/messages 的免票豁免已收——容器内发消息一律带调用方票（桥回复带 persona 票、启动播报带 board 票）。
    //   SERVER.py/_api 透传与子进程注入本人票须同窗上产，否则 MCP 写面当场 401。
    const isMsgPost = req.method === 'POST' && /\/messages$/.test(p)
    // #99（dsh 5404 ① 阻塞）：questions 的 GET 不进免票读面——待答问题是「未决定的事」（带 asker 与推荐项），LAN 无票枚举 = 可被干预；
    //   要票（internal 带票照常解析身份；工具面/MCP 轮询带 agent 票、UI 带人的票）。读面 #64 口径对其余 GET 不动。
    const isQRead = req.method === 'GET' && /^\/rooms\/[a-z0-9-]+\/questions(\/|$)/.test(p)
    // #54 开放面路径（/agents、/open/v1/*）：跳过通用 Bearer 401 闸——鉴权/限流/审计/关态 404 全在 routes() 的 openSurface 自有段
    //   （否则关态无票会先吃 401 而非契约要求的 404；错票也会先被这里 401 掉、走不到 open_audit 与未认证 per-IP 桶）。
    const isOpenSurfPath = p === '/agents' || p === '/open/v1' || p.startsWith('/open/v1/')
    const open = ((req.method === 'GET' && (p === '/healthz' || p === '/' || p === '/classic' || p === '/auth/status' || p === '/features' || p.startsWith('/brand') || p.startsWith('/arch') || p.startsWith('/ng') || Object.hasOwn(WORKBENCH_ASSETS, p)))
      || (internal && req.method === 'GET')) && !isQRead   // #72 A 硬切（灰切观测一周 message_post_free 全零后）：internal 的 POST /messages 不再免票——不带票 ⇒ 401
    // 带凭证即解析（dsh 2752 §三实锄：internal 面跳过本段 ⇒ Bearer 永不被读，有效 token 也 identity-blind）：
    // internal + 显式 Bearer = 想要身份的主体（如团队面 dsh 调 /accounts）——解析并挂 swUser/swRole；
    // 无头 internal 仍开放（桥免改）；显式但**无效**的凭证 401（自带凭证=自带期望，错凭证不静默降级匿名）。
    // 一期 A（2026-11-27，卡 account-system#2）：/internal/resolve 自己判票（active/revoked/expired/unknown 四态回给 MCP），
    //   不走这里的「无效凭证即 401」——否则吊销 / 过期 / 未知在 MCP 侧又成了同一个 401。仅 internal 面豁免；外部带无效票照旧 401。
    const isResolve = internal && req.method === 'GET' && p === '/internal/resolve'
    const hasAuth = !!(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
    // #72 A 灰切（2026-12-01，master 选型 A）：internal 不带票的 POST /messages 仍放行（桥的 [bridge] 系统播报位无票可用；其余
    //   发消息路径本窗改带 persona 本人票），但每次留痕——谁还在免票发消息，观测期看它归零才关豁免（硬切补丁另出，不在本窗）。
    //   dsh 5175 ②③：留痕挂到响应结束，带**实际 status**（201 放行 / 400 缺参 / 401 硬切拒绝）与路由读到的自称 sender——
    //   硬切只是把 isMsgPost 从 open 摘掉 ⇒ 同一条无票请求在这里仍会命中 ⇒ 本 ev 硬切后仍会产生（401），读者按 status 分岔，
    //   不把「放行」与「被拒」混进同一个计数；400 也带 status 单列（dsh：要么写明口径要么挪——选写明）。
    if (internal && isMsgPost && !hasAuth) {
      req.swFreeMsgPost = true
      // 挂 'close' 不挂 'finish'（dsh 5180 ②-2）：客户端提前断开时只有 close 没有 finish ⇒ 那次尝试会少计；writableFinished 区分「已应答」与「中断」。
      //   landed = 消息真入库（路由置位；dsh 5183 ①：断连抹不掉已发生的放行——硬切判据看 landed 不看 status）。
      res.on('close', () => _trace_identity('message_post_free', { path: p, status: res.writableFinished ? res.statusCode : 'aborted', landed: !!req.swFreeLanded, probe: _probeOf(req), ...(req.swFreeSender !== undefined ? { sender: req.swFreeSender } : {}) }))
    }
    if (!isOpenSurfPath && (!open || (internal && hasAuth && !isResolve))) {
      const auth = (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
      let acct = auth && lookupTok(auth)
      let scoped = null
      // #182：scoped 票（accounts 里查不到时再看 account_scoped_tokens）——身份名取 accounts 同名的 role/revoked/expires；
      //   本票 revoked 或同名账号被吊销/过期 ⇒ 同样 401（revoked/expired），不静默降级。
      if (!acct && auth) {
        scoped = lookupScopedTok(auth)
        if (scoped) {
          const base = db.prepare('SELECT name, role, revoked, revoked_at, revoked_by, expires_at FROM accounts WHERE name=?').get(scoped.name)
          acct = scoped.revoked
            ? { name: scoped.name, role: base?.role ?? null, revoked: 1, revoked_at: scoped.revoked_at, revoked_by: scoped.revoked_by, expires_at: base?.expires_at ?? null }
            : (base ? { ...base } : { name: scoped.name, role: null, revoked: 1, revoked_at: null, revoked_by: null, expires_at: null })
        }
      }
      if (!acct || acct.revoked || (acct.expires_at && acct.expires_at <= now())) {
        if (SERVICE_TOKEN && auth === SERVICE_TOKEN) {
          // #72 二期（窗 D，2026-11-30）：服务共享票软切——闸门仍放行（读面/桥过渡通道不动），但 admin 写面已摘
          //   （EDD settings/burn + /accounts 三处 isAdmin 只认账号体系 admin）。命中即留痕（谁还在用，观测 1 周），不落票值。
          //   req.swSvc 标记随请求走：写面 403 时据此判「SERVICE 票被拒」⇒ svcDeny（区别于普通 member 的常规 403）。
          _trace_identity('service_token_used', { path: p, method: req.method })
          req.swSvc = true
        }
        // #148（dsh 7256③ / 回执 §3-3）：401 响应体与 ticket_rejected 留痕统一四分（missing=没带票｜unknown=票不在库｜revoked=被吊销｜expired=过期），
        //   仅缺票分支由 unknown 改为 missing；错票（unknown）/ 吊销（revoked）/ 过期（expired）语义不变。
        else {
          // #216 契约 r2：bridge-personas 精确键写闸对未认证/坏票/internal 无头也一律 403（不是 401，无旁路）
          if (req.method === 'PUT' && p === '/rooms/general/objects/bridge-personas')
            return json(res, 403, { error: 'bridge-personas 仅 admin/ops 可写（scoped/服务票/internal 无头/普通成员均拒绝）' })
          const reason = !auth ? 'missing' : !acct ? 'unknown' : acct.revoked ? 'revoked' : 'expired'
          // #72 A / LAN 面：被拒的敲门 ⇒ 401 时单一留痕 ticket_rejected（path/method/reason/remote，零票值）。
          _trace_identity('ticket_rejected', { path: p, method: req.method, reason, remote: internal ? 'internal' : 'lan', probe: _probeOf(req) })
          return json(res, 401, { error: 'unauthorized（Bearer <成员 token>——/auth/status 查看开通态）', reason })
        }
      } else {
        req.swUser = acct.name; req.swRole = acct.role
        if (scoped) { req.swScope = scoped.scope; req.swScopeId = scoped.id }
      }
    }
  }
  routes(req, res, url).catch((e) => { // G0 B1b: headersSent guard in top-level catch
    if (res.headersSent) { try { res.end() } catch { /* closed */ } return }
    json(res, 500, { error: String(e) })
  })
})

// ── B1 §0 库化：listen 收进 start()（模块顶层不开 listener；开库/建表/seed 仍在 import 期——事实见文件头 B1 段）──
// start(opts) → Promise<{server, port}>：port=实际绑定端口（CARRIER_CHAT_PORT=0 时由 server.address() 读回，B2 插件据此自报）。
//   opts.port / opts.host 可选覆盖（缺省 env 求值的 PORT/HOST）。配置单一来源是 process.env；B2 插件 import() 前设 env。
// #226（个人形态）：随包采集器的触发口——start() 建实例（PERSONAL 门控），PUT /repos/config 成功后调它；
// 团队形态恒为无操作（宿主侧 collect.py 在跑，本载体不采集）。
let reposKick = () => {}

export function start(opts = {}) {
  return new Promise((resolve) => {
    server.listen(opts.port ?? PORT, opts.host ?? HOST, () => {
      const port = server.address().port
      // #226（个人形态）：启动即首采+定时（8s 首采 / 缺省 3600s、env SUPERWHALE_REPOS_COLLECT_S 可调 / PUT 触发 2s 防抖）；
      // 配置=general/repos-config 同源（#229 schema v1，dsh 10460 裁）。
      if (PERSONAL) {
        const rc = createReposCollector({ db, dir: path.dirname(DB_PATH) })
        reposKick = () => rc.kick()
        rc.start().catch((e) => console.error(`[repos-collect] ⚠ 启动失败：${e?.message || e}`))
        // #236：启动后补一次联动——已有配置但尚无 agent 稿（或只剩旧启发式稿）时自动请 agent 画
        const startupTimer = setTimeout(() => {
          try { const cfg = archReadReposConfig(); if (cfg) archAutoTrigger(cfg, cfg, 'startup') } catch (e) { console.error(`[arch-agent] ⚠ 启动联动失败：${e?.message || e}`) }
        }, 12_000)
        startupTimer.unref?.()
        // 热重载/停用 bundle 时 server.close() 必须一起停掉采集器和启动联动定时器；
        // 否则旧模块的定时器会留在宿主进程里（旧版本还带规则启发式生成器）。
        server.once('close', () => {
          try { rc.stop() } catch { /* best effort */ }
          clearTimeout(startupTimer)
          reposKick = () => {}
        })
      }
      console.log(`[carrier-chat] 群聊载体 ${server.address().address}:${port}（T1.1：房间/成员/消息 + @解析 + 串行化；db=${DB_PATH}；宿主发布 127.0.0.1:27101${PERSONAL ? '；personal=1（多人房间管理面 404、免票）' : ''}）`)
      console.log(`[carrier-chat] 点名未接提醒：${PERSONAL ? `开（#224-1 个人形态动态名单=general 成员∩账号表，现 ${personalAgents().join(',') || '空'}；点名后 ${NUDGE_AFTER_S}s 无发言即提醒；每 ${NUDGE_TICK_S}s 扫一次）` : NUDGE_AGENTS.length ? `开（名单 ${NUDGE_AGENTS.join(',')}；点名后 ${NUDGE_AFTER_S}s 无发言即提醒；每 ${NUDGE_TICK_S}s 扫一次）` : '关（SUPERWHALE_NUDGE_AGENTS 未设）'}`)
      resolve({ server, port })
    })
  })
}

// ── CLI 入口（团队容器 entrypoint `node chat.mjs`，行为不变）：被 import（B2 插件）时零 listen，被直起才 start ──
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  start().catch((e) => { console.error(e); process.exit(1) })
