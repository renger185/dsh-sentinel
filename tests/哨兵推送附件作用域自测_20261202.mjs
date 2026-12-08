/**
 * 哨兵系统 · 推送附件作用域自测（2026-12-02 建）
 *
 * ## 为什么要有这条（真实事故，不是设想）
 * 2026-12-02 查实：`pushTaskRunResult` 里的产出文件清单 `filePaths`
 * **声明在 `if (pushDetail) { try { … } }` 块里面**（块级 const），
 * 而下面 `pushOne` 传参 `files: filePaths` 在块**外面**引用它。
 * 块级 const 出了块就没了 ⇒ **每次推送必抛 ReferenceError**
 * ⇒ 被最外层 catch 吞掉 ⇒ 统一回「推送准备失败：filePaths is not defined」
 * ⇒ **一条推送都发不出去**，而且不写推送台账（看起来像"没推"）。
 *
 * 后果对症boss 2026-12-02 报的：「选择的是推送摘要跟 MD 文档，但目前有的没有推送」。
 *
 * ## 为什么用「静态结构断言」而不是跑真的推送
 * 跑真推送要发企微 → 会打扰boss（而且不能拿生产群做测试）。
 * 这条错的本质是**作用域**，静态就能钉死：
 *   ① `const filePaths` 必须出现在 `if (pushDetail)` **之前**；
 *   ② 它的缩进必须跟 `let detailText` 同级（= 函数体，不是块内）；
 *   ③ 所有 `filePaths` 的引用点都必须在它之后。
 *
 * 跑法：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵推送附件作用域自测_20261202.mjs"
 * 退出码 0 = 全过；1 = 有失败（说明有人又把声明挪回块里了）
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// ⚠️ 支持用环境变量指定被测文件（**变异验证用**：
//   拿改坏之前的备份跑一遍，必须**报红**——证明这条自测不是橡皮图章）
const INDEX = process.env.SENTINEL_INDEX
  ? String(process.env.SENTINEL_INDEX)
  : join('<WORKSPACE_ROOT>\\管理\\哨兵系统\\plugin', 'index.js')
const src = readFileSync(INDEX, 'utf8')
const lines = src.split(/\r?\n/)

let pass = 0
let fail = 0
function ok(name, cond, detail) {
  if (cond) { pass += 1; console.log('  ✅ ' + name) }
  else { fail += 1; console.log('  ❌ ' + name + (detail ? '　' + detail : '')) }
}

const startIdx = lines.findIndex((l) => l.includes('function pushTaskRunResult('))
ok('找得到 pushTaskRunResult', startIdx >= 0, '搜不到说明函数改名了，这条自测要跟着改')

// 找函数体里几个关键行号（只在函数体范围内找）
const bodyEnd = lines.findIndex((l, i) => i > startIdx && l.includes('哨兵任务（会话型）里有没有失败的'))
const body = lines.slice(startIdx, bodyEnd > startIdx ? bodyEnd : lines.length)

// ⚠️ 只认**代码行**：注释里也会写 `if (pushDetail)` / `files: filePaths`（说明文字），
//   不过滤掉的话断言会去匹配注释 ⇒ 假红（自测第一次跑就撞上了，见下）。
const isCode = (l) => {
  const s = String(l || '').trim()
  return s && !s.startsWith('//') && !s.startsWith('*') && !s.startsWith('/*')
}
const codeBody = body.map((l, i) => ({ l, i })).filter((x) => isCode(x.l))

const declIdx = codeBody.find((x) => /const\s+filePaths\b/.test(x.l))?.i ?? -1
const ifPushDetailIdx = codeBody.find((x) => /if\s*\(\s*pushDetail\s*\)/.test(x.l))?.i ?? -1
const refIdx = codeBody.find((x) => /files:\s*filePaths\b/.test(x.l))?.i ?? -1

ok('声明存在（const filePaths）', declIdx >= 0)
ok('声明在 `if (pushDetail)` **之前**（否则又变成块级作用域）',
  declIdx >= 0 && ifPushDetailIdx >= 0 && declIdx < ifPushDetailIdx,
  'decl=' + declIdx + ' if=' + ifPushDetailIdx)
ok('传参处 files: filePaths 在声明之后', declIdx >= 0 && refIdx >= 0 && refIdx > declIdx)

// 缩进比对：必须跟 let detailText 同级（= 函数体）
const indentOf = (l) => (l.match(/^\s*/) || [''])[0].length
const detailLine = body.find((l) => /let\s+detailText\b/.test(l))
if (declIdx >= 0 && detailLine) {
  const a = indentOf(body[declIdx])
  const b = indentOf(detailLine)
  ok('缩进跟 let detailText 同级（= 函数体，不是块内）', a === b, 'filePaths 缩进=' + a + '，detailText 缩进=' + b)
}

// 不该再有第二份声明（两份会互相遮蔽，看起来很对、实际用的是里面那份）
const declCount = codeBody.filter((x) => /(const|let|var)\s+filePaths\b/.test(x.l)).length
ok('整个函数里只有一处声明', declCount === 1, '实际 ' + declCount + ' 处')

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
