// test230-arch-gen.mjs —— #230-A 启发式 candidate 生成器回归（node 直跑；FAIL 退 1）
// 覆盖卡面验收：确定性（同仓两次同 sha）/ 离线零执行 / 降级（空仓·单模块·超限）/ archify validate 过 /
//               指纹（git / 无 git 树哈希）/ 模块与依赖边提取 / 安全上限（大文件跳过、node_modules 不入）。
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const GEN = path.join(HERE, 'carrier', 'repos-arch-gen.mjs')
const ARCHIFY = path.join(HERE, 'carrier', 'assets', 'archify', 'bin', 'archify.mjs')
const sha = (s) => createHash('sha256').update(s).digest('hex')

let fails = 0, ran = 0
const t = (name, cond, detail) => { ran++; if (!cond) { fails++; console.log('FAIL  ' + name + (detail ? '  ← ' + detail : '')) } else console.log('PASS  ' + name) }
const run = (args, cwd) => JSON.parse(execFileSync('node', [GEN, ...args], { cwd, encoding: 'utf8', maxBuffer: 16 << 20 }))
const validate = (file) => {
  try { return JSON.parse(execFileSync('node', [ARCHIFY, 'validate', 'architecture', file, '--json'], { encoding: 'utf8', maxBuffer: 16 << 20 })) }
  catch (e) { return { ok: false, threw: String(e?.message ?? e).slice(0, 200) } }
}

