// Personal-carrier integration tests: one ephemeral server, temporary SQLite DB,
// no external network and no mutation of the user's real workbench data.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ENV_KEYS = [
  'CHAT_DB', 'DSH_HOME', 'CHAT_IDENTITY_LOG',
  'SUPERWHALE_ORCHESTRATOR_URL', 'SUPERWHALE_ORCHESTRATOR_PORT', 'SUPERWHALE_ORCHESTRATOR_TOKEN',
]
const savedEnv = {}
let tmp
let server
let base
let intervals = []

before(async () => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key]
  tmp = await mkdtemp(path.join(tmpdir(), 'swbp-test-'))
  process.env.DSH_HOME = tmp
  process.env.CHAT_IDENTITY_LOG = path.join(tmp, 'identity.jsonl')
  for (const key of ['SUPERWHALE_ORCHESTRATOR_URL', 'SUPERWHALE_ORCHESTRATOR_PORT', 'SUPERWHALE_ORCHESTRATOR_TOKEN']) delete process.env[key]

  // chat.mjs starts a module-scope nudge interval in personal mode. Track only the
  // intervals created while booting the test server so the test process can exit.
  const originalSetInterval = globalThis.setInterval
  globalThis.setInterval = (...args) => {
    const handle = originalSetInterval(...args)
    intervals.push(handle)
    return handle
  }
  try {
    const { startCarrier } = await import('../lib/index.js')
    const started = await startCarrier({ personal: true, port: 0, db: path.join(tmp, 'chat.db') })
    server = started.server
    base = `http://127.0.0.1:${started.port}`
  } finally {
    globalThis.setInterval = originalSetInterval
  }
})

