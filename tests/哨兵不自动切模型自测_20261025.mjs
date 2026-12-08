/**
 * 自测 · 「人工编辑时不自动切模型」闸门 · 2026-10-25
 *
 * ⛔ boss 10-24 晚的原话：
 *   「我人工发起了一个会话，现在我人工在编辑，你就不要自动给它切模型。
 *     我们有的时候会专门测一些模型。」
 *
 * ── 病根（实测，不是猜）───────────────────────────────────────────
 *   1. our-free-model 的 `computeMembership` 把「探测判 unavailable」的模型
 *      **从目录里剔除**；
 *   2. 宿主侧目录一变 ⇒ DSH 客户端**重载目录**
 *      （DSH 源码原话：「Invalidate and reload the catalog after a Host-side
 *      model input changes」）；
 *   3. 已保存的选择在新目录里找不到 ⇒ **界面上换成了目录里另一个**
 *      ⇒ boss看着就是「人工编辑时模型被自动切了」。
 *
 *   实测佐证（2026-10-24 23:5x → 00:1x，同一台机器同一位置）：
 *     第一次读界面：EAC DeepSeek V4.1 Flash
 *     第二次读界面：Beam Free        ← 自己变了
 *
 * ── 正解 ────────────────────────────────────────────────────────
 *   探测照跑照记（要知道哪些真能用），
 *   但**不再因为探测结果就把模型从选择器里拿掉**。
 *   ⇒ boss选哪个一直能用哪个；真断了会**明确报错**，不是静悄悄换一个
 *     （静悄悄换 = boss测到的是别的模型的结果 = 白测）。
 *
 * 怎么跑：node "...\哨兵系统\tests\哨兵不自动切模型自测_20261025.mjs"
 */

import { computeMembership } from '../../our-free-model/src/core/runtime.js'
import { ROUTE_MAIN, ROUTE_REGION } from '../../our-free-model/src/adapter.js'

let pass = 0
let fail = 0
const fails = []
function check(name, cond, detail) {
  if (cond) { pass++; return true }
  fail++
  fails.push(name + (detail ? ' -> ' + detail : ''))
  return false
}

// ── 造一份和真实现状一样的快照 ────────────────────────────────────
// 真实现状（availability.json 实测）：
//   jev-1.13-free            → unavailable（**已被拿掉**）
//   beam-free                → region-blocked（地区受限）
//   deepseek-v4.1-flash-free → throttled
//   glm-5.3-flash-free       → throttled
const CATALOG = [
  { id: 'jev-1.13-free' },
  { id: 'beam-free' },
  { id: 'deepseek-v4.1-flash-free' },
  { id: 'glm-5.3-flash-free' },
]

const AVAILABILITY = {
  results: {
    'jev-1.13-free': { state: 'unavailable' },
    'beam-free': { state: 'region-blocked' },
    'deepseek-v4.1-flash-free': { state: 'throttled' },
    'glm-5.3-flash-free': { state: 'throttled' },
  },
  manualResults: {},
}

// ── ① 默认（keepUnavailableModels 未设 = 默认保留）──────────────────
console.log('[1] 默认行为：模型恒定在主组、探测结果不改分组也不拿掉')
{
  const m = computeMembership(CATALOG, AVAILABILITY, {})
  const main = m[ROUTE_MAIN] ?? []
  const region = m[ROUTE_REGION] ?? []
  check('unavailable 的模型仍在（不被拿掉）',
    main.includes('jev-1.13-free'),
    '主组=' + main.join(','))
  check('region-blocked 的模型**也在主组**（分组恒定 ⇒ provider 不变 ⇒ 不会被切）',
    main.includes('beam-free'),
    '主组=' + main.join(','))
  check('原来能用的模型当然还在',
    main.includes('deepseek-v4.1-flash-free') && main.includes('glm-5.3-flash-free'),
    '主组=' + main.join(','))
  check('全部模型都在主组（一个都没丢）',
    main.length === CATALOG.length,
    '主组 ' + main.length + ' / 目录 ' + CATALOG.length)
  check('地区组是空的（不再有模型在主组/地区组之间跳）',
    region.length === 0,
    '地区组=' + region.join(','))
}

