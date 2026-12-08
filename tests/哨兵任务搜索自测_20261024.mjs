/**
 * 哨兵 · 任务搜索 · 自测（2026-10-24）
 *
 * ⛔ boss原话：「在哨兵任务里面新建哨兵任务，后面增加一个自定义搜索，
 *   支持精确跟模糊搜索，可以快速的搜索出当前的哨兵任务。」
 *
 * ⚠️ 判据的判据（这份自测要证明两件事）：
 *   ① **模糊**＝输入的词**出现在**任务名/提示词/来源脚本里就算命中；
 *   ② **精确**＝任务名/提示词/来源脚本**完全等于**输入才算命中；
 *   ③ **没输词 = 不过滤**（全显示）—— 这是最容易写错的一条：
 *      写成「空词命中不了任何东西」⇒ boss清空搜索框后**任务全没了**。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵任务搜索自测_20261024.mjs"
 */

import {
  normalize, matchTask, filterTasks, matchWhere,
} from '../plugin/sentinel_search.js'

let pass = 0
let fail = 0
const fails = []
function check(name, cond, detail) {
  if (cond) { pass++; return true }
  fail++
  fails.push(name + (detail ? ' -> ' + detail : ''))
  return false
}

// 真实任务样本（照哨兵任务表里的实际名字编的）
const TASKS = [
  { id: '每日会话总结', title: '每日会话总结', prompt: '把今天所有会话的要点整理成一份总结', fromScript: '' },
  { id: 'GBrain 六检体检', title: 'GBrain 六检体检', prompt: '跑 gbrain 的六项体检', fromScript: 'check_gbrain_health.py' },
  { id: '哨兵系统·每日巡检', title: '哨兵系统·每日巡检', prompt: '拿总账比系统，任务被删/被停/被改就推企微', fromScript: '' },
  { id: '体检脚本巡检', title: '体检脚本巡检', prompt: '巡检所有体检脚本的返回码', fromScript: 'check_health.py' },
  // ⚠️ 这一条**故意**让任务名里没有「企微」二字，只有提示词里有
  //   ⇒ 专门用来验「提示词包含」这条路（不然会先命中任务名，测不到）。
  { id: '告警推送', title: '告警推送', prompt: '异常时推企微 p2 群', fromScript: '' },
]

// ── ① 归一化 ───────────────────────────────────────────────────────
console.log('[1] 归一化（不区分大小写、不吃空格）')
check("'ABC' -> 'abc'", normalize('ABC') === 'abc')
check("' a b ' -> 'ab'", normalize(' a b ') === 'ab', normalize(' a b '))
check('空 -> 空串', normalize('') === '')
check('null -> 空串', normalize(null) === '')

// ── ② 模糊匹配 ─────────────────────────────────────────────────────
console.log('[2] 模糊匹配')
check('任务名包含「体检」→ 命中 GBrain 六检体检',
  matchTask(TASKS[1], '体检') === true)
check('任务名包含「体检」→ 也命中 体检脚本巡检',
  matchTask(TASKS[3], '体检') === true)
check('提示词包含「巡检」→ 命中哨兵系统·每日巡检',
  matchTask(TASKS[2], '巡检') === true)
check('来源脚本包含「check_gbrain」→ 命中 GBrain 六检体检',
  matchTask(TASKS[1], 'check_gbrain') === true)
check('不存在的词 → 不命中',
  matchTask(TASKS[0], '压根没有这个词') === false)
check('大小写不同 → 也能命中',
  matchTask(TASKS[1], 'gbrain') === true)

// ── ③ 精确匹配 ─────────────────────────────────────────────────────
console.log('[3] 精确匹配')
check('任务名完全一致 → 命中',
  matchTask(TASKS[0], '每日会话总结', { exact: true }) === true)
check('只是包含 → 精确模式**不**命中',
  matchTask(TASKS[1], '体检', { exact: true }) === false)
check('精确模式下用完整名字 → 命中',
  matchTask(TASKS[1], 'GBrain 六检体检', { exact: true }) === true)
check('精确模式下提示词完全一致 → 命中',
  matchTask(TASKS[2], '拿总账比系统，任务被删/被停/被改就推企微', { exact: true }) === true)

