// 产出物校验自测（2026-10-24）
//
// 验的是 checkExpectedOutputs() 这条新判据：
//   · 文件在 + 是今天写的 ⇒ 通过
//   · 文件在但是昨天的 ⇒ 不通过（防旧稿凑数）
//   · 文件不存在 ⇒ 不通过
//   · 没配 expectFiles ⇒ 通过（老任务行为不变）
//   · requireToday:false ⇒ 只看存在性
//
// ⚠️ 变异验证：本文件末尾会把「requireToday 判据」和「存在性判据」各注回一次，
//    跑测试必须**变红** —— 证明这套用例有牙齿，不是自说自话。

const fs = require('fs')
const os = require('os')
const path = require('path')

const IDX = path.join(__dirname, '..', 'plugin', 'index.js')
const src = fs.readFileSync(IDX, 'utf8')

// ── 把 checkExpectedOutputs 抠出来单独跑（不加载整个插件，避免起 Host 依赖）──
const m = src.match(/function checkExpectedOutputs\(t\) \{[\s\S]*?\n  \}\n/)
if (!m) {
  console.error('❌ 在 index.js 里找不到 checkExpectedOutputs —— 改动没落进去？')
  process.exit(1)
}
const body = m[0]

// ⚠️ 2026-10-29 改：这个 mock 原来返回 **YYYYMMDD（无横杠）**，
//   跟 index.js 里真实的 todayStr()（**YYYY-MM-DD**）不一致
//   ⇒ 真 bug 被 mock 遮住了（真机上产出物校验永远判「不是今天写的」＝永久假红，
//      2026-10-29 21:3x 实测：77MB 快照出了，哨兵却记成失败）。
//   ⇒ mock 必须跟真实实现**逐字一致**，否则测了等于没测。
const todayStr = () => {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
}

const existsSync = fs.existsSync
const statSync = fs.statSync
const join = path.join
const isAbsolute = path.isAbsolute

const fn = new Function('existsSync', 'statSync', 'join', 'isAbsolute', 'todayStr', 'ownTaskCwd',
  body + '\n return checkExpectedOutputs;')
const checkExpectedOutputs = fn(existsSync, statSync, join, isAbsolute, todayStr, '<临时目录>')

// ── 造测试环境 ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'expectfiles_'))
const today = todayStr()
const yday = (() => {
  const d = new Date(); d.setDate(d.getDate() - 1)
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
})()

const fToday = path.join(tmp, 'today_' + today + '.md')
const fOld = path.join(tmp, 'old_' + yday + '.md')
fs.writeFileSync(fToday, 'x')
fs.writeFileSync(fOld, 'x')
const old = new Date(); old.setDate(old.getDate() - 1)
fs.utimesSync(fOld, old, old)

let pass = 0, fail = 0
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  [PASS] ' + name) }
  else { fail++; console.log('  [FAIL] ' + name + (detail ? '  → ' + detail : '')) }
}

console.log('=== 产出物校验自测 ===')

// ① 文件在 + 今天写的 ⇒ 通过
let r = checkExpectedOutputs({ cwd: tmp, expectFiles: ['today_' + today + '.md'] })
check('文件在 + 今天写的 ⇒ 通过', r.ok === true, JSON.stringify(r.problems || []))

// ② 文件在但是昨天的 ⇒ 不通过（防旧稿凑数）
r = checkExpectedOutputs({ cwd: tmp, expectFiles: ['old_' + yday + '.md'] })
check('文件在但是昨天的 ⇒ 不通过', r.ok === false, JSON.stringify(r.problems || []))

// ③ 文件不存在 ⇒ 不通过
r = checkExpectedOutputs({ cwd: tmp, expectFiles: ['nope_' + today + '.md'] })
check('文件不存在 ⇒ 不通过', r.ok === false, JSON.stringify(r.problems || []))

// ④ 没配 expectFiles ⇒ 通过（老任务行为不变）
r = checkExpectedOutputs({ cwd: tmp })
check('没配 expectFiles ⇒ 通过', r.ok === true, JSON.stringify(r.problems || []))

// ⑤ requireToday:false ⇒ 只看存在性（昨天的文件也算过）
r = checkExpectedOutputs({ cwd: tmp, expectFiles: [{ path: 'old_' + yday + '.md', requireToday: false }] })
check('requireToday:false ⇒ 只看存在性', r.ok === true, JSON.stringify(r.problems || []))

// ⑥ {YYYYMMDD} 占位能被替换
r = checkExpectedOutputs({ cwd: tmp, expectFiles: ['today_{YYYYMMDD}.md'] })
check('{YYYYMMDD} 占位能被替换', r.ok === true, JSON.stringify(r.problems || []))

// ⑦ 绝对路径也能用
r = checkExpectedOutputs({ cwd: '<不存在的目录>', expectFiles: [fToday] })
check('绝对路径也能用', r.ok === true, JSON.stringify(r.problems || []))

