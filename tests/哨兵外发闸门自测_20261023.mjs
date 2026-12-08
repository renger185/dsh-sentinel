/**
 * 哨兵系统 · 「本地文件离开本地」闸门自测（2026-10-23）
 *
 * boss 10-23 定：
 *   「本地文件离开本地上传，全都要经本人确认才行，并且上传公开平台有些文件要走脱敏审核。
 *     全部都要经本人确认才能执行」
 *
 * 规矩本体：管理\memory\执行规则表.md 域 G（G1/G2/G4）
 * 落地方式：哨兵派发自动任务时，把这条硬约束追加到**每条**任务提示词后面
 *           （ownTaskGuardrails()，与已有的「返回码 1 不是故障」「不许改规矩文件」并列）
 *
 * ⚠️ **为什么必须自测（不验证＝白加）**：
 *   往提示词里加一段文字，看起来很简单，但**可能加在了没用到的分支**、
 *   或者**字符串拼错**、或者**根本没进最终提示词** —— 那样闸门就是假绿。
 *   本自测**从生产源码里把真函数抠出来跑**（不复制一份），验的是真代码。
 *
 * 【本自测验什么】
 *   ① ownTaskGuardrails() 真代码能被抠出来并调用（结构没变）
 *   ② 追加的硬约束里**含「本地文件不许离开本地」这一条**
 *   ③ 含「先停下来报我／拿到确认才许执行」
 *   ④ 含「公开平台要跑脱敏审核」＋ 技能路径
 *   ⑤ 提到「排期授权的自动推送不重复问」（避免半夜被无谓打断）
 *   ⑥ **原有的三条硬约束没被改坏**（返回码 1 不等于故障／不许改规矩文件／别跑计划外的活）
 *   ⑦ 追加内容是**拼在任务提示词后面**（不覆盖boss写的正文）
 *
 * ⚠️ 不碰生产数据：纯读源码 + 抠函数跑。
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵外发闸门自测_20261023.mjs"
 * 退出码 0 = 全过
 */
import { readFileSync } from 'node:fs'

const PLUGIN = '<WORKSPACE_ROOT>/管理/哨兵系统/plugin/index.js'

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (extra ? '　' + extra : '')) }
}

console.log('=== 哨兵 · 「本地文件离开本地」闸门自测 ===')
console.log('')

const src = readFileSync(PLUGIN, 'utf8')

// ── ① 从生产源码里把真函数抠出来（不复制一份）──
const m = src.match(/function ownTaskGuardrails\s*\(\s*t\s*\)\s*\{/)
ok('① 生产源码里找得到 ownTaskGuardrails()', !!m)

if (!m) {
  console.log('')
  console.log(`结果：${pass}/${pass + fail} 通过，❌ 结构变了，测试要跟着改`)
  process.exit(1)
}

// 从函数起点截取到「对应的大括号闭合」——用括号计数，不靠猜行数
function extractFn(text, startIdx) {
  const open = text.indexOf('{', startIdx)
  let depth = 0
  for (let i = open; i < text.length; i++) {
    const c = text[i]
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return text.slice(startIdx, i + 1)
    }
  }
  return null
}

const fnText = extractFn(src, m.index)
ok('① 能把函数体完整抠出来', !!fnText && fnText.length > 100,
  fnText ? `长度 ${fnText.length}` : '截取失败')

if (!fnText) {
  console.log('')
  console.log(`结果：${pass}/${pass + fail} 通过，❌ 截取失败`)
  process.exit(1)
}

// 真跑一遍（把抠出来的真代码 eval 成真函数）
let guard = null
try {
  const factory = new Function('t', fnText + '\nreturn ownTaskGuardrails(t)')
  guard = factory({ title: '测试任务' })
  ok('① 真代码能被调用并返回字符串', typeof guard === 'string' && guard.length > 0)
} catch (e) {
  ok('① 真代码能被调用并返回字符串', false, String(e).slice(0, 120))
}

if (typeof guard !== 'string') {
  console.log('')
  console.log(`结果：${pass}/${pass + fail} 通过，❌ 取不到硬约束内容`)
  process.exit(1)
}

// ── ② 含「本地文件不许离开本地」这条 ──
ok('② 含「本地文件不许离开本地」', guard.includes('本地文件不许离开本地'))

// ── ③ 含「先报我／拿到确认才许执行」 ──
ok('③ 含「拿到我确认才许执行」', guard.includes('拿到我确认才许执行'))
ok('③ 含「不许自己判断」', guard.includes('不许自己判断'))

// ── ④ 含公开平台的脱敏审核要求 ＋ 技能路径 ──
ok('④ 含「公开平台」', guard.includes('公开平台'))
ok('④ 含「脱敏审核」', guard.includes('脱敏审核'))
ok('④ 含 publish-sanitization-audit 技能路径',
  guard.includes('publish-sanitization-audit'))

// ── ⑤ 含「排期授权的自动推送不重复问」 ──
ok('⑤ 含「排期授权」', guard.includes('排期授权'))
ok('⑤ 含「不重复问」', guard.includes('不重复问'))

// ── ⑥ 原有的三条硬约束没被改坏 ──
ok('⑥ 原①还在：返回码 1 不是故障', guard.includes('返回码 1'))
ok('⑥ 原①还在：不是故障', guard.includes('不是故障'))
ok('⑥ 原②还在：不许改规矩文件', guard.includes('不许改这些文件'))
ok('⑥ 原②还在：AGENTS.md 路径', guard.includes('AGENTS.md'))
ok('⑥ 原③还在：别跑计划外的活', guard.includes('别跑计划外的活'))

// ── ⑦ 追加内容是拼在提示词后面（不覆盖boss写的正文）──
ok('⑦ 派发处是 prompt + ownTaskGuardrails(t)（追加不是覆盖）',
  /prompt\s*\+\s*ownTaskGuardrails\s*\(\s*t\s*\)/.test(src))

console.log('')
if (fail === 0) {
  console.log(`结果：${pass}/${pass + fail} 通过`)
  console.log('✅ 闸门真在派发提示词里生效（用例⑦验的是真拼接点）。')
  process.exit(0)
}
console.log(`结果：${pass}/${pass + fail} 通过，❌ ${fail} 条失败`)
process.exit(1)
