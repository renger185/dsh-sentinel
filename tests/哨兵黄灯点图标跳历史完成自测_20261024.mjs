/**
 * 哨兵 · 「黄灯时点图标，直接跳历史完成」自测（2026-10-24）
 *
 * boss原话：
 *   「当哨兵任务亮黄灯的时候，说明任务已经完成了，那么这个时候你点击哨兵图标，
 *    应该是自动转跳，历史完成任务。」
 *
 * 口径：
 *   · 黄灯（有任务跑完还没看，unread > 0）→ 点图标直接开**历史完成**
 *   · 其它（绿 / 红 / 没巡检过）→ 还是开「哨兵任务」默认页
 *   · 面板**已经开着**时再点图标，也要跳（不能因为没重新挂载就不跳）
 *
 * 自测两半：
 *   A. 源码静态核对（随时可跑）
 *   B. 浏览器实测：把 /status 的 unread 打桩成 3（模拟黄灯）→ 真点图标；
 *      再跑一遍不打桩（正常灯色）→ 应落「哨兵任务」
 *
 * 怎么跑：
 *   node 哨兵黄灯点图标跳历史完成自测_20261024.mjs
 *   node 哨兵黄灯点图标跳历史完成自测_20261024.mjs --browser
 * 退出码 0 = 全过
 */
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'

const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统'
const CLIENT = join(SRC, 'plugin', 'client.js')
const DRIVER = join(SRC, 'tests', 'cdp_drive_20261024.mjs')
const VERIFY = join(SRC, 'tests', 'cdp_verify_yellow_jump.js')
const FORCE = join(SRC, 'tests', 'cdp_force_yellow.js')

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (extra ? '　' + extra : '')) }
}

const src = readFileSync(CLIENT, 'utf8')

console.log('· A 源码静态核对')
ok('① 黄灯判定就是「有跑完没看」（unread > 0）',
  /const unread = typeof data\.unread === 'number' \? data\.unread : 0;/.test(src)
  && /if \(unread > 0\) return 'warn';/.test(src))
ok('② 点图标时按灯色决定落哪一页（黄→历史完成，其它→哨兵任务）',
  /const wantTab = lamp === 'warn' \? 'history' : 'own';/.test(src))
ok('③ 面板没开时：挂载前先把目标页记下来', /pendingTabFromIcon = wantTab;/.test(src))
ok('④ 面板已开着时：发事件让里面跳页',
  /window\.dispatchEvent\(new CustomEvent\(OPEN_TAB_EVENT/.test(src))
ok('⑤ 面板挂载时读这个目标页（默认仍是哨兵任务）',
  /const want = pendingTabFromIcon \|\| 'own';/.test(src))
ok('⑥ 面板里监听事件并切页',
  /window\.addEventListener\(OPEN_TAB_EVENT, onOpen\)/.test(src)
  && /setTab\(want\)/.test(src))
ok('⑦ 悬浮提示里说明了「点一下直接看历史完成」',
  /点一下直接看「历史完成」/.test(src))

// ── ⑧⑨⑩ 2026-10-26 15:3x boss拍板的两件事（方案 A ＋ 轮询 30 秒→10 秒）──
//   A：点「看这次」看完一条 ⇒ 顶部灯／侧边栏 +N **当场**跟着变，不等轮询
//     （否则「未读黄标已经没了、顶部还写着 +1」自相矛盾）
//   轮询：30000 → 10000（boss原话「把轮询的 30 秒改成 10 秒」）
ok('⑧ 轮询间隔 = 10 秒（boss 10-26 拍板，不许漂回 30 秒）',
  /const POLL_MS = 10000;/.test(src) && !/const POLL_MS = 30000;/.test(src))
ok('⑨ 三处记账点都触发了「立刻刷新」（任务详情／历史归档行／历史普通行）',
  (src.match(/bumpStatusNow\(\);/g) || []).length >= 3,
  '实际 ' + (src.match(/bumpStatusNow\(\);/g) || []).length + ' 处')
ok('⑩ 顶部灯与侧边栏灯**两处都订阅**了立刻刷新（漏一处就会一边变一边不变）',
  // ⚠️ 只数**调用点**：`function useStatusBump() {` 的定义里也含 "useStatusBump()"，
  //   直接数出现次数会虚高 1 ⇒ 少接一处也可能被判成「两处都在」（假绿）。
  (src.match(/=\s*useStatusBump\(\)/g) || []).length >= 2,
  '实际订阅点 ' + (src.match(/=\s*useStatusBump\(\)/g) || []).length + ' 处')

const runBrowser = (opts) => {
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_jump_test_'))
  const stepsFile = join(dir, 'steps.json')
  const steps = []
  if (opts && opts.forceYellow) steps.push({ do: 'preloadScript', file: FORCE.replace(/\\/g, '/') })
  steps.push({ do: 'mintAuth', authority: '127.0.0.1:45123' })
  steps.push({ do: 'nav', url: 'http://127.0.0.1:45123/', wait: 10000 })
  steps.push({ do: 'evalFile', label: 'jump', file: VERIFY.replace(/\\/g, '/') })
  writeFileSync(stepsFile, JSON.stringify(steps), 'utf8')
  const r = spawnSync(process.execPath, [DRIVER, stepsFile], { encoding: 'utf8', timeout: 300000 })
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  try {
    const parsed = JSON.parse(r.stdout)
    const v = (parsed.results || []).find((x) => x.step === 'evalFile')
    return (v && v.value) || null
  } catch {
    return { error: String((r && r.stderr) || '').slice(0, 300) }
  }
}

console.log('')
if (process.argv.includes('--browser')) {
  console.log('· B 浏览器实测 · 场景一：黄灯（unread=3）点图标')
  const yellow = runBrowser({ forceYellow: true })
  if (!yellow || !Array.isArray(yellow.steps)) {
    fail++
    console.log('  ❌ 跑不起来：' + JSON.stringify(yellow))
  } else {
    const click = yellow.steps.find((s) => s.case === 'yellow-click')
    const reclick = yellow.steps.find((s) => s.case === 'yellow-reclick')
    ok('B① 面板没开时点图标 → 直接落在「历史完成」', click && click.page === 'history', JSON.stringify(click))
    ok('B② 面板开着（我先切到哨兵任务）再点图标 → 仍然跳到「历史完成」',
      reclick && reclick.before === 'own' && reclick.page === 'history', JSON.stringify(reclick))
    ok('B③ 图标悬浮提示里写了「点一下直接看历史完成」',
      String(yellow.tip || '').includes('历史完成'), String(yellow.tip || '').slice(0, 120))
  }

  console.log('· B 浏览器实测 · 场景二：正常灯色（不打桩）点图标')
  const normal = runBrowser({})
  if (!normal || !Array.isArray(normal.steps)) {
    fail++
    console.log('  ❌ 跑不起来：' + JSON.stringify(normal))
  } else {
    const click = normal.steps.find((s) => s.case === 'yellow-click')
    ok('B④ 非黄灯时点图标 → 还是「哨兵任务」默认页（老行为没被改坏）',
      click && click.page === 'own', JSON.stringify(click))
  }
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