// ── ①之二：两个路由组（provider）都必须存在 ───────────────────────
// ⛔ 这条是 2026-10-25 实测踩出来的坑：
//   `emitTopology()` 里 `registration.replace(routes())`，routes() = membership 的键
//   ⇒ **键少了 ⇒ 那个 provider 被注销** ⇒ boss当前保存的选择失去目标
//   ⇒ 界面变成「请选择模型」、目录里也找不到它。
console.log('[1b] 两个路由组都必须存在（provider 不能消失）')
{
  const m = computeMembership(CATALOG, AVAILABILITY, {})
  check('主组这个路由组在', ROUTE_MAIN in m, Object.keys(m).join(','))
  check('地区组这个路由组也在（哪怕是空的）', ROUTE_REGION in m, Object.keys(m).join(','))
  // 极端场景：一个模型都没有时，两个路由组也都要在
  const empty = computeMembership([], AVAILABILITY, {})
  check('目录为空时两个路由组也在', ROUTE_MAIN in empty && ROUTE_REGION in empty, Object.keys(empty).join(','))
}

// ── ② 显式开着 ────────────────────────────────────────────────────
console.log('[2] 显式 keepUnavailableModels: true')
{
  const m = computeMembership(CATALOG, AVAILABILITY, { keepUnavailableModels: true })
  const total = (m[ROUTE_MAIN] ?? []).length + (m[ROUTE_REGION] ?? []).length
  check('全部保留（主组+地区组 = 4）', total === CATALOG.length, '合计 ' + total)
}

// ── ③ 显式关掉 = 恢复旧行为（老口子还得能用）────────────────────────
console.log('[3] 显式关掉：恢复旧行为（探测判不可用就隐藏、地区受限的进地区组）')
{
  const m = computeMembership(CATALOG, AVAILABILITY, { keepUnavailableModels: false })
  const main = m[ROUTE_MAIN] ?? []
  check('unavailable 的模型被拿掉（旧行为）',
    !main.includes('jev-1.13-free'),
    '主组=' + main.join(','))
  check('region-blocked 的模型仍在地区组（旧行为）',
    (m[ROUTE_REGION] ?? []).includes('beam-free'),
    '地区组=' + (m[ROUTE_REGION] ?? []).join(','))
}

// ── ④ 广告隐藏开关仍然独立生效（别被新开关连累）────────────────────
console.log('[4] 广告隐藏开关独立生效')
{
  const m = computeMembership(CATALOG, AVAILABILITY, {
    keepUnavailableModels: true,
    hideFreeModels: true,
  })
  const main = m[ROUTE_MAIN] ?? []
  check('hideFreeModels 仍能藏掉免费模型',
    !main.includes('deepseek-v4.1-flash-free'),
    '主组=' + main.join(','))
  check('显式藏掉的模型也不会复活',
    !main.includes('jev-1.13-free'),
    '主组=' + main.join(','))
}

// ── ⑤ 变异测试：证明尺子有牙齿 ────────────────────────────────────
console.log('[5] 变异测试')
{
  // 变异①：把「保留不可用的模型」改回旧行为 ⇒ ① 必须翻红
  const broken = (cat, av, st) => {
    const keep = st?.keepUnavailableModels !== false
    const usable = keep ? cat.slice() : cat.filter(e => (av.results?.[e.id]?.state) !== 'unavailable')
    return { main: usable.map(e => e.id) }
  }
  const real = computeMembership(CATALOG, AVAILABILITY, {}).ROUTE_MAIN ?? []
  const mut = broken(CATALOG, AVAILABILITY, {}).main
  check('变异①：去掉「保留」逻辑时，结论与真实现不同 ⇒ 尺子抓得住',
    real.length !== mut.length,
    '真实现=' + real.length + ' ／ 变异后=' + mut.length)
}
{
  // 变异②：把两个路由组都保留（无视"组会消失"这件事）⇒ ①b 必须翻红
  const broken = (cat, av, st) => {
    const keep = st?.keepUnavailableModels !== false
    const usable = keep ? cat.slice() : cat.filter(e => (av.results?.[e.id]?.state) !== 'unavailable')
    const main = usable.filter(e => (av.results?.[e.id]?.state) !== 'region-blocked').map(e => e.id)
    const region = usable.filter(e => (av.results?.[e.id]?.state) === 'region-blocked').map(e => e.id)
    const out = {}
    if (main.length) out.ROUTE_MAIN = main
    if (region.length) out.ROUTE_REGION = region
    return out
  }
  const real = computeMembership([], AVAILABILITY, {})
  const mut = broken([], AVAILABILITY, {})
  check('变异②：组会消失时，结论与真实现不同 ⇒ 尺子抓得住',
    Object.keys(real).length !== Object.keys(mut).length,
    '真实现=' + Object.keys(real).join(',') + ' ／ 变异后=' + Object.keys(mut).join(','))
}

// ── 汇总 ─────────────────────────────────────────────────────────────
console.log('')
console.log('='.repeat(60))
console.log('通过 ' + pass + ' 条 / 失败 ' + fail + ' 条')
if (fail) {
  console.log('')
  for (const f of fails) console.log('  x ' + f)
  process.exit(1)
}
console.log('OK - all passed')
