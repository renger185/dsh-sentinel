import { installLimitRescue } from '../plugin/_429接力.js'
import assert from 'node:assert/strict'

const intervals = []
const clears = []
const realSetInterval = global.setInterval
const realClearInterval = global.clearInterval
global.setInterval = (...args) => { intervals.push(args); return { unref() {} } }
global.clearInterval = (timer) => { clears.push(timer); return realClearInterval(timer) }
try {
  const first = installLimitRescue({ ctx: {}, watch: true, retryGapMs: 1 })
  first.stopWatch()
  const second = installLimitRescue({ ctx: {}, watch: true, retryGapMs: 1 })
  second.stopWatch()
  assert.equal(intervals.length, 2, '两次创建各有一个巡检计时器')
  assert.equal(clears.length, 2, '两次卸载都清掉自己的巡检计时器')
  console.log(JSON.stringify({ ok: true, created: intervals.length, cleared: clears.length }))
} finally {
  global.setInterval = realSetInterval
  global.clearInterval = realClearInterval
}
