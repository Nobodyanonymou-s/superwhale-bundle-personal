#!/usr/bin/env node

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REQUIRED = [
  'record_id', 'batch_id', 'repo', 'pr', 'task_type', 'complexity',
  'event_at', 'recorded_at', 'dedupe_status', 'acceptance_status',
  'acceptance_evidence', 'evidence_level', 'evidence_refs', 'standard_hours', 'edd', 'annotator',
  'review_status', 'confidence',
]

const COMPLEXITIES = new Set(['simple', 'complex', 'high', 'unclassified'])
const DEDUPE = new Set(['unique', 'duplicate'])
const ACCEPTANCE = new Set(['pass', 'fail', 'pending'])
const REVIEW = new Set(['unreviewed', 'reviewed', 'adjudicated'])
const CONFIDENCE = new Set(['high', 'medium', 'low'])
const EVIDENCE = new Set(['A', 'B', 'C', 'D'])
const NUMERIC = new Set([
  'pr', 'standard_hours', 'edd', 'observed_hours', 'retry_count',
  'rework_hours', 'human_cost_cny', 'model_cost_cny', 'other_cost_cny',
])

function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i += 1 }
      else if (ch === '"') quoted = false
      else field += ch
    } else if (ch === '"' && field === '') quoted = true
    else if (ch === ',') { row.push(field); field = '' }
    else if (ch === '\n') { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = '' }
    else field += ch
  }
  if (quoted) throw new Error('unterminated quoted field')
  if (field.length || row.length) { row.push(field); rows.push(row) }
  return rows.filter((r) => r.some((v) => v.trim() !== ''))
}

function issue(line, message) { return `line ${line}: ${message}` }

export function validateCsv(text) {
  const rows = parseCsv(text)
  if (!rows.length) return ['file is empty']
  const [header, ...data] = rows
  const index = new Map(header.map((name, i) => [name.trim(), i]))
  const errors = []
  for (const name of REQUIRED) if (!index.has(name)) errors.push(`missing header: ${name}`)
  if (errors.length) return errors
  const get = (row, name) => (row[index.get(name)] || '').trim()
  const seen = new Map()
  for (let n = 0; n < data.length; n += 1) {
    const row = data[n]
    const line = n + 2
    const id = get(row, 'record_id')
    if (!id) errors.push(issue(line, 'record_id is required'))
    if (id && seen.has(id)) errors.push(issue(line, `duplicate record_id ${id}, first seen on line ${seen.get(id)}`))
    if (id) seen.set(id, line)
    for (const name of ['repo', 'batch_id', 'task_type', 'event_at', 'recorded_at', 'annotator']) {
      if (!get(row, name)) errors.push(issue(line, `${name} is required`))
    }
    const pr = get(row, 'pr')
    if (!/^\d+$/.test(pr) || Number(pr) < 1) errors.push(issue(line, 'pr must be a positive integer'))
    for (const name of ['event_at', 'recorded_at', 'defect_observed_at']) {
      const value = get(row, name)
      if (value && Number.isNaN(Date.parse(value))) errors.push(issue(line, `${name} must be an ISO date`))
    }
    const complexity = get(row, 'complexity')
    if (!COMPLEXITIES.has(complexity)) errors.push(issue(line, `complexity must be one of ${[...COMPLEXITIES].join(', ')}`))
    const dedupe = get(row, 'dedupe_status')
    if (!DEDUPE.has(dedupe)) errors.push(issue(line, `dedupe_status must be unique or duplicate`))
    if (dedupe === 'duplicate' && !get(row, 'duplicate_of')) errors.push(issue(line, 'duplicate rows require duplicate_of'))
    const acceptance = get(row, 'acceptance_status')
    if (!ACCEPTANCE.has(acceptance)) errors.push(issue(line, `acceptance_status must be pass, fail or pending`))
    if ((acceptance === 'pass' || acceptance === 'fail') && !get(row, 'acceptance_evidence')) errors.push(issue(line, 'resolved rows require acceptance_evidence'))
    const evidenceLevel = get(row, 'evidence_level')
    if (!EVIDENCE.has(evidenceLevel)) errors.push(issue(line, `evidence_level must be one of ${[...EVIDENCE].join(', ')}`))
    if (!get(row, 'evidence_refs')) errors.push(issue(line, 'evidence_refs is required'))
    const review = get(row, 'review_status')
    if (!REVIEW.has(review)) errors.push(issue(line, `review_status must be one of ${[...REVIEW].join(', ')}`))
    const confidence = get(row, 'confidence')
    if (!CONFIDENCE.has(confidence)) errors.push(issue(line, `confidence must be high, medium or low`))
    for (const name of NUMERIC) {
      const value = get(row, name)
      if (value && (!Number.isFinite(Number(value)) || Number(value) < 0)) errors.push(issue(line, `${name} must be a non-negative number`))
    }
    const hours = get(row, 'standard_hours')
    const edd = get(row, 'edd')
    if (acceptance === 'pass' && !edd) errors.push(issue(line, 'accepted rows require edd'))
    if (hours && edd && Math.abs(Number(edd) - Number(hours) / 8) > 0.01) {
      errors.push(issue(line, 'edd must equal standard_hours / 8 within 0.01'))
    }
  }
  return errors
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const path = process.argv[2]
  if (!path) {
    console.error('Usage: node docs/edd/validate-annotations.mjs <csv>')
    process.exitCode = 2
  } else {
    const errors = validateCsv(readFileSync(path, 'utf8'))
    if (errors.length) {
      console.error(errors.join('\n'))
      process.exitCode = 1
    } else {
      console.log('annotation CSV is valid')
    }
  }
}