// ── ④ 空词 = 不过滤（最容易写错的一条）─────────────────────────────
console.log('[4] 空词 = 不过滤')
check('空词 → 命中（不过滤）', matchTask(TASKS[0], '') === true)
check('只有空格 → 也算不过滤', matchTask(TASKS[0], '   ') === true)
check('filterTasks 空词 → 原样返回全部',
  filterTasks(TASKS, '').length === TASKS.length)
check('filterTasks 空词 → 顺序不变',
  filterTasks(TASKS, '').map((t) => t.id).join(',') === TASKS.map((t) => t.id).join(','))
check('filterTasks undefined 词 → 原样返回全部',
  filterTasks(TASKS, undefined).length === TASKS.length)

// ── ⑤ 筛选整批 ─────────────────────────────────────────────────────
console.log('[5] 筛选整批')
{
  const f = filterTasks(TASKS, '体检')
  check('模糊「体检」→ 命中 2 条', f.length === 2, '实际 ' + f.length)
  const e = filterTasks(TASKS, '体检', { exact: true })
  check('精确「体检」→ 命中 0 条', e.length === 0, '实际 ' + e.length)
  const e2 = filterTasks(TASKS, 'GBrain 六检体检', { exact: true })
  check('精确「GBrain 六检体检」→ 命中 1 条', e2.length === 1, '实际 ' + e2.length)
  check('筛选保持原顺序',
    filterTasks(TASKS, '巡检').map((t) => t.id).join(',') === '哨兵系统·每日巡检,体检脚本巡检')
  check('filterTasks 非数组 → 返回空数组',
    Array.isArray(filterTasks(null, 'x')) && filterTasks(null, 'x').length === 0)
}

// ── ⑥ 命中位置说明 ─────────────────────────────────────────────────
console.log('[6] 命中位置说明')
check('模糊命中任务名 → 「任务名包含」',
  matchWhere(TASKS[1], '体检') === '任务名包含')
check('模糊命中提示词 → 「提示词包含」',
  matchWhere(TASKS[4], '企微') === '提示词包含', matchWhere(TASKS[4], '企微'))
check('精确命中 → 「任务名完全一致」',
  matchWhere(TASKS[0], '每日会话总结', { exact: true }) === '任务名完全一致')
check('没命中 → 空串',
  matchWhere(TASKS[0], '压根没有', { exact: true }) === '')

// ── ⑦ 变异测试：证明尺子有牙齿 ────────────────────────────────────
console.log('[7] 变异测试')
{
  // 变异①：把「空词 = 不过滤」改成「空词 = 不命中任何东西」
  //   ⇒ 这是**最危险的一个错**（boss清空搜索框 → 任务全没了）
  //   ⇒ 断言「变异后与真实现**不同**」才说明尺子抓得住。
  const real = matchTask(TASKS[0], '')
  //   ⛔ 变异必须真的改掉行为：空词时**直接返回 false**（不命中的意思）
  const broken = (t, kw) => (String(kw || '').trim() ? true : false)
  const mut = broken(TASKS[0], '')
  check('变异①：空词改成「不命中」时，结论与真实现不同 ⇒ 尺子抓得住',
    real !== mut,
    '真实现=' + real + ' ／ 变异后=' + mut + ' ⇒ 两者相同 ⇒ 断言没牙齿')
}
{
  // 变异②：把「精确」改成「模糊」（精确模式也会带出包含的）
  const real = matchTask(TASKS[1], '体检', { exact: true })
  const broken = (t, kw) => {
    const title = normalize(t.title || t.id)
    const prompt = normalize(t.prompt)
    const k = normalize(kw)
    return title.indexOf(k) >= 0 || prompt.indexOf(k) >= 0
  }
  const mut = broken(TASKS[1], '体检')
  check('变异②：精确改成模糊时，结论与真实现不同 ⇒ 尺子抓得住',
    real !== mut,
    '真实现=' + real + ' ／ 变异后=' + mut + ' ⇒ 两者相同 ⇒ 断言没牙齿')
}
{
  // 变异③：把「大小写不敏感」改成「敏感」
  const real = matchTask(TASKS[1], 'gbrain')
  const broken = (t, kw) => String(t.title || t.id).indexOf(String(kw)) >= 0
  const mut = broken(TASKS[1], 'gbrain')
  check('变异③：大小写敏感时，结论与真实现不同 ⇒ 尺子抓得住',
    real !== mut,
    '真实现=' + real + ' ／ 变异后=' + mut + ' ⇒ 两者相同 ⇒ 断言没牙齿')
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
