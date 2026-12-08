/**
 * 哨兵 · 「点再看看打不开会话窗口」修复自测（2026-10-24）
 *
 * boss 2026-10-24 08:05 报：
 *   「在哨兵的历史完成里面点再看看，打不开会话窗口，你去检查是什么原因，应该是 bug」
 * 08:2x 补充：
 *   「新的会话窗口可能没有在 harness 上面显示，因为网页版可以看到，harness 上看不到」
 *
 * 【根因（读 DSH 客户端源码读出来的，message 里也叫 unknown session）】
 *   DSH 打开会话第一句就是：
 *     sessions.retain(id) → resolveTarget(id)
 *     if (!this.sessions.has(id) && !this.summaries.some(s => s.sessionId === id)) throw 'unknown session'
 *   —— 页面自己记的那份「会话清单」里没有这条，就直接抛错、什么都不打开。
 *   清单是「打开页面时拉一份 + 收增量」，页面开久了/断过连接就会比主机旧
 *   ⇒ 一直开着的 Harness 窗口点不开；新开的网页版点得开。
 *
 * 【修法】打开前先 sessions.refresh() 刷清单；投影刷新不挡打开（最多 1.2 秒）；
 *   打完再显式切面板；最后回读，没切过去就如实报（不再点了没反应）。
 *
 * 这个自测分两半：
 *   A. 源码静态核对（不需要浏览器，随时可跑）
 *   B. 浏览器实测（需要 DSH 开着；会真点 3 条「再看看」，靠 CDP 驱动本机 Chrome）
 *
 * 怎么跑：
 *   node 哨兵会话打开修复自测_20261024.mjs          # 只跑 A（快）
 *   node 哨兵会话打开修复自测_20261024.mjs --browser # A + B（约 1 分钟）
 * 退出码 0 = 全过
 */
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'

const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统'
const CLIENT = join(SRC, 'plugin', 'client.js')
const TESTS = join(SRC, 'tests')
const DRIVER = join(TESTS, 'cdp_drive_20261024.mjs')
const VERIFY_JS = join(TESTS, 'cdp_verify_open_fix.js')

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (extra ? '　' + extra : '')) }
}

const src = readFileSync(CLIENT, 'utf8')

console.log('· A 源码静态核对')
// ① 打开逻辑收成一处
ok('① 有统一的打开函数 openSessionByTarget', /function openSessionByTarget\s*\(/.test(src) || /const openSessionByTarget\s*=/.test(src))
// ⚠️️ 2026-10-26 14:1x 改判据（boss报「点『看这次』打不开会话」查出来的假绿）：
//   原来这条只查源码里有没有 `sessions.refresh` 这个字样 ——
//   但 DSH 的 SessionManager 上**根本没有 refresh()**（它属于另一个类 SessionEventStream），
//   拉清单的真方法是 **refreshList()**。
//   ⇒ 外面套着 `typeof === 'function'` 守卫，方法不存在就**静默跳过**，
//     「打开前先刷清单」这个修复**从 10-24 起从来没执行过一次**，而这条自测**一直绿**。
//   ⇒ 判据必须钉**真存在的方法名**，并且**不许只靠 refresh() 过关**。
ok('①之二 打开前刷的是**真存在**的清单方法 refreshList（不是不存在的 refresh）',
  /sessions\.refreshList/.test(src) && /typeof sessions\.refreshList === 'function'/.test(src))
// ⚠️⚠️ 2026-10-26 15:1x 加（这一条才是三轮误判的真正底）：
//   客户端上下文是**按需注入**的代理 —— 没在 inject 里声明的服务，ctx.get 拿不到。
//   10-24 那段「先刷清单」的代码，因为插件**没注入 sessions**，从写下起一次都没跑过；
//   10-26 只改了方法名没改注入 ⇒ 改完照样打不开。诊断实测：ctx 键只有 fiber。
ok('①之一 插件**声明注入了 sessions**（否则刷清单那段永远拿不到服务＝死代码）',
  /inject:\s*\[[^\]]*'sessions'[^\]]*\]/.test(src))
ok('①之二b 刷完**回读确认这条进清单了**（getListSnapshot），没进来就再刷一次',
  // 2026-10-26 14:5x 跟着代码重构更新：回读结果先存 r，r===false 才补刷一次
  /getListSnapshot/.test(src) && /inList\(\)/.test(src) && /if \(r === false\)/.test(src))
ok('①之二d 失败时把**自报诊断**打进红字（刷了什么方法/几次/清单条数/在不在）',
  /diag\.fn/.test(src) && /diag\.pulls/.test(src) && /diag\.listSize/.test(src) && /diag\.inList/.test(src)
  && /【诊断】/.test(src))
