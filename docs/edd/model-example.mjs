// 《EDD 经济学与数学模型》的合成算例，不连接载体或数据库。
import { strict as assert } from 'node:assert'

const hoursPerDay = 8
const v1 = { simple: 1, complex: 1.5, high: 2.5 }

// §4 同等范围的复杂任务。额外复核费按整元输入。
function compare(count, review) {
  const fixed = 600
  const unitA = 60 + review
  const unitB = 100
  const a = fixed + count * unitA
  const b = count * unitB
  const crossover = unitA < unitB ? fixed / (unitB - unitA) : null
  return {
    件数: count, 每件额外复核费: review, 各自EDD: count * v1.complex,
    A成本: a, B成本: b, A节省: b - a, 等成本件数: crossover,
    A严格省钱的最少件数: crossover === null ? null : Math.floor(crossover) + 1,
  }
}

// 两种复核费情景等概率，其他条件相同。先决策与先观察的期望成本差。
const mean = values => values.reduce((sum, x) => sum + x, 0) / values.length
const scenarios = [0, 20].map(h => compare(20, h))
const before = Math.min(mean(scenarios.map(x => x.A成本)), mean(scenarios.map(x => x.B成本)))
const informed = mean(scenarios.map(x => Math.min(x.A成本, x.B成本)))

// §5 按原额的比例逐笔调整，正数冲减、负数冲回。这里只模拟单一归因。
function netAmount(original, ratios) {
  const loss = ratios.reduce((total, ratio) => {
    const next = total + ratio
    if (!(next >= 0 && next <= 1)) throw new RangeError('累计冲减超出原额范围')
    return next
  }, 0)
  return original * (1 - loss)
}

function reserve(original, survivalNow, survivalEnd, severity) {
  if (!(0 <= survivalEnd && survivalEnd <= survivalNow && survivalNow <= 1)) {
    throw new RangeError('生存率须在 0 到 1 之间且不递增')
  }
  if (survivalNow === 0) return null
  if (survivalEnd === survivalNow) return 0
  if (!(typeof severity === 'number' && 0 <= severity && severity <= 1)) return null
  return original * severity * (1 - survivalEnd / survivalNow)
}

function median(values) {
  if (!values.length) return null
  const sorted = values.toSorted((a, b) => a - b)
  const mid = Math.floor(values.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

// §6 小样本中位数的双侧区间。依次累加 Bin(n, 0.5) 的左尾。
function medianInterval(hours) {
  const sorted = hours.toSorted((a, b) => a - b)
  const n = sorted.length
  let mass = 2 ** -n
  let tail = 0
  let interval = null
  for (let i = 0; i < n / 2; i++) {
    tail += mass
    if (2 * tail > 0.05) break
    interval = { lower: sorted[i], upper: sorted[n - 1 - i], coverage: 1 - 2 * tail }
    mass *= (n - i) / (i + 1)
  }
  return interval
}

function mae(actual, predicted) {
  return actual.reduce((sum, h, i) => sum + Math.abs(h - predicted[i]), 0) / actual.length
}

// §7 固定一组件数，用两张标准工时表分别估算，缺测时不补零。
function basket(counts, base, current) {
  const keys = Object.keys(counts).filter(k => counts[k] > 0)
  if (keys.some(k => !(base[k] > 0 && current[k] > 0))) return null
  const total = table => keys.reduce((sum, k) => sum + counts[k] * table[k], 0) / hoursPerDay
  const nominal = total(base)
  const sampled = total(current)
  return nominal > 0 ? { nominal, sampled, ratio: sampled / nominal } : null
}

const display = value => Number(value.toFixed(4))
const [count = 20, review = 0] = process.argv.slice(2).map(Number)
if (process.argv.length > 4 || ![count, review].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 1_000_000)) {
  throw new Error('用法 node docs/edd/model-example.mjs [件数] [每件额外复核费]，各填 0 至 1000000 的整数')
}

const lossAdjusted = netAmount(v1.complex, [0.4, -0.2])
const remainingRisk = reserve(v1.complex, 0.90, 0.81, 0.4)
const sample = [8, 9, 10, 11, 12, 13, 14, 16, 22]
const interval = medianInterval(sample)
const actual = [9, 13, 19]
const flatError = mae(actual, [10, 10, 10])
const tierError = mae(actual, [8, 12, 20])
const base = { simple: 8, complex: 12 }
const mix = { simple: 2, complex: 1 }
const bothFaster = basket(mix, base, { simple: 6, complex: 9 })
const changed = { simple: 4, complex: 12 }
const currentMix = basket(mix, base, changed)
const baseMix = basket({ simple: 1, complex: 2 }, base, changed)

// §8 假设已筛出同类、独立且已结算的样本。演示统计量，不执行报价发布。
const trades = [{ yuan: 100, edd: 1 }, { yuan: 240, edd: 2 }, { yuan: 2000, edd: 10 }]
const typical = median(trades.map(r => r.yuan / r.edd))
const pooled = trades.reduce((s, r) => s + r.yuan, 0) / trades.reduce((s, r) => s + r.edd, 0)

// 对照正文并检查容易误读的边界情形。
assert.deepEqual([0, 10, 20].map(h => compare(20, h).A节省), [200, 0, -200])
assert.equal(compare(15, 0).A严格省钱的最少件数, 16)
assert.equal(compare(20, 40).等成本件数, null)
assert.deepEqual([before, informed, before - informed], [2000, 1900, 100])
assert.equal(display(lossAdjusted), 1.2)
assert.throws(() => netAmount(1.5, [0.4, -0.2, 1]), RangeError)
assert.equal(display(remainingRisk), 0.06)
assert.equal(reserve(1.5, 0.81, 0.81), 0)
assert.equal(reserve(1.5, 0, 0), null)
assert.equal(medianInterval(sample.slice(0, 5)), null)
assert.deepEqual(interval, { lower: 9, upper: 16, coverage: 1 - 20 / 512 })
assert.deepEqual([flatError, tierError], [13 / 3, 1])
assert.deepEqual(bothFaster, { nominal: 3.5, sampled: 2.625, ratio: 0.75 })
assert.deepEqual([currentMix.ratio, baseMix.ratio], [20 / 28, 28 / 32])
assert.equal(basket(mix, base, { simple: 4 }), null)
assert.equal(basket({ simple: 0 }, base, changed), null)
assert.deepEqual([typical, pooled, median([])], [120, 180, null])

console.log('§4 同范围交付，费用单位为元，null 表示不存在相应交点或件数')
console.table([compare(count, review)])
console.log('§4.4 固定算例（20 件，两种复核费等概率），完美信息最多节省（元）', before - informed)
console.log('§5 冲回后净额与另一笔未出险任务的风险量（EDD）', display(lossAdjusted), display(remainingRisk))
console.log('§6 中位数（小时）', median(sample), '区间与覆盖率', interval)
console.log('§6 平均绝对误差（小时），统一预测与三档预测', display(flatError), tierError)
console.log('§7 同一批任务按基期、当期计量及其比值', bothFaster)
console.log('§7 工时非同比变化，当期与基期件数下的比值', display(currentMix.ratio), baseMix.ratio)
console.log('§8 模拟逐笔中位数与总额除以总量（元/EDD）', typical, pooled)
