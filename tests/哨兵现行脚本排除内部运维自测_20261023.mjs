/**
 * 哨兵 · 「现行脚本页排除内部组件自己的运维活」自测（2026-10-23 17:20）
 *
 * boss 2026-10-23 17:15 截图圈了 `DSH·凭据体检` 和 `GBrain 向量库每日正规备份`，
 * 问：「脚本里面为什么还是会有任务混进来？」
 *
 * 【判据】
 *   这一页只放**常驻项目**的活（boss 11:15/11:38 口径）。
 *   「内部组件自己的运维活」（DSH 凭据体检、gbrain 组件备份）**不是常驻项目的活** ⇒ 拿掉。
 *
 * 【⭐ 关键边界：不能误伤「耗时」那两条】
 *   `耗时快照自动抢救` / `耗时预测回填与校准` 工作目录也是 `<WORKSPACE_ROOT>\管理`，
 *   跑的管理 scripts —— 但**boss 11:38 亲口确认它们算常驻项目、要留着**。
 *   ⇒ 判据必须**精确到脚本文件名**，不能按目录一刀切。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵现行脚本排除内部运维自测_20261023.mjs"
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

// ── 从插件源码里抠出真代码来跑（测真代码，不是复制一份）──
const idx = readFileSync(PLUGIN, 'utf8')

function cut(startMarker, endMarker) {
  const s = idx.indexOf(startMarker)
  if (s < 0) throw new Error('找不到: ' + startMarker)
  const e = idx.indexOf(endMarker, s)
  if (e < 0) throw new Error('找不到结束: ' + endMarker)
  return idx.slice(s, e + endMarker.length)
}

// 抠 INTERNAL_OPS_SCRIPTS + isInternalOpsScript
const s1 = idx.indexOf('const INTERNAL_OPS_SCRIPTS')
const e1 = idx.indexOf('\n  }', idx.indexOf('function isInternalOpsScript')) + 4
const code = idx.slice(s1, e1)

const readFileSyncShim = (p) => readFileSync(p, 'utf8')
const factory = new Function('readFileSync', code + '\nreturn { INTERNAL_OPS_SCRIPTS, isInternalOpsScript }')
const { INTERNAL_OPS_SCRIPTS, isInternalOpsScript } = factory(readFileSyncShim)

console.log('=== 哨兵 · 「现行脚本页排除内部组件运维活」自测 ===')
console.log('内部运维脚本名单: ' + INTERNAL_OPS_SCRIPTS.size + ' 条')
console.log('')

// ── ① boss圈的那两条要判成「内部运维」──
const cases = [
  {
    name: 'DSH·凭据体检',
    row: { cmd: 'C:\\Windows\\System32\\cmd.exe /c ""<WORKSPACE_ROOT>\\管理\\scripts\\dsh_cookie_guard_20261022.cmd""' },
    want: true,
  },
  {
    name: 'GBrain 向量库每日正规备份',
    row: { cmd: 'C:\\Windows\\System32\\cmd.exe /c "<WORKSPACE_ROOT>\\管理\\gbrain-rag\\gbrain_backup_runner.bat"' },
    want: true,
  },
  // ── ② boss 11:38 确认要留的两条，不能误伤 ──
  {
    name: '耗时快照自动抢救（boss确认是常驻项目）',
    row: { cmd: 'C:\\Windows\\System32\\cmd.exe /c "<PYTHON_EXE> <WORKSPACE_ROOT>\\管理\\scripts\\preserve_timing_dataset.py"' },
    want: false,
  },
  {
    name: '耗时预测回填与校准（boss确认是常驻项目）',
    row: { cmd: 'C:\\Windows\\System32\\cmd.exe /c "<PYTHON_EXE> <WORKSPACE_ROOT>\\管理\\scripts\\timing_feedback_cycle.py --quiet"' },
    want: false,
  },
  // ── ③ 其他常驻项目，一条都不能误伤 ──
  { name: '期权监控', row: { cmd: '<WORKSPACE_ROOT>\\研究\\核心资产\\期权监控\\monitor\\dist\\OptMonitor.exe' }, want: false },
  { name: '手机远程', row: { cmd: '<NODE_EXE> "<WORKSPACE_ROOT>\\管理\\手机远程插件-dsh-phone-remote\\plugin\\index.js"' }, want: false },
  { name: '研究看板工作台', row: { cmd: '<PY_INSTALL>\\pythonw.exe wb_service.py run' }, want: false },
  { name: '期权监控护栏', row: { cmd: '<PY_INSTALL>\\python.exe "<WORKSPACE_ROOT>\\研究\\核心资产\\研究数据库\\scripts\\optmonitor_guard.py"' }, want: false },
]

for (const c of cases) {
  const got = isInternalOpsScript(c.row)
  ok(`${c.name} → ${c.want ? '判成内部运维（拿掉）' : '不是内部运维（留着）'}`,
    got === c.want, `实际 ${got}`)
}

// ── ④ 名单本身：不该把常驻项目的脚本写进去 ──
ok('名单里没有耗时那两条的脚本',
  !INTERNAL_OPS_SCRIPTS.has('preserve_timing_dataset.py')
  && !INTERNAL_OPS_SCRIPTS.has('timing_feedback_cycle.py'))
ok('名单里没有期权/看板/手机远程的脚本',
  !INTERNAL_OPS_SCRIPTS.has('optmonitor_guard.py')
  && !INTERNAL_OPS_SCRIPTS.has('wb_service.py'))
ok('名单条目都是小写文件名（比对用）',
  Array.from(INTERNAL_OPS_SCRIPTS).every((s) => s === s.toLowerCase() && /\.(bat|cmd|py|ps1)$/.test(s)))

// ── ⑤ 套娃：.bat 里再套 .py 也要认出来 ──
//   gbrain_backup_runner.bat 内部调用 gbrain_backup_daily.py（已在名单里）
const batPath = '<WORKSPACE_ROOT>/管理/gbrain-rag/gbrain_backup_runner.bat'
try {
  const got = isInternalOpsScript({ cmd: 'cmd.exe /c "<WORKSPACE_ROOT>\\管理\\gbrain-rag\\gbrain_backup_runner.bat"' })
  ok('套娃 .bat 能被认出来（真文件读到了 .bat 内容）', got === true, `实际 ${got}`)
} catch (e) {
  ok('套娃 .bat 能被认出来', false, String(e))
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
