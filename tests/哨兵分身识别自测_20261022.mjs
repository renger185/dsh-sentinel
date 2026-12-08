/**
 * 哨兵 · 「分身识别」自测（2026-10-22 23:55）
 *
 * boss 2026-10-22 23:50 定的：
 *   现行脚本页要标出「哪些行是哨兵任务在 Windows 侧留下的分身」，
 *   并且分身行**不挂假关联会话**。
 *
 * 【判据必须是「跑的是同一个脚本」，不是「名字像」】
 *   真实数据里有两个反例：
 *     · 哨兵「夜间做梦·记忆沉淀」 ↔ Windows「GBrain 夜间做梦记忆沉淀」
 *       —— 名字不完全一样，但跑同一个脚本 ⇒ 真是分身。
 *     · 哨兵「哨兵系统·每日巡检」 ↔ Windows「哨兵系统·自动备份」
 *       —— 名字都带「哨兵系统·」，但跑两个不同脚本 ⇒ 不是分身。
 *   按名字判会把后者也当分身（假阳性）。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵分身识别自测_20261022.mjs"
 */
import { readFileSync } from 'node:fs'

const TASKS = '<WORKSPACE_ROOT>/管理/哨兵系统/哨兵任务.json'

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (extra ? '　' + extra : '')) }
}

// ── 从 plugin/index.js 里把 detectTwin 的实现抠出来跑（测真代码，不是复制一份）──
const idx = readFileSync('<WORKSPACE_ROOT>/管理/哨兵系统/plugin/index.js', 'utf8')
// ⚠️ 2026-10-23 20:10：签名从 `detectTwin(row)` 改成 `detectTwin(row, opts)`
//   （加 onlyEnabled：已停用的哨兵任务不算分身）⇒ 这里要跟着改，否则抠不到代码。
const start = idx.indexOf('function detectTwin(row')
if (start < 0) {
  console.log('❌ 插件里找不到 detectTwin —— 这次改动没生效？')
  process.exit(1)
}
const end = idx.indexOf('\n  /** 列出可编辑的任务', start)
const body = idx.slice(start, end)
const readOwnTasks = () => {
  const d = JSON.parse(readFileSync(TASKS, 'utf8'))
  return d.items || []
}
// ⚠️ 2026-10-22 23:59 踩过的坑：
//   ① `new Function('row', 'readOwnTasks', body + 'return detectTwin(row)')`
//      这种写法**参数位置错了**（row 被当成了 readOwnTasks），
//      而且 body 里的 `detectTwin(row)` 拿不到 row ⇒ 永远返回「不是分身」。
//      → 正确写法：函数体自己 return 整个函数，再在外面包一层调用。
//   ② body 里用了 `readFileSync`（插件是从 node:fs import 进来的），
//      在 `new Function` 里**不可见** ⇒ 抛错被 catch 吞掉 ⇒ 静默返回「不是分身」。
//      → 必须把 readFileSync 也注入进去。
const _factory = new Function('readOwnTasks', 'readFileSync',
  body + '\nreturn detectTwin')
const detectTwin = _factory(readOwnTasks, readFileSync)

// ── 真实 Windows 任务清单（现场读系统）──
// ⚠️ 用「独立 .ps1 文件 + 输出文件」：
//    PowerShell 的命令直接塞进 JS 字符串里，反斜杠和引号会被转义搞坏
//    （实测踩过：JSON 解析报 "Unexpected end of JSON input"）。
//    写成 .ps1 再跑，输出落到文件里读，**零转义问题**。
import { execFileSync } from 'node:child_process'
import { writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const tmpJson = join(tmpdir(), 'dsh-sentinel-win-tasks-' + Date.now() + '.json')
const tmpPs = join(tmpdir(), 'dsh-sentinel-win-tasks-' + Date.now() + '.ps1')
const ps1 = [
  '$out = @()',
  "Get-ScheduledTask | Where-Object { $_.TaskPath -eq '\\' } | ForEach-Object {",
  "  $a = ($_.Actions | ForEach-Object { $_.Execute + ' ' + $_.Arguments }) -join ' '",
  '  $out += [pscustomobject]@{ id=$_.TaskName; cmd=$a; enabled=$_.Settings.Enabled }',
  '}',
  '$out | ConvertTo-Json -Compress | Out-File -LiteralPath "' + tmpJson.replace(/"/g, '`"') + '" -Encoding utf8',
].join("\r\n")
writeFileSync(tmpPs, ps1, 'utf8')
execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmpPs],
  { encoding: 'utf8', maxBuffer: 8 << 20, timeout: 60000 })
let winRows = JSON.parse(readFileSync(tmpJson, 'utf8').replace(/^\uFEFF/, '').trim())
try { rmSync(tmpJson, { force: true }) } catch { /* 临时文件删不掉也无所谓 */ }
try { rmSync(tmpPs, { force: true }) } catch { /* 同上 */ }
if (!Array.isArray(winRows)) winRows = [winRows]

console.log('=== 哨兵 · 分身识别自测 ===')
console.log('哨兵任务 ' + readOwnTasks().length + ' 条 ／ Windows 根目录任务 ' + winRows.length + ' 条')
console.log('')

// ① 逐条跑 detectTwin，看认出了哪些分身
const twins = []
for (const w of winRows) {
  const t = detectTwin(w)
  if (t.isTwin) twins.push({ win: w.id, ...t })
}
console.log('· 认出的分身：')
for (const t of twins) {
  console.log('   ' + t.win + '  ← 哨兵任务「' + t.twinOf + '」（' + t.twinAt + '）哨兵侧' + (t.twinEnabled ? '启用' : '停用'))
}
console.log('')

ok('至少认出 7 条分身（实测 7 条同名 + 1 条近名 = 8 条）', twins.length >= 7, '实际 ' + twins.length)
ok('「夜间·知识库增量同步」被认成分身',
  twins.some((t) => t.win === '夜间·知识库增量同步' && t.twinOf === '夜间·知识库增量同步'))
ok('「GBrain 六检体检」被认成分身',
  twins.some((t) => t.win === 'GBrain 六检体检' && t.twinOf === 'GBrain 九检体检'))
ok('「GBrain 夜间做梦记忆沉淀」（近名）被认成分身',
  twins.some((t) => t.win === 'GBrain 夜间做梦记忆沉淀' && t.twinOf === '夜间做梦·记忆沉淀'))
ok('「哨兵系统·自动备份」**不是**分身（跟「哨兵系统·每日巡检」名字像但脚本不同）',
  !twins.some((t) => t.win === '哨兵系统·自动备份'))
ok('真脚本「DshPhoneProxy」不是分身',
  !twins.some((t) => t.win === 'DshPhoneProxy'))
ok('真脚本「渠道限流记账」不是分身',
  !twins.some((t) => t.win === '渠道限流记账'))

// ② 底线：分身必须**都已停用**（两边都启用 = 真隐患，要报出来）
const bothOn = twins.filter((t) => {
  const w = winRows.find((x) => x.id === t.win)
  return t.twinEnabled && w && w.enabled === true
})
ok('没有「两边都启用」的分身（真隐患已清）', bothOn.length === 0,
  bothOn.map((t) => t.win).join(', '))

// ③ 底线：每条分身都能说出主人是谁
ok('每条分身都认得出主人（twinOf 非空）',
  twins.every((t) => t.twinOf && t.twinOf.length > 0))

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
