/**
 * 哨兵 · 「已停用的哨兵任务不算分身」自测（2026-10-23 20:05）
 *
 * boss 2026-10-23 19:44 问：
 *   「这些不是脚本，是定时任务？定时任务怎么会跑到脚本里面去？这不就是 bug 吗」
 * ⇒ 查下来发现这一页显示的是对的（8 条全是真脚本），
 *   但**判据有一处矛盾**：
 *   「跑的是哨兵任务用过的同一个脚本」⇒ 被当成分身拿掉。
 *   ⇒ 而那条哨兵任务**早就停用了** ⇒ **一条常驻项目的活被误杀**。
 *
 * 【真凶】
 *   `TouzhenOptionsDataDaily_Backup`（Windows 侧，启用中）
 *     跑 `研究看板\workbench\update_options.bat` = **期权监控项目自己的活**（刷新期权数据）
 *   哨兵侧「期权数据日更」跑**同一个脚本**，但那条**2026-10-22 已被boss拍板停用**
 *   ⇒ 原来只要「文件名撞上」就算分身 ⇒ 误杀。
 *
 * 【修法】
 *   `detectTwin(row, { onlyEnabled: true })` —— **只认启用中的**哨兵任务。
 *   ⚠️ 双跑闸门在 Python 那边（独立实现）**不受影响**，停用的哨兵任务仍会被双跑检查算进去。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵已停用任务不算分身自测_20261023.mjs"
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统'
const PLUGIN = join(SRC, 'plugin', 'index.js')

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  [PASS] ' + name) }
  else { fail++; console.log('  [FAIL] ' + name + (extra ? '　' + extra : '')) }
}

console.log('=== 哨兵 · 「已停用的哨兵任务不算分身」自测 ===')
console.log('')

// ── 从插件源码里抠出 detectTwin 的**真代码**（测真实现，不是复制一份）──
const idx = readFileSync(PLUGIN, 'utf8')
const s = idx.indexOf('function detectTwin(row, opts)')
if (s < 0) { console.log('  [FAIL] 找不到 detectTwin'); process.exit(1) }
const e = idx.indexOf('\n  }', idx.indexOf('if (hit) {', s)) + 4
const body = idx.slice(s, e)

// ── 造两种哨兵任务清单 ──
const SCRIPT = '<WORKSPACE_ROOT>\\研究\\核心资产\\研究看板\\workbench\\update_options.bat'
const ownEnabled = [
  { id: 'EnabledTwin', enabled: true, at: '15:40', prompt: 'x\n```\n' + SCRIPT + '\n```\n' },
]
const ownStopped = [
  { id: 'StoppedTwin', enabled: false, at: '15:40', prompt: 'x\n```\n' + SCRIPT + '\n```\n' },
]
const ownBoth = ownEnabled.concat(ownStopped)

// 模拟 Windows 侧那条：启用中，跑同一个脚本
const winRow = {
  id: 'TouzhenOptionsDataDaily_Backup',
  cmd: '<WORKSPACE_ROOT>\\研究\\核心资产\\研究看板\\workbench\\update_options.bat',
  workdir: '<WORKSPACE_ROOT>\\研究\\核心资产\\期权监控',
}

function makeDetect(ownList) {
  const readOwnTasks = () => ownList
  const factory = new Function('readOwnTasks', 'readFileSync',
    body + '\nreturn detectTwin')
  return factory(readOwnTasks, readFileSync)
}

const detectA = makeDetect(ownEnabled)   // 清单里只有启用中的
const detectB = makeDetect(ownStopped)   // 清单里只有已停用的
const detectC = makeDetect(ownBoth)      // 两种都有

// ① 已停用的哨兵任务 ⇒ **不算分身**（新口径）
const rStopped = detectB(winRow, { onlyEnabled: true })
ok('① 只有已停用的哨兵任务时 ⇒ 不算分身（**这就是修的那条**）',
  rStopped.isTwin === false,
  'isTwin=' + rStopped.isTwin + ' twinOf=' + rStopped.twinOf)

const rStoppedOld = detectB(winRow)
ok('① 老口径（不带 onlyEnabled）仍然算分身（双跑检查那边要的就是这个）',
  rStoppedOld.isTwin === true,
  'isTwin=' + rStoppedOld.isTwin)

// ② 启用中的哨兵任务 ⇒ 仍然算分身（真分身不能放过）
const rEnabled = detectA(winRow, { onlyEnabled: true })
ok('② 只有启用中的哨兵任务时 ⇒ 算分身（真分身照旧拿掉）',
  rEnabled.isTwin === true && rEnabled.twinOf === 'EnabledTwin',
  JSON.stringify(rEnabled))

// ③ 两种都有时 ⇒ 只认启用中的那条
const rBoth = detectC(winRow, { onlyEnabled: true })
ok('③ 两种都有时 ⇒ 认启用中的那条当分身',
  rBoth.isTwin === true && rBoth.twinOf === 'EnabledTwin',
  JSON.stringify(rBoth))

// ④ **老口径不受影响**（双跑闸门、列表标记都靠它）
const rBothOld = detectC(winRow)
ok('④ 老口径不受影响（双跑检查那边照旧）', rBothOld.isTwin === true)

// ⑤ 完全无关的脚本 ⇒ 不是分身
const other = detectC({ id: 'X', cmd: '<PY_INSTALL>\\python.exe "<WORKSPACE_ROOT>\\研究\\其他\\abc.py"' }, { onlyEnabled: true })
ok('⑤ 跑的是别的脚本 ⇒ 不是分身', other.isTwin === false)

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
