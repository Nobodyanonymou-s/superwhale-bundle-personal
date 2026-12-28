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
      assert.deepEqual(digest.prs, [])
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
