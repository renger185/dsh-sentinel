/**
 * 自测（2026-10-29 下午）：「任务被停/任务没了」的**实时复核**。
 *
 * boss 12:5x：「那么按照你说的这就是 bug，为什么不修复？」——bug 是：
 *   巡检一天一轮，快照之后任务被修回（10-29 实况：10:09 毒霸禁 14 条、
 *   10:15 自愈全修回），但快照停在 09:21 ⇒ 红灯挂着到第二天 09:05，
 *   白天大半天灯跟实际不符。
 *
 * 修法：读快照时对「任务被停/任务没了」实时问系统，已恢复的摘掉、红灯当场消。
 *
 * 测法（按行为判）：从 index.js 抠出 recheckStoppedProblems，
 *   把它依赖的 ps() 换成假函数（不打真 PowerShell），逐种组合跑断言。
 * 跑法：node 哨兵被停实时复核自测_20261029.mjs   （退出码 0 = 全过）
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(here, '..', 'plugin', 'index.js'), 'utf8')

let pass = 0, fail = 0
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name) }
  else { fail++; console.log('  ✗ ' + name + (extra ? '\n      ' + extra : '')) }
}

/** 从源码抠一个 function 声明（配对大括号；跳过注释、字符串、正则字面量） */
function grabFn(name) {
  const at = src.indexOf('function ' + name + '(')
  if (at < 0) return null
  let i = src.indexOf('{', at), depth = 0, inStr = null
  for (let j = i; j < src.length; j++) {
    const c = src[j], prev = src[j - 1]
    if (inStr) { if (c === inStr && prev !== '\\') inStr = null; continue }
    // 注释：// 到行尾 ｜ /* ... */
    if (c === '/' && src[j + 1] === '/') { while (j < src.length && src[j] !== '\n') j++; continue }
    if (c === '/' && src[j + 1] === '*') {
      j += 2
      while (j < src.length && !(src[j] === '*' && src[j + 1] === '/')) j++
      j++
      continue
    }
    // 正则字面量：'/' 前一个非空白字符不是 标识符/数字/)/]/} ⇒ 是正则（里面的引号不算字符串）
    if (c === '/') {
      let k = j - 1
      while (k >= 0 && /\s/.test(src[k])) k--
      const pc = k >= 0 ? src[k] : ''
      if (!/[A-Za-z0-9_$)\]}'"]/.test(pc)) {
        let m = j + 1
        while (m < src.length) {
          if (src[m] === '\\') { m += 2; continue }
          if (src[m] === '/') break
          m++
        }
        j = m
        continue
      }
    }
    if (c === "'" || c === '"' || c === '`') { inStr = c; continue }
    if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return src.slice(at, j + 1) }
  }
  return null
}

const body = grabFn('recheckStoppedProblems')
console.log('\n【一、抠函数】')
ok(!!body, 'recheckStoppedProblems 能从 index.js 抠出')

/** 造一个带假 ps 的真函数；fakeOut 是假 PowerShell 要输出的行 */
function make(fakeOut) {
  const ps = async () => ({ out: fakeOut, err: '' })
  // 原函数是 async（体内有 await ps）——补 async 前缀；缓存变量 _stopRecheck 一并带进作用域
  return new Function('ps',
    'let _stopRecheck = { at: 0, key: "", states: null };\n'
    + 'const recheckStoppedProblems = async ' + body
    + '\nreturn (problems) => recheckStoppedProblems(problems)')(ps)
}

const P_STOP1 = { id: 'GBrain 向量库每日正规备份', cn_name: 'GBrain 向量库每日正规备份', kind: '任务被停', reason: '任务被停' }
const P_STOP2 = { id: '哨兵系统·自动备份', cn_name: '哨兵系统·自动备份', kind: '任务被停', reason: '任务被停' }
const P_GONE = { id: '某任务', cn_name: '某任务', kind: '任务没了', reason: '任务没了' }
const P_ALTERED = { id: '被改任务', cn_name: '被改任务', kind: '任务被改', reason: '任务被改' }