// ⑧ 多项里有一项不过 ⇒ 整体不过，且报清是哪一项
r = checkExpectedOutputs({ cwd: tmp, expectFiles: ['today_' + today + '.md', 'nope_' + today + '.md'] })
check('多项里有一项不过 ⇒ 整体不过', r.ok === false, JSON.stringify(r.problems || []))
check('报清了是哪一项不过', (r.problems || []).some(p => String(p).includes('nope_')), JSON.stringify(r.problems || []))

// ⑨ 空数组 ⇒ 通过
r = checkExpectedOutputs({ cwd: tmp, expectFiles: [] })
check('空 expectFiles ⇒ 通过', r.ok === true)

// ⑩ ⭐ 两条「记成功」的路径都接上了校验（2026-10-24 17:4x 补）
//   病灶：15:0x 只接了调度器那条路，手动跑（op==='runNow'）**没接**
//   ⇒ 手动跑一条没产出的任务照样记成功 ⇒ **假绿从后门回来了**。
//   治法：抽成共用函数 verifyRunOutcome，两条路都调它 ⇒ 新增路径时漏不掉。
{
  const srcAll = fs.readFileSync(IDX, 'utf8')
  check('有共用函数 verifyRunOutcome', /function verifyRunOutcome\(t, sid\)/.test(srcAll))

  const callSites = (srcAll.match(/verifyRunOutcome\(/g) || []).length
  // 定义 1 次 + 调度器 1 次 + 手动跑 1 次 = 至少 3
  check('verifyRunOutcome 至少被 3 处引用（定义+调度器+手动跑）', callSites >= 3, '实际 %d 处' % callSites)

  check('手动跑那条路接上了产出物校验',
        /const _vrManual = verifyRunOutcome\(t, sid \|\| sid0\)/.test(srcAll))
  check('调度器那条路走的是共用函数',
        /const _vr = verifyRunOutcome\(t, sid\)/.test(srcAll))

  // ⛔ 关键：**所有**「记成功」都必须在校验通过的分支里。
  //   判法：找出每一处 recordRun(t, true, ...)，
  //   看它前面最近的 recordRun/if 是不是 _vr.ok / _vrManual.ok 那个分支。
  const lines = srcAll.split('\n')
  const bare = []
  lines.forEach((l, i) => {
    if (!/recordRun\(t, true,/.test(l)) return
    // 往上找最近的一个「分支标记」行
    let guard = ''
    for (let j = i - 1; j >= 0 && j > i - 12; j--) {
      const m = lines[j]
      if (/if \(.*\.ok\)/.test(m)) { guard = m.trim(); break }
      if (/else\b|recordRun\(/.test(m) && !/\.ok\)/.test(m)) { guard = '(未找到 .ok 分支) ' + m.trim(); break }
    }
    if (!/_vr(Manual)?\.ok/.test(guard)) {
      bare.push('L' + (i + 1) + ' 前置=' + guard.slice(0, 60))
    }
  })
  check('每一处「记成功」都在校验通过的分支里', bare.length === 0,
        '有问题 %d 处：%s' % (bare.length, bare.join(' | ').slice(0, 240)))
}

console.log('\n=== 变异验证（把判据注回旧版，测试必须变红）===')
function mutate(label, mutateBody, opts) {
  let broken = body.replace(mutateBody[0], mutateBody[1])
  if (opts && opts.alsoSkipDate) {
    broken = broken.replace('if (item.requireToday !== false) {', 'if (false) {')
  }
  if (broken === body) {
    console.log('  ⚠️ 变异没生效（源码里找不到要改的那段）—— 变异验证无效')
    fail++
    return
  }
  const g = new Function('existsSync', 'statSync', 'join', 'isAbsolute', 'todayStr', 'ownTaskCwd',
    broken + '\n return checkExpectedOutputs;')
  const st = (opts && opts.fakeStat) ? (() => { throw new Error('stat failed') }) : statSync
  const bf = g(existsSync, st, join, isAbsolute, todayStr, '<临时目录>')
  const rr = bf({ cwd: tmp, expectFiles: ['old_' + yday + '.md'] })
  const red = rr.ok === true     // 旧版判据：只查存在性 ⇒ 昨天的文件也放过 ⇒ 测试必须红
  console.log('  变异「' + label + '」→ ' + (red ? '✅ 测试变红（有牙齿）' : '❌ 测试没红（没牙齿）'))
  if (red) pass++; else fail++
}
mutate('去掉「是不是今天写的」判据',
  ['if (item.requireToday !== false) {', 'if (false) {'])
mutate('把「文件在不在」降级成「在就当过」（旧版只查存在性）',
  ['if (!existsSync(abs)) {', 'if (false) {'],
  { fakeStat: true, alsoSkipDate: true })

console.log('\n=== 结果：PASS ' + pass + ' / FAIL ' + fail + ' ===')
fs.rmSync(tmp, { recursive: true, force: true })
process.exit(fail === 0 ? 0 : 1)