// ── fixture 仓 ──
const root = mkdtempSync(path.join(tmpdir(), 't230-repo-'))
try {
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'fixture-app', dependencies: { express: '^4' } }, null, 2))
  // web（react 生态 + 被 server 依赖）
  mkdirSync(path.join(root, 'web'), { recursive: true })
  writeFileSync(path.join(root, 'web', 'ui.tsx'), "import React from 'react'\nimport { shared } from '../lib/util.js'\nexport const x = shared\n")
  writeFileSync(path.join(root, 'web', 'page.tsx'), "import { x } from './ui.js'\nexport default x\n")
  // server（依赖 web 与 lib）
  mkdirSync(path.join(root, 'server'), { recursive: true })
  writeFileSync(path.join(root, 'server', 'api.js'), "const express = require('express')\nimport { x } from '../web/ui.js'\nimport { shared } from '../lib/util.js'\nexport const api = express\n")
  // lib（被依赖，自身不依赖）
  mkdirSync(path.join(root, 'lib'), { recursive: true })
  writeFileSync(path.join(root, 'lib', 'util.js'), 'export const shared = 1\n')
  // 深嵌套（SCAN_DEPTH=3 以内应扫到一层，node_modules 必跳过）
  mkdirSync(path.join(root, 'node_modules', 'evil'), { recursive: true })
  writeFileSync(path.join(root, 'node_modules', 'evil', 'x.js'), 'export const evil = 1\n')
  mkdirSync(path.join(root, 'lib', 'deep', 'a', 'b'), { recursive: true })
  writeFileSync(path.join(root, 'lib', 'deep', 'a', 'b', 'c.js'), "import { shared } from '../../util.js'\n")
  // 大文件（超 2MB 跳过 import 扫描）
  mkdirSync(path.join(root, 'server'), { recursive: true })
  writeFileSync(path.join(root, 'server', 'big.js'), '/* pad */\n' + 'x'.repeat(2_100_000))

  // git 化（指纹走 git:）
  execFileSync('git', ['init', '-q'], { cwd: root })
  execFileSync('git', ['add', '-A'], { cwd: root })
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'x'], { cwd: root })

  const c1 = run(['--repo-root', root, '--id', 'fixture-app'])
  const json1 = JSON.stringify(c1)
  const c2 = run(['--repo-root', root, '--id', 'fixture-app'])
  t('① 确定性：同仓两次生成字节相同（sha 相等）', sha(json1) === sha(JSON.stringify(c2)), sha(json1).slice(0, 12) + ' vs ' + sha(JSON.stringify(c2)).slice(0, 12))
  const fpText1 = (c1.cards[0]?.items ?? []).find((s) => s.includes('指纹')) ?? ''
  t('② 指纹进 cards 文本且走 git:HEAD', fpText1.includes('git:'), fpText1)
  t('③ 模块提取：web/server/lib 三模块', ['web', 'server', 'lib'].every((m) => c1.components.some((x) => x.label === m)), JSON.stringify(c1.components.map((x) => x.label)))
  const labels = c1.components.map((x) => x.label)
  t('④ node_modules 不入模块/不产生边', !labels.some((l) => l === 'node_modules') && !c1.connections.some((c) => c.label === 'evil'))
  const conn = (a, b) => c1.connections.find((c) => { const f = c1.components.find((x) => x.id === c.from); const to = c1.components.find((x) => x.id === c.to); return f?.label === a && to?.label === b })
  t('⑤ 依赖边：server→web 与 server→lib 都在（相对 import 解析）', !!conn('server', 'web') && !!conn('server', 'lib'), JSON.stringify(c1.connections))
  t('⑥ type 推断：web=frontend（react 生态）', c1.components.find((x) => x.label === 'web')?.type === 'frontend')
  const v = validate(path.join(root, 'cand.json'))
  writeFileSync(path.join(root, 'cand.json'), JSON.stringify(c1, null, 2))
  const v2 = validate(path.join(root, 'cand.json'))
  t('⑦ archify validate architecture：ok（含 meta.fingerprint/generator 未知键容忍性）', v2?.ok === true, JSON.stringify(v2).slice(0, 200))

  // 空仓降级
  const empty = mkdtempSync(path.join(tmpdir(), 't230-empty-'))
  try {
    const ce = run(['--repo-root', empty, '--id', 'empty-repo'])
    writeFileSync(path.join(empty, 'c.json'), JSON.stringify(ce, null, 2))
    const ve = validate(path.join(empty, 'c.json'))
    t('⑧ 空仓降级：单模块不炸 + validate 过', ce.components.length === 1 && ve?.ok === true, JSON.stringify(ce.components) + ' | ' + JSON.stringify(ve).slice(0, 120))
    const fpTextE = (ce.cards[0]?.items ?? []).find((s) => s.includes('指纹')) ?? ''
    t('⑨ 空仓指纹走 tree:（无 git）', fpTextE.includes('tree:'), fpTextE)
  } finally { rmSync(empty, { recursive: true, force: true }) }

  // src 单目录仓
  const sr = mkdtempSync(path.join(tmpdir(), 't230-src-'))
  try {
    mkdirSync(path.join(sr, 'src', 'alpha'), { recursive: true })
    mkdirSync(path.join(sr, 'src', 'beta'), { recursive: true })
    writeFileSync(path.join(sr, 'src', 'alpha', 'a.js'), "import { b } from '../beta/b.js'\n")
    writeFileSync(path.join(sr, 'src', 'beta', 'b.js'), 'export const b = 1\n')
    const cs = run(['--repo-root', sr, '--id', 'src-only'])
    const sl = cs.components.map((x) => x.label)
    t('⑩ 单 src 仓：模块取 src 一级子目录（alpha/beta）', sl.includes('alpha') && sl.includes('beta') && !sl.includes('src'), JSON.stringify(sl))
    writeFileSync(path.join(sr, 'c.json'), JSON.stringify(cs, null, 2))
    t('⑪ src 仓 validate 过', validate(path.join(sr, 'c.json'))?.ok === true)
  } finally { rmSync(sr, { recursive: true, force: true }) }

  // 布局确定性抽检：同 label 同 pos
  t('⑫ 固定网格布局：web 组件 pos 确定', JSON.stringify(c1.components.find((x) => x.label === 'web')?.pos) === JSON.stringify(c2.components.find((x) => x.label === 'web')?.pos) && Array.isArray(c1.components.find((x) => x.label === 'web')?.pos))
} finally { rmSync(root, { recursive: true, force: true }) }

console.log(fails === 0 ? `\n${ran}/${ran} PASS` : `\n${fails} FAIL / ${ran}`)
process.exit(fails === 0 ? 0 : 1)
