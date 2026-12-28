// Collector unit test with a temporary git repo + temporary SQLite DB.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createReposCollector } from '../carrier/repos-collect.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function makeDb(file) {
  const db = new DatabaseSync(file)
  db.exec(`CREATE TABLE objects(
    room_id TEXT NOT NULL, key TEXT NOT NULL, content TEXT NOT NULL, updated_at TEXT,
    updated_by TEXT, repo_path TEXT, sha256 TEXT, supersedes TEXT, claimed_by TEXT,
    PRIMARY KEY(room_id, key))`)
  return db
}

test('local repo collector writes a 14-day digest from real git history', async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'swbp-collector-'))
  const dbPath = path.join(tmp, 'chat.db')
  let db
  try {
    execFileSync('git', ['init', '-q'], { cwd: tmp })
    writeFileSync(path.join(tmp, 'README.md'), '# demo\n')
    execFileSync('git', ['-C', tmp, 'add', 'README.md'])
    execFileSync('git', ['-C', tmp, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'initial commit'])

    db = makeDb(dbPath)
    const config = {
      v: 1,
      repos: [{ id: 'demo-repo', kind: 'local', path: tmp, enabled: true }],
      primary: 'demo-repo',
    }
    db.prepare('INSERT INTO objects(room_id,key,content,updated_at) VALUES(?,?,?,?)')
      .run('general', 'repos-config', JSON.stringify(config), new Date().toISOString())
    const collector = createReposCollector({ db, dir: tmp })
    try {
      const result = await collector.collect()
      assert.equal(result.ok, true)
      assert.equal(result.repos, 1)
      assert.deepEqual(result.errors, [])

      const row = db.prepare("SELECT content FROM objects WHERE room_id='general' AND key='repos-digest'").get()
      assert.ok(row, 'collector should write general/repos-digest')
      const digest = JSON.parse(row.content)
      assert.equal(digest.days, 14)
      assert.equal(digest.repos.length, 1)
      const entry = digest.repos[0]
      assert.equal(entry.id, 'demo-repo')
      assert.equal(entry.name, 'demo-repo')
      assert.equal(entry.daily.length, 14)
      assert.equal(entry.daily.reduce((sum, day) => sum + day.n, 0), 1)
      assert.ok(entry.week >= 1)
      assert.match(entry.recent.join('\n'), /initial commit/)
      assert.deepEqual(digest.issues, [])
    } finally {
      collector.stop()
    }
  } finally {
    try { db?.close() } catch {}
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('collector with no repo config writes an empty digest without throwing', async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'swbp-collector-empty-'))
  let db
  try {
    db = makeDb(path.join(tmp, 'chat.db'))
    const collector = createReposCollector({ db, dir: tmp })
    try {
      const result = await collector.collect()
      assert.equal(result.ok, true)
      assert.equal(result.repos, 0)
      const row = db.prepare("SELECT content FROM objects WHERE room_id='general' AND key='repos-digest'").get()
      assert.ok(row)
      assert.deepEqual(JSON.parse(row.content).repos, [])
    } finally {
      collector.stop()
    }
  } finally {
    try { db?.close() } catch {}
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('collector watches open GitHub issues for a slug repo, filters pull_request items, and never calls pulls', async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'swbp-collector-issues-'))
  let db
  const originalFetch = globalThis.fetch
  const fetched = []
  try {
    execFileSync('git', ['init', '-q'], { cwd: tmp })
    writeFileSync(path.join(tmp, 'README.md'), '# issues demo\n')
    execFileSync('git', ['-C', tmp, 'add', 'README.md'])
    execFileSync('git', ['-C', tmp, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'initial commit'])
    db = makeDb(path.join(tmp, 'chat.db'))
    db.prepare('INSERT INTO objects(room_id,key,content,updated_at) VALUES(?,?,?,?)').run('general', 'repos-config', JSON.stringify({
      v: 1,
      repos: [{ id: 'demo-issues', kind: 'local', path: tmp, slug: 'owner/demo', enabled: true }],
      primary: 'demo-issues',
    }), new Date().toISOString())
    globalThis.fetch = async (url) => {
      fetched.push(String(url))
      return new Response(JSON.stringify([
        { number: 7, title: 'first issue', user: { login: 'alice' }, state: 'open', created_at: '2026-12-27T00:00:00Z', updated_at: '2026-12-27T01:00:00Z', comments: 2, labels: [{ name: 'bug' }] },
        { number: 8, title: 'a pull request is not an issue', user: { login: 'bob' }, state: 'open', updated_at: '2026-12-28T00:00:00Z', pull_request: { url: 'https://api.github.com/repos/owner/demo/pulls/8' } },
      ]), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    const collector = createReposCollector({ db, dir: tmp })
    try {
      const result = await collector.collect()
      assert.equal(result.ok, true)
      assert.deepEqual(result.errors, [])
      const digest = JSON.parse(db.prepare("SELECT content FROM objects WHERE room_id='general' AND key='repos-digest'").get().content)
      assert.deepEqual(digest.issues.map((x) => [x.slug, x.issue, x.title, x.author, x.comments, x.labels]), [['owner/demo', 7, 'first issue', 'alice', 2, ['bug']]])
      assert.equal(digest.issues[0].state, 'open')
      assert.ok(fetched.length >= 1)
      assert.ok(fetched.every((u) => u.includes('/issues?') && u.includes('state=open')))
      assert.ok(fetched.every((u) => !u.includes('/pulls')))
      assert.equal('prs' in digest, false)
    } finally {
      collector.stop()
    }
  } finally {
    globalThis.fetch = originalFetch
    try { db?.close() } catch {}
    rmSync(tmp, { recursive: true, force: true })
  }
})