after(async () => {
  for (const handle of intervals) clearInterval(handle)
  if (server) {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
  // The carrier keeps its SQLite handle open for process lifetime; on Windows the
  // temp DB cannot be unlinked while open, so best-effort cleanup is enough here.
  if (tmp) await rm(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => {})
})

async function request(method, pathname, body, headers = {}) {
  const response = await fetch(base + pathname, {
    method,
    headers: {
      connection: 'close',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let parsed = text
  try { parsed = text ? JSON.parse(text) : null } catch { /* HTML or plain text */ }
  return { status: response.status, body: parsed, text, headers: response.headers }
}

test('features start closed and health/page are served', async () => {
  const features = await request('GET', '/features')
  assert.equal(features.status, 200)
  assert.equal(features.body.personal, true)
  assert.equal(features.body.auth, false)
  assert.equal(features.body.user, 'master')
  assert.equal(features.body.openAgent, false)
  assert.equal(features.body.canCreateAgent, false)
  assert.deepEqual(features.body.agentPresets, [])

  const health = await request('GET', '/healthz')
  assert.equal(health.status, 200)
  assert.equal(health.body.ok, true)
  assert.equal(health.body.carrier, 'chat')

  const page = await request('GET', '/')
  assert.equal(page.status, 200)
  const file = await readFile(path.join(ROOT, 'carrier', 'workbench.html'), 'utf8')
  assert.equal(page.text, file)
  for (const name of ['superwhale-mark.svg', 'superwhale-mascot.svg']) {
    const asset = await request('GET', '/assets/' + name)
    assert.equal(asset.status, 200)
    assert.match(asset.headers.get('content-type') || '', /image\/svg\+xml/)
    assert.equal(asset.text, await readFile(path.join(ROOT, 'carrier', 'assets', name), 'utf8'))
  }
  for (const marker of ['newPlanDialog', 'newPlanName', 'agPersona', 'saMaxWorkers', 'openAgentSwitch', 'personalConsole']) {
    assert.ok(page.text.includes(marker), `served page should include ${marker}`)
  }
})

test('personal mode trims multi-user routes while plans and dependencies work', async () => {
  assert.equal((await request('POST', '/rooms', { name: 'team-only' })).status, 404)
  assert.equal((await request('GET', '/rooms/general/members')).status, 404)

  let plan = await request('POST', '/rooms/general/plans', { id: 'test-plan', title: '测试计划' })
  assert.equal(plan.status, 201)
  assert.equal(plan.body.id, 'test-plan')

  const first = await request('POST', '/rooms/general/plans/test-plan/items', {
    title: '第一张卡', status: 'review', type: 'docs', tags: ['x'], description: '说明',
    acceptance: [{ text: '验收项', checked: false }],
  })
  assert.equal(first.status, 201)
  assert.equal(first.body.item_seq, 1)

  const second = await request('POST', '/rooms/general/plans/test-plan/items', {
    title: '第二张卡', status: 'open', depends_on: [1],
  })
  assert.equal(second.status, 201)
  assert.equal(second.body.item_seq, 2)

  const tooLong = await request('POST', '/rooms/general/plans/test-plan/items', { title: '字'.repeat(41) })
  assert.equal(tooLong.status, 400)

  plan = await request('GET', '/rooms/general/plans/test-plan')
  assert.equal(plan.status, 200)
  assert.equal(plan.body.items.length, 2)
  assert.equal(plan.body.items[0].status, 'review')
  assert.deepEqual(plan.body.items[1].depends_on, [1])
  assert.deepEqual(plan.body.items[1].blocked_by, [1])
})

test('repos config validates schema and accepts local git plus optional GitHub issue slug', async () => {
  const initial = await request('GET', '/repos/config')
  assert.equal(initial.status, 200)
  assert.deepEqual({ v: initial.body.v, repos: initial.body.repos, primary: initial.body.primary }, { v: 1, repos: [], primary: null })

  const unknown = await request('PUT', '/repos/config', { v: 1, repos: [], primary: null, secret: 'nope' })
  assert.equal(unknown.status, 400)

  const plaintextToken = await request('PUT', '/repos/config', {
    v: 1,
    repos: [{ id: 'demo', kind: 'local', path: ROOT, tokenRef: 'ghp_plaintext' }],
    primary: 'demo',
  })
  assert.equal(plaintextToken.status, 400)
  assert.match(String(plaintextToken.body.error), /tokenRef/)

  const localWithSlug = await request('PUT', '/repos/config', {
    v: 1,
    repos: [{ id: 'demo', kind: 'local', path: ROOT, slug: 'owner/demo', enabled: true }],
    primary: 'demo',
  })
  assert.equal(localWithSlug.status, 200)
  assert.equal(localWithSlug.body.config.repos[0].slug, 'owner/demo')
  assert.equal(localWithSlug.body.config.primary, 'demo')

  const saved = await request('PUT', '/repos/config', { v: 1, repos: [] })
  assert.equal(saved.status, 200)
  assert.deepEqual(saved.body.config, { v: 1, repos: [], primary: null })
})

test('agent switch persists; creating and editing a persona syncs the roster', async () => {
  assert.equal((await request('POST', '/agents', { name: 'writer', preset: 'standard', room_id: 'general' })).status, 404)

  const bad = await request('PUT', '/open/settings', { openAgent: 'yes' })
  assert.equal(bad.status, 400)
  const opened = await request('PUT', '/open/settings', { openAgent: true })
  assert.equal(opened.status, 200)
  assert.equal(opened.body.openAgent, true)

  const features = await request('GET', '/features')
  assert.equal(features.body.openAgent, true)
  assert.equal(features.body.canCreateAgent, true)
  assert.ok(features.body.agentPresets.includes('standard'))

  const extra = await request('POST', '/agents', { name: 'writer', preset: 'standard', room_id: 'general', token: 'x' })
  assert.equal(extra.status, 400)

  const created = await request('POST', '/agents', {
    name: 'writer', preset: 'standard', room_id: 'general', persona: '你是一名克制的文字编辑。',
  })
  assert.equal(created.status, 201)
  assert.equal(created.body.agent.name, 'writer')
  assert.equal(created.body.agent.preset, 'standard')
  assert.equal(created.body.agent.persona, '你是一名克制的文字编辑。')
  assert.match(created.body.token, /^swk_/)

  const token = created.body.token
  const members = await request('GET', '/rooms/general/members', undefined, { authorization: `Bearer ${token}` })
  assert.equal(members.status, 200)
  assert.ok(members.body.members.some((member) => member.name === 'writer'))

  const edited = await request('PUT', '/agent-profiles/writer', { persona: '只改用户要求的那一处，先给结论。' })
  assert.equal(edited.status, 200)
  const profiles = await request('GET', '/agent-profiles')
  assert.equal(profiles.status, 200)
  const writer = profiles.body.agents.find((agent) => agent.name === 'writer')
  assert.ok(writer)
  assert.equal(writer.preset, 'standard')
  assert.equal(writer.persona, '只改用户要求的那一处，先给结论。')

  const roster = await request('GET', '/rooms/general/objects/agents-roster')
  assert.equal(roster.status, 200)
  const names = JSON.parse(roster.body.content).agents
  assert.ok(names.some((agent) => agent.name === 'writer' && agent.persona === '只改用户要求的那一处，先给结论。'))
})

test('personal EDD toggle is usable and archify degrades gracefully without roadmap', async () => {
  const edd0 = await request('GET', '/edd/settings')
  assert.equal(edd0.status, 200)
  assert.equal(edd0.body.enabled, false)
  const eddOn = await request('PUT', '/edd/settings', { enabled: true })
  assert.equal(eddOn.status, 200)
  assert.equal(eddOn.body.enabled, true)
  const eddOff = await request('PUT', '/edd/settings', { enabled: false })
  assert.equal(eddOff.status, 200)
  assert.equal(eddOff.body.enabled, false)

  const arch = await request('GET', '/arch/status')
  assert.equal(arch.status, 200)
  assert.equal(arch.body.status, null)
  assert.match(String(arch.body.note), /进度/)
  assert.ok(arch.body.render)
})

test('R25 manual EDD uses v1 amounts and counts each repo/PR once on the board', async (t) => {
  const settings = await request('GET', '/edd/settings')
  assert.equal(settings.status, 200)
  const setEnabled = async (enabled) => {
    const result = await request('PUT', '/edd/settings', { enabled })
    assert.equal(result.status, 200)
    assert.equal(result.body.enabled, enabled)
  }
  t.after(() => setEnabled(settings.body.enabled))

  const entries = [
    { repo: 'edd/app', pr: 1, complexity: 'simple', amount: 1 },
    { repo: 'edd/app', pr: 2, complexity: 'complex', amount: 1.5 },
    { repo: 'edd/lib', pr: 1, complexity: 'high', amount: 2.5 },
  ]
  const mint = ({ repo, pr, complexity }) => request('POST', '/edd/mint', { repo, pr, complexity })
  await setEnabled(false)
  assert.equal((await mint(entries[0])).status, 403)

  await setEnabled(true)
  for (const entry of entries) {
    const result = await mint(entry)
    assert.equal(result.status, 200)
    assert.equal(result.body.minted, entry.amount)
    assert.equal(result.body.complexity, entry.complexity)
  }
  const repeated = await mint({ ...entries[0], complexity: 'high' })
  assert.equal(repeated.status, 200)
  assert.equal(repeated.body.duplicate, true)

  const board = await request('GET', '/edd/board')
  assert.equal(board.status, 200)
  const { mints, balance, distribution, weekly } = board.body
  assert.equal(mints.length, entries.length)
  for (const { repo, pr, amount } of entries) {
    const row = mints.find((m) => m.repo === repo && m.pr === pr)
    assert.equal(row?.edd_amount, amount)
    assert.equal(row.origin, 'manual')
  }
  assert.equal(balance, 5)
  assert.deepEqual(distribution, { 简单: 1, 复杂: 1, 高复杂: 1 })
  assert.equal(weekly.reduce((sum, week) => sum + week.mint, 0), 5)
})