// ⚠️ 2026-10-26 15:0x 加两条（boss报「红字一闪就消失，我拿不到诊断」）：
//   ① 诊断必须**落盘**（不能只靠boss的眼睛当传感器）
//   ② 红字不许被自己那次刷新冲掉（原来 setErr(err) → setTick → effect 无条件 setErr(null)）
ok('①之二f 诊断**落盘**（POST /open-diag），不依赖boss看得见红字',
  /open-diag/.test(src) && /fetch\(API \+ '\/open-diag'/.test(src))
ok('①之二g 失败后那次刷新**不清红字**（errStickyRef 立标记，effect 认标记再决定清不清）',
  /errStickyRef/.test(src) && /if \(errStickyRef\.current\) errStickyRef\.current = false/.test(src))
ok('①之二e 红字里**不再出现「Ctrl+F5」**（boss用桌面客户端，没有刷新页面这一说）',
  !/Ctrl\+F5/.test(src))
ok('①之二c 刷新超时放宽到 4 秒（refreshList 要等一次远端 list 往返）',
  /setTimeout\(r,\s*4000\)/.test(src))
ok('①之三 投影刷新**不挡打开**（限时 1.2 秒，Promise.race）',
  /Promise\.race\(\[/.test(src) && /setTimeout\(r,\s*1200\)/.test(src))
ok('①之四 打开后**显式**把主面板切回会话（layout.selectPanel(null)）',
  /ctx\.layout\.selectPanel\(null\)/.test(src))
ok('①之五 打开后**回读**面板状态，没切过去就如实报',
  /ctx\.layout\.panelInfo/.test(src) && /getSnapshot\(\)/.test(src) && /主界面没切过去/.test(src))
// ⚠️ 2026-10-26 14:5x 改判据（boss报「我这个是客户端，刷新不了」）：
//   原来这条要求源码里**必须有 Ctrl+F5** —— 那是把**网页版**的办法当成交付标准，
//   从 10-24 起一直在给桌面客户端用户错误指引；而且它跟新加的 ①之二e
//   （不许出现 Ctrl+F5）**直接冲突**，等于两条判据互相打脸。
//   ⇒ 改成钉「unknown session 时给出**客户端能做的动作** + 自报诊断」。
ok('①之六 unknown session 给出客户端可执行的动作（停用再启用插件）+ 自报诊断',
  /unknown session/i.test(src) && /停用再启用/.test(src) && /【诊断】/.test(src))

// ② 三处调用都走统一函数（不许再各自直接调 ws.openSession）
const directCalls = (src.match(/ws\.openSession\(/g) || []).length
ok('② 只有统一函数里直接调 ws.openSession（别处不许再调）', directCalls === 1, '实际 ' + directCalls + ' 处')
const helperCalls = (src.match(/openSessionByTarget\(/g) || []).length
ok('②之二 三处入口都调了统一函数（历史/还原/任务详情/关联会话）', helperCalls >= 4, '实际 ' + helperCalls + ' 处')

// ③ 归档判断用行数据，不再只查 7 天
ok('③ 历史页打开函数接收 archived 参数', /const openSessionById = async \(sid, archived\)/.test(src))
ok('③之二 按钮把 s.archived 传进去（不再只看 7 天流水）',
  src.includes('openSessionById(s.sessionId, s.archived)'))
ok('③之三 不再有「open-history?days=7」硬编码的归档查询',
  !src.includes("'/own-history?days=7'"))

// ④ 客户端版本号（用来识别「页面是旧的」）
ok('④ 有界面版本号 CLIENT_VERSION', /const CLIENT_VERSION = '/.test(src))
ok('④之二 版本号显示在面板上', src.includes("'界面 ' + CLIENT_VERSION"))

// ⑤ 打开面板时刷一次会话清单（减少清单变旧的机会）
// ⚠️ 2026-10-26 14:1x：判据从 `s.refresh()` 改成 `pull.call(s)` + refreshList ——
//   原来那处调的方法在 SessionManager 上不存在（同 ①之二 的假绿），已修。
ok('⑤ 面板挂载时刷的是真存在的清单方法（refreshList，不是不存在的 refresh）',
  /ctxRef\.sessions \|\|/.test(src) && /typeof s\?\.refreshList === 'function'/.test(src) && /pull\.call\(s\)/.test(src))

// ⑥ 别的入口不许再把错吞掉
ok('⑥ 任务详情的「看这次」失败会提示', /setMsg\(\{ kind: 'bad', text: r\.error \|\| '打不开这个会话' \}\)/.test(src))

console.log('')
if (process.argv.includes('--browser')) {
  console.log('· B 浏览器实测（CDP 驱动本机 Chrome，真点 3 条「再看看」）')
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_open_test_'))
  const stepsFile = join(dir, 'steps.json')
  writeFileSync(stepsFile, JSON.stringify([
    { do: 'mintAuth', authority: '127.0.0.1:45123' },
    { do: 'nav', url: 'http://127.0.0.1:45123/', wait: 10000 },
    { do: 'evalFile', label: 'verify', file: VERIFY_JS.replace(/\\/g, '/') },
  ]), 'utf8')
  const r = spawnSync(process.execPath, [DRIVER, stepsFile], { encoding: 'utf8', timeout: 240000 })
  let parsed = null
  try { parsed = JSON.parse(r.stdout) } catch { /* 下面报出来 */ }
  const v = parsed && parsed.results && parsed.results.find((x) => x.step === 'evalFile')
  const data = v && v.value
  if (!data) {
    fail++
    console.log('  ❌ 浏览器实测跑不起来：' + String((r && r.stderr) || '').slice(0, 300))
  } else {
    ok('B① 页面上能看到新版本号（不是旧脚本）', data.verShown === true)
    ok('B② 历史完成页有可点的「再看看」', data.rows > 0, 'rows=' + data.rows)
    const clicks = data.clicks || []
    ok('B③ 每一条点了都切到会话窗口（不再点了没反应）',
      clicks.length > 0 && clicks.every((c) => c.switched === true),
      JSON.stringify(clicks))
    ok('B④ 点完没有「打不开」的报错', clicks.every((c) => !c.err), JSON.stringify(clicks.map((c) => c.err)))
    ok('B⑤ 打开够快（每条 < 5 秒）', clicks.every((c) => c.ms < 5000),
      JSON.stringify(clicks.map((c) => c.ms)))
  }
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
