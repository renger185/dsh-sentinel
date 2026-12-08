/**
 * 哨兵 · 状态栏「一句话」文案自测（2026-10-24 12:2x）
 *
 * 起因：boss重载后看到「有 有 4 个模型不可用」，而且同一句里把
 *   **巡检快照的旧坏模型数**和**实时体检的备用链数**混着念，看着自相矛盾。
 *
 * 定稿措辞：灯红只说红灯原因；灯不红才说脚本/模型；模型数用实时体检的数，
 *   并说清"在不在备用链上"；体检过期就说"备用情况未知"。
 *
 * 怎么跑：node 哨兵状态文案自测_20261024.mjs
 * 退出码 0 = 全过
 */
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统'
const MOD = join(SRC, 'plugin', 'status_reason.js')
const INDEX = join(SRC, 'plugin', 'index.js')

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (extra ? '　' + extra : '')) }
}

const { buildStatusReason } = await import(pathToFileURL(MOD).href)
const R = (s) => buildStatusReason(Object.assign({
  winBad: 0, redN: 0, scriptBad: 0, modelBad: 0, modelDot: 0,
  fbTotal: 5, fbOk: 5, fbStale: false,
}, s))

console.log('· A 各种情况念一遍')
const allOk = R({})
ok('① 全好 → 「全部正常」', allOk === '全部正常', allOk)

const win = R({ winBad: 2 })
ok('② Windows 异常 → 只说这个', win === '有 2 处 Windows 任务异常', win)

const red = R({ redN: 1 })
ok('③ 哨兵中断 1 条 → 只说中断', red === '有 1 条哨兵任务中断/没跑起来（超 30 分钟）', red)

const both = R({ winBad: 1, redN: 2 })
ok('④ 两边都有 → 用顿号并列',
  both === '有 1 处 Windows 任务异常、2 条哨兵任务中断/没跑起来（超 30 分钟）', both)

const script = R({ scriptBad: 3 })
ok('⑤ 脚本挂了 → 红点那句', script === '任务系统正常，但有 3 个脚本跑挂了（红点）', script)

const modelOffChain = R({ modelBad: 1, fbTotal: 5, fbOk: 5 })
ok('⑥ 模型不可用但都不在备用链上 → 说清"不在链上、链都正常"',
  modelOffChain === '任务系统正常，但有 1 个模型不可用（都不在备用链上，备用链 5 个都正常）', modelOffChain)

const modelSome = R({ modelBad: 2, fbTotal: 5, fbOk: 3 })
ok('⑦ 备用链还有能用的 → 报还剩几个',
  modelSome === '任务系统正常，但有 2 个模型不可用，备用链还有 3 个能用（不闪紫点）', modelSome)

const dot = R({ modelDot: 1, modelBad: 5, fbTotal: 5, fbOk: 0 })
ok('⑧ 备用链全挂 → 紫点那句',
  dot === '任务系统正常，但备用模型 5 个全部不可用（紫点）', dot)

const stale = R({ modelBad: 4, fbStale: true })
ok('⑨ 体检过期 → 「备用情况未知」',
  stale === '任务系统正常，但有 4 个模型不可用（备用情况未知：模型体检结果过期）', stale)

const redOnly = R({ winBad: 1, modelBad: 4, scriptBad: 2 })
ok('⑩ 灯红时**不掺**脚本/模型（只说红灯原因）',
  redOnly === '有 1 处 Windows 任务异常' && !redOnly.includes('模型'), redOnly)

const all = [allOk, win, red, both, script, modelOffChain, modelSome, dot, stale, redOnly]
ok('⑪ 任何一句都不许出现「有 有」', all.every((s) => !s.includes('有 有')), JSON.stringify(all))
ok('⑫ 任何一句都不许出现「0 个脚本跑挂了」', all.every((s) => !s.includes('0 个脚本跑挂')))
ok('⑬ 真实数据那句（1 个不在链上的坏模型 + 链 5 个正常）',
  R({ modelBad: 1, fbTotal: 5, fbOk: 5 }) === '任务系统正常，但有 1 个模型不可用（都不在备用链上，备用链 5 个都正常）')

console.log('· B 接线核对（静态）')
const index = readFileSync(INDEX, 'utf8')
ok('⑭ 插件 import 了文案函数', /from '\.\/status_reason\.js'/.test(index))
ok('⑮ /status 用的是它（不再在 index.js 里手拼）',
  /reason: buildStatusReason\(\{/.test(index) && !/任务系统正常，但有 ' \+ bits\.join/.test(index))

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
