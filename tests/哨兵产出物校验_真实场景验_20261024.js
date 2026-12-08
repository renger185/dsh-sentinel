// 产出物校验 · 真实场景验证（2026-10-24 17:5x）
//
// 目的：自测（12/17 条）验的是「函数本身对不对」；
// 这份验的是**在真实场景下判据给出的结论对不对** ——
// 特别是今天真出过的那个场景：「会话 aborted、稿子没出、却被记成成功」。
//
// 场景（今天真实发生过，已修）：
//   任务：晨报·判读，expectFiles = 晨报_{YYYYMMDD}.md
//   情况：会话跑完了（会话侧看不出问题），但稿子根本没出来
//   ⇒ 旧逻辑：记 ok=true（假绿，boss一整天不知道晨报断供）
//   ⇒ 新逻辑：记 ok=false + 写清「产出物不存在」
//
// 只读，不碰生产、不改任何文件。

const fs = require('fs')
const os = require('os')
const path = require('path')

const IDX = path.join(__dirname, '..', 'plugin', 'index.js')
const src = fs.readFileSync(IDX, 'utf8')

// ── 抠出 checkExpectedOutputs 与 verifyRunOutcome ──
function extract(name) {
  const re = new RegExp('function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}\\n')
  const m = src.match(re)
  if (!m) { console.error('❌ 找不到 ' + name); process.exit(1) }
  return m[0]
}
const checkBody = extract('checkExpectedOutputs')
const verifyBody = extract('verifyRunOutcome')

// ⚠️ 2026-10-29 改：mock 原来返回 YYYYMMDD，跟真实 todayStr()（YYYY-MM-DD）不一致
//   ⇒ 遮住了「产出物不是今天写的」永久假红的真 bug。mock 必须跟真实实现逐字一致。
const todayStr = () => {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
}
const existsSync = fs.existsSync
const statSync = fs.statSync
const join = path.join
const isAbsolute = path.isAbsolute

const checkExpectedOutputs = new Function('existsSync', 'statSync', 'join', 'isAbsolute', 'todayStr', 'ownTaskCwd',
  checkBody + '\n return checkExpectedOutputs;')(existsSync, statSync, join, isAbsolute, todayStr, '<临时目录>')

// verifyRunOutcome 内部要调 checkExpectedOutputs ⇒ 把它塞进去
const verifyRunOutcome = new Function('existsSync', 'statSync', 'join', 'isAbsolute', 'todayStr', 'ownTaskCwd',
  'checkExpectedOutputs',
  verifyBody.replace('checkExpectedOutputs(t)', '__check__(t)') + '\n return verifyRunOutcome;')
  .bind(null) // 下面用 with 风格替换
const verify = new Function('existsSync', 'statSync', 'join', 'isAbsolute', 'todayStr', 'ownTaskCwd', 'checkExpectedOutputs',
  'const __check__ = checkExpectedOutputs;\n' + verifyBody.replace(/checkExpectedOutputs\(t\)/g, '__check__(t)') + '\n return verifyRunOutcome;')
  (existsSync, statSync, join, isAbsolute, todayStr, '<临时目录>', checkExpectedOutputs)

let pass = 0, fail = 0
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  [PASS] ' + name) }
  else { fail++; console.log('  [FAIL] ' + name + (detail ? '  -> ' + String(detail).slice(0, 240) : '')) }
}

console.log('=== 产出物校验 · 真实场景验证 ===')

// ── 造真实场景：今天的晨报稿存在、昨天的也存在 ──
const today = todayStr()
const yday = (() => { const d = new Date(); d.setDate(d.getDate() - 1); const p = (n) => String(n).padStart(2, '0'); return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) })()
const fakeProd = path.join(os.tmpdir(), 'fake_prod_' + Date.now())
fs.mkdirSync(fakeProd, { recursive: true })

const TASK = {
  id: '晨报·判读',
  cwd: fakeProd,
  expectFiles: [path.join(fakeProd, '晨报_{YYYYMMDD}.md')],
}

// 场景 A：稿子出了（今天写的）⇒ 应该通过
const fToday = path.join(fakeProd, '晨报_' + today + '.md')
fs.writeFileSync(fToday, '# 晨报')
let r = verify(TASK, 'sid-A')
check('场景A 稿子出了 ⇒ 记成功', r.ok === true, r.msg)
check('场景A 没有报错信息', r.msg === '', r.msg)

// 场景 B：稿子没出（今天真发生过）⇒ 必须记失败，且说清哪一项
// 场景 B1：文件压根不存在（先把今天的稿子删掉）
if (fs.existsSync(fToday)) fs.unlinkSync(fToday)
let rB1 = verify(TASK, 'sid-B1')
check('场景B1 稿子不存在 ⇒ 记失败（不再假绿）', rB1.ok === false, rB1.msg)
check('场景B1 说清是哪个产出物', String(rB1.msg).includes('晨报_'), rB1.msg)
check('场景B1 说清是「不存在」', String(rB1.msg).includes('不存在'), rB1.msg)

// 场景 B2：文件在，但是昨天写的（旧稿凑数）⇒ 也必须失败
const fOld = path.join(fakeProd, '晨报_' + yday + '.md')
fs.writeFileSync(fOld, '# 昨天的晨报')
const old = new Date(); old.setDate(old.getDate() - 1)
fs.utimesSync(fOld, old, old)
// 把「今天的稿子」写成昨天的内容：文件名叫今天的、但修改时间是昨天
fs.copyFileSync(fOld, fToday)
fs.utimesSync(fToday, old, old)
let rB2 = verify(TASK, 'sid-B2')
check('场景B2 旧稿凑数（文件在但不是今天写的）⇒ 记失败', rB2.ok === false, rB2.msg)
check('场景B2 说清「不是今天写的」', String(rB2.msg).includes('不是今天写的'), rB2.msg)

// 场景 C：没配 expectFiles 的任务 ⇒ 行为不变（记成功）
const TASK3 = { id: '某普通任务', cwd: fakeProd }
let rC = verify(TASK3, 'sid-C')
check('场景C 没配 expectFiles ⇒ 记成功（老任务行为不变）', rC.ok === true, rC.msg)

// 场景 D：两条路都调同一个函数（手动跑 / 调度器）⇒ 用源码断言
const hasManual = /const _vrManual = verifyRunOutcome\(t, sid \|\| sid0\)/.test(src)
const hasDispatch = /const _vr = verifyRunOutcome\(t, sid\)/.test(src)
check('场景D 手动跑那条路调的是同一个函数', hasManual)
check('场景D 调度器那条路调的是同一个函数', hasDispatch)

console.log('\n=== 结论 ===')
console.log('  今天那个假绿场景（会话跑完、稿子没出、被记成成功）：')
console.log('    旧逻辑 ⇒ 记成功（假绿，boss一整天不知道晨报断供）')
console.log('    新逻辑 ⇒ 记失败 ＋ 写明「产出物不存在：晨报_YYYYMMDD.md（工作目录 …）」')

fs.rmSync(fakeProd, { recursive: true, force: true })
console.log('\n=== 结果：PASS %d / FAIL %d ===' % (pass, fail))
process.exit(fail === 0 ? 0 : 1)