console.log('\n【二、逐种组合】')
if (body) {
  // ① 两条被停，一条已恢复（Ready）、一条还在停（Disabled）
  const f1 = make('0|Ready\n1|Disabled')
  const r1 = await f1([P_STOP1, P_STOP2])
  ok(r1.removed === 1 && r1.problems.length === 1, '已恢复的摘掉、还在停的保留（removed=1）',
    JSON.stringify(r1))
  ok(r1.problems[0] && r1.problems[0].id === '哨兵系统·自动备份', '保留的是还在停那条')
  ok(!!r1.recheckAt, '带复核时间')
  // ② 两条都恢复 → 全摘
  const f2 = make('0|Running\n1|Ready')
  const r2 = await f2([P_STOP1, P_STOP2])
  ok(r2.removed === 2 && r2.problems.length === 0, '两条都修回 → 全摘（红灯当场消）')
  // ③ 「任务没了」但现在存在 → 摘；「任务被停」碰上 GONE（任务被删了）→ 保留
  const f3 = make('0|Ready\n1|GONE')
  const r3 = await f3([P_GONE, P_STOP1])
  ok(r3.removed === 1 && r3.problems.length === 1 && r3.problems[0].kind === '任务被停',
    '「没了」已重建 → 摘；「被停」碰上 GONE（可能被删）→ 保留，不冒险藏红')
  // ④ 「任务被改」不复核（保留快照说法）
  const f4 = make('')
  const r4 = await f4([P_ALTERED])
  ok(r4.removed === 0 && r4.problems.length === 1, '「任务被改」不复核、原样保留')
  ok(r4.recheckAt === '', '没有可复核项时不给核对时间')
  // ⑤ PowerShell 挂了 → 保留快照说法（宁可多红一分钟，不藏红）
  const psDead = async () => { throw new Error('超时') }
  const fnDead = new Function('ps',
    'let _stopRecheck = { at: 0, key: "", states: null };\n'
    + 'const recheckStoppedProblems = async ' + body
    + '\nreturn (problems) => recheckStoppedProblems(problems)')(psDead)
  const r5 = await fnDead([P_STOP1, P_STOP2])
  ok(r5.removed === 0 && r5.problems.length === 2, '查询挂掉 → 保留快照说法（不冒险）')
  // ⑥ 空清单 / 空数组安全
  const f6 = make('')
  const r6 = await f6([])
  ok(r6.removed === 0 && r6.problems.length === 0, '空清单安全返回')
  // ⑦ 混合：恢复的摘、别的类保留
  const f7 = make('0|Ready\n1|Disabled\n2|Ready')
  const r7 = await f7([P_STOP1, P_STOP2, P_GONE])
  ok(r7.removed === 2 && r7.problems.length === 1 && r7.problems[0].id === '哨兵系统·自动备份',
    '混合清单：恢复的全摘、还在停的保留')
}

console.log('\n【三、接线断言（index.js 源码）】')
ok(src.includes('await recheckStoppedProblems(Array.isArray(st?.problems)'), 'sentinelStatus 接上了实时复核')
ok(src.includes('Math.max(0, Number(st.bad ?? 0) - _rc.removed)'), '摘掉几条，Windows 侧异常数同步减')
ok(src.includes('recheckAt: _rc.recheckAt || \'\''), '正常分支返回带复核时间')
ok(src.includes('liveProblems.slice(0, 20)'), '问题清单用复核后的')

console.log('\n【四、client.js 接线断言】')
const csrc = readFileSync(join(here, '..', 'plugin', 'client.js'), 'utf8')
ok(csrc.includes("data.recheckAt) lines.push('· 问题核对时间：'"), '悬浮里接上了「问题核对时间」')
ok(csrc.includes("（问题核对时间 ' + data.recheckAt + '）"), '详情页区块接上了核对时间')
// 版本号判据：**不低于** 2026-10-29-1305 就算过（格式 YYYY-MM-DD-HHMM 可直接按字符串比大小）。
//   为什么不用「等于某个具体号」：界面每改一次就要 +1，写死具体号 ⇒ 下次改版本号这个自测
//   平白变红（假失败）。判据应该盯「够不够新」，不该盯「恰好是哪个」。
const _cver = (csrc.match(/const CLIENT_VERSION = '([^']+)'/) || [])[1] || ''
ok(_cver >= '2026-10-29-1305', '界面版本号不低于 2026-10-29-1305（当前 ' + (_cver || '没读到') + '）')

console.log('\n══════════════════════════════')
console.log('自测结果：通过 ' + pass + ' / 失败 ' + fail)
process.exit(fail ? 1 : 0)
