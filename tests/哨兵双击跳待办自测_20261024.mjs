/**
 * 哨兵 · 「侧边栏图标双击/右击 → 跳待办事项」· 自测（2026-10-24）
 *
 * ⛔ boss原话：「左边栏的哨兵图标，鼠标右击双击则快速跳转至待办事项」
 *
 * ── 为什么分「静态核对」和「浏览器实测」两段 ─────────────────────
 *   静态核对：源码里有没有这些行为（快，CI 也能跑）。
 *   浏览器实测：**真点一次**（CDP 驱动真浏览器）⇒ 证明它真能跳，不只是代码里写着。
 *     ⚠️ 这次特别需要实测：**双击会先触发两次单击** ——
 *       若不处理，单击会先跳「哨兵任务」、再跳「待办」，中间闪一下。
 *       这类"时序问题"静态核对**看不出来**，只能真点。
 *
 * 怎么跑：
 *   node "...\哨兵双击跳待办自测_20261024.mjs"            （只跑静态核对）
 *   node "...\哨兵双击跳待办自测_20261024.mjs" --browser  （加真浏览器实测）
 */

import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = join(HERE, '..')
const CLIENT = join(SRC, 'plugin', 'client.js')
const DRIVER = join(HERE, 'cdp_drive_20261024.mjs')
const VERIFY = join(HERE, 'cdp_verify_dblclick_todo.js')

let pass = 0
let fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + name); return true }
  fail++; console.log('  ❌ ' + name + (detail ? '  → ' + detail : ''))
  return false
}

const src = readFileSync(CLIENT, 'utf8')

console.log('· A 源码静态核对')
ok('① 图标按钮挂了 onDoubleClick',
  /onDoubleClick:/.test(src))
ok('② 图标按钮挂了 onContextMenu（右击）',
  /onContextMenu:/.test(src))
ok('③ 右击要屏蔽浏览器自带菜单（preventDefault）',
  /onContextMenu[\s\S]{0,400}?preventDefault/.test(src))
ok('④ 双击/右击都跳「待办事项」（tab: \'todo\'）',
  /jumpToTab\('todo'\)/.test(src))
ok('⑤ 单击有 250 毫秒延迟（防双击把单击带偏）',
  /setTimeout\([\s\S]{0,200}?250/.test(src))
ok('⑥ 单击前会检查「是否已经在等第二下」（双击识别）',
  /clickTimerRef\.current/.test(src))
ok('⑦ 页签切换认得 \'todo\'（不然跳待办会被静默吃掉）',
  /want === 'history' \|\| want === 'own' \|\| want === 'todo'/.test(src))
ok('⑧ 提示文字说明了双击/右击能跳待办',
  /双击或右击/.test(src))

// ── 浏览器实测 ──────────────────────────────────────────────────────
if (process.argv.includes('--browser')) {
  console.log('')
  console.log('· B 浏览器实测（真点一次）')
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_dbl_'))
  const stepsFile = join(dir, 'steps.json')
  const steps = [
    { do: 'mintAuth', authority: '127.0.0.1:45123' },
    { do: 'nav', url: 'http://127.0.0.1:45123/', wait: 10000 },
    { do: 'evalFile', label: 'dbl', file: VERIFY.replace(/\\/g, '/') },
  ]
  writeFileSync(stepsFile, JSON.stringify(steps), 'utf8')
  const r = spawnSync(process.execPath, [DRIVER, stepsFile], { encoding: 'utf8', timeout: 300000 })
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  let parsed = null
  try { parsed = JSON.parse(r.stdout) } catch { /* 下面当失败处理 */ }
  const v = parsed && (parsed.results || []).find((x) => x.step === 'evalFile')
  const val = (v && v.value) || null
  if (!val || !Array.isArray(val.steps)) {
    ok('B① 浏览器实测跑得起来', false, JSON.stringify(val || { stderr: String(r.stderr || '').slice(0, 200) }))
  } else {
    const single = val.steps.find((s) => s.case === 'single-click')
    const dbl = val.steps.find((s) => s.case === 'double-click')
    const ctx = val.steps.find((s) => s.case === 'right-click')
    ok('B① 单击仍是老行为（跳哨兵任务/历史完成，不是待办）',
      single && single.page !== 'todo', JSON.stringify(single))
    ok('B② 双击图标 → 跳到「待办事项」页',
      dbl && dbl.page === 'todo', JSON.stringify(dbl))
    ok('B③ 右击图标 → 跳到「待办事项」页',
      ctx && ctx.page === 'todo', JSON.stringify(ctx))
    ok('B④ 提示文字里写了「双击或右击」',
      String(val.tip || '').includes('双击') || String(val.tip || '').includes('右击'),
      String(val.tip || '').slice(0, 120))
  }
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
