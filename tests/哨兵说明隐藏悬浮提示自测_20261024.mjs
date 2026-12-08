/**
 * 哨兵 · 「详细介绍藏起来、悬浮按钮才出来」自测（2026-10-24）
 *
 * boss原话：
 *   「哨兵系统里面，每一页对于文字的详细介绍功能，把它隐藏，
 *    当鼠标悬浮在一个按钮上面的时候，再跳出来介绍它是干嘛的」
 *
 * 做法：每页标题右边一个很小的「?」，鼠标悬浮才弹出整段说明；
 *      页签按钮、顶部工具按钮、行内操作按钮都挂上 title（悬浮说明它干嘛）。
 *
 * 自测两半：
 *   A. 源码静态核对（随时可跑）
 *   B. 浏览器实测（需 DSH 开着；真实悬浮 4 个页签的「?」，看说明是不是悬停才出现）
 *
 * 怎么跑：
 *   node 哨兵说明隐藏悬浮提示自测_20261024.mjs
 *   node 哨兵说明隐藏悬浮提示自测_20261024.mjs --browser
 * 退出码 0 = 全过
 */
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'

const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统'
const CLIENT = join(SRC, 'plugin', 'client.js')
const DRIVER = join(SRC, 'tests', 'cdp_drive_20261024.mjs')
const VERIFY = join(SRC, 'tests', 'cdp_verify_tooltip.js')

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (extra ? '　' + extra : '')) }
}

const src = readFileSync(CLIENT, 'utf8')

console.log('· A 源码静态核对')
ok('① 有悬浮说明组件 InfoTip', /function InfoTip\(\{ text, width \}\)/.test(src))
ok('①之二 悬浮才算出来（onMouseEnter/onMouseLeave）',
  /onMouseEnter: \(\) => setOpen\(true\)/.test(src) && /onMouseLeave: \(\) => setOpen\(false\)/.test(src))
ok('①之三 同时挂原生 title 兜底', /title: t,\s*\n\s*'aria-label': t/.test(src))
ok('①之四 点一下也能钉住（触屏没 hover）', /setOpen\(\(v\) => !v\)/.test(src))

ok('② 标题栏把说明收进「?」，不再常显整段文字',
  /h\(InfoTip, \{ text: sub \}\)/.test(src) && !/sub && h\('div', \{ style: SHARED\.tabSub \}/.test(src))
ok('②之二 两页的常显说明段落已删（SHARED.hint 不再被用）',
  !/h\('p', \{ style: SHARED\.hint \}/.test(src))
ok('②之三 现行脚本页右边那句说明也收进去了（不再常显）',
  !/'这一页只能看和调，不能新建任务 → 去「哨兵任务」页签建'/.test(src)
  && /这一页只能看和调，不能新建任务 → 去「哨兵任务」页签建/.test(src))

ok('③ 四个页签都带悬浮说明 tip',
  (src.match(/tip: '/g) || []).length >= 4, '实际 ' + (src.match(/tip: '/g) || []).length + ' 个')
ok('③之二 页签按钮渲染时挂 title', /title: t\.tip \|\| t\.name/.test(src))

const needTitles = ['定时关机', '自动备份', '模型链（全局）', '刷新', '立刻跑', '一键恢复']
for (const label of needTitles) {
  // 这个词可能在标题/注释里也出现，所以**把所有出现位置都试一遍**：
  // 只要有一处是「h('button' … title: … }, '标签')」，就算这个按钮带说明。
  const needle = "'" + label + "')"
  let idx = 0
  let has = false
  const spots = []
  while ((idx = src.indexOf(needle, idx)) >= 0) {
    spots.push(idx)
    const from = src.lastIndexOf("h('button'", idx)
    if (from >= 0 && idx - from < 1500 && /title:\s*['"]/.test(src.slice(from, idx + 10))) { has = true; break }
    idx += needle.length
  }
  ok('④ 按钮「' + label + '」有悬浮说明', has, '出现 ' + spots.length + ' 处：' + JSON.stringify(spots))
}

console.log('')
if (process.argv.includes('--browser')) {
  console.log('· B 浏览器实测（真悬浮 4 个页签的「?」，看说明是否"平时藏、悬停出"）')
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_tip_test_'))
  const stepsFile = join(dir, 'steps.json')
  writeFileSync(stepsFile, JSON.stringify([
    { do: 'mintAuth', authority: '127.0.0.1:45123' },
    { do: 'nav', url: 'http://127.0.0.1:45123/', wait: 10000 },
    { do: 'evalFile', label: 'tips', file: VERIFY.replace(/\\/g, '/') },
  ]), 'utf8')
  const r = spawnSync(process.execPath, [DRIVER, stepsFile], { encoding: 'utf8', timeout: 300000 })
  let parsed = null
  try { parsed = JSON.parse(r.stdout) } catch { /* 下面报 */ }
  const v = parsed && parsed.results && parsed.results.find((x) => x.step === 'evalFile')
  const data = v && v.value
  if (!data || !Array.isArray(data.tabs)) {
    fail++
    console.log('  ❌ 浏览器实测跑不起来：' + String((r && r.stderr) || '').slice(0, 300))
  } else {
    for (const t of data.tabs) {
      ok('B 页签「' + t.tab + '」：说明平时看不见', t.hiddenBefore === true, JSON.stringify(t))
      ok('B 页签「' + t.tab + '」：悬浮「?」后说明出现', t.hoverShows === true, JSON.stringify(t))
      ok('B 页签「' + t.tab + '」：鼠标移开后说明收起', t.hiddenAfter === true, JSON.stringify(t))
    }
    const tabsOk = Array.isArray(data.tabTitles) && data.tabTitles.length >= 4
      && data.tabTitles.every((x) => x && x[1])
    ok('B 四个页签按钮都带悬浮说明（title）', tabsOk, JSON.stringify(data.tabTitles))
    const btns = data.btnTitles || {}
    const btnsOk = ['定时关机', '自动备份', '模型链（全局）', '刷新'].every((k) => btns[k] && btns[k] !== 'NOT FOUND')
    ok('B 顶部工具按钮都带悬浮说明（title）', btnsOk, JSON.stringify(btns))
  }
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
