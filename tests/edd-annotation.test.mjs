import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { validateCsv } from '../docs/edd/validate-annotations.mjs'

const example = new URL('../docs/edd/annotation-template.example.csv', import.meta.url)
const guide = new URL('../docs/edd/annotation-guide.md', import.meta.url)
const card = new URL('../docs/edd/annotation-card.md', import.meta.url)

test('EDD annotation example follows the human-review schema', () => {
  const errors = validateCsv(readFileSync(example, 'utf8'))
  assert.deepEqual(errors, [])
})

test('EDD annotation validator catches missing evidence and duplicate ids', () => {
  const source = readFileSync(example, 'utf8')
    .replace('sw-002,2026-Q4', 'sw-001,2026-Q4')
    .replace('pending,merge visible; acceptance checklist missing', 'pass,')
  const errors = validateCsv(source)
  assert.ok(errors.some((message) => message.includes('duplicate record_id')))
  assert.ok(errors.some((message) => message.includes('resolved rows require acceptance_evidence')))
})

test('EDD human annotation guide and card expose the same review vocabulary', () => {
  const guideText = readFileSync(guide, 'utf8')
  const cardText = readFileSync(card, 'utf8')
  for (const label of ['pending', 'duplicate', 'evidence_level', 'review_status']) {
    assert.ok(guideText.includes(label), `guide should define ${label}`)
    assert.ok(cardText.includes(label), `card should expose ${label}`)
  }
  assert.match(cardText, /edd.*standard_hours \/ 8/i)
})
