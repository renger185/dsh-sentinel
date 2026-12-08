// 哨兵 · 判最终成果（产物足迹优先）自测（2026-10-28）
//
// 【背景：boss 10-27 23:4x 定的口径】
//   boss原话：「**但是这几个任务都完成了……任务完成了就不报红灯的……
//     因为某一两个模型的失败不影响最终的成果呀，我们判的是最终成果的路径呀**」
//
// 【病灶（10-27 晚实测）】
//   20:40~22:30 七条任务：
//     · 脚本**全跑完了**（会话工具调用 100% 有返回，助手正文也都有 —— 实测 8/8 条「干成了」）
//     · 产物**也出来了**（护栏巡检 20:52 出了告警文件、每日备份 21:31 出了 79MB 快照）
//     · 但**模型最后没回话** ⇒ 老判据判「没干成」⇒ 整条记失败
//     ⇒ 哨兵报「该跑没跑」⇒ **全机红灯**（假红淹真红）
//
// 【本自测验什么】
//   ① verifyRunOutcome：产物齐 ⇒ 就算成功（哪怕会话那步是失败）
//   ② verifyRunOutcome：产物不在 ⇒ 判失败（假绿照样拦住）
//   ③ checkExpectedOutputs：**通配符**（*）能匹配带时间戳/随机号的文件名
//   ④ checkExpectedDb：库内证据（今天有行 ⇒ 通过；没有 ⇒ 不通过）
//   ⑤ 会话跑完判定：模型没产出正文、但工具都返回了 ⇒ **算干成了**
//   ⑥ 会话跑完判定：工具调了却没返回 ⇒ 仍算没干成（不许放过）
//
// ⚠️ 变异验证：末尾会把「产物优先」和「工具痕迹优先」各注回一次，
//    跑测试必须**变红** —— 证明这套用例有牙齿，不是自说自话。

const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync } = require('child_process')

const ROOT = path.join(__dirname, '..')
const IDX = path.join(ROOT, 'plugin', 'index.js')
const FINISHER = path.join(ROOT, '会话跑完判定_20261023.py')
const src = fs.readFileSync(IDX, 'utf8')

let pass = 0, fail = 0
function check(name, cond, detail) {
  if (cond) { pass++; console.log('  [PASS] ' + name) }
  else { fail++; console.log('  [FAIL] ' + name + (detail ? '  → ' + detail : '')) }
}
function section(t) { console.log('\n=== ' + t + ' ===') }

// ══════════════════════════════════════════════════════════════════
// ① ② 从 index.js 抠出判据函数来跑（不加载整个插件）
// ══════════════════════════════════════════════════════════════════
function grab(re, label) {
  const m = src.match(re)
  if (!m) {
    console.error('❌ 在 index.js 里找不到 ' + label + ' —— 改动没落进去？')
    process.exit(1)
  }
  return m[0]
}

// ⚠️ 抠函数体：必须抠**完整**（含里面嵌套的 if/return/大括号），
//   否则「产物齐但会话失败 ⇒ 记成功」那个分支会被截掉 ⇒ 用例测不到它。
//   做法：从函数头开始，按大括号配平抠到函数结束。
function grabFn(name) {
  const start = src.indexOf('function ' + name + '(')
  if (start < 0) {
    console.error('❌ 在 index.js 里找不到函数 ' + name + ' —— 改动没落进去？')
    process.exit(1)
  }
  let i = src.indexOf('{', start)
  let depth = 0
  for (let k = i; k < src.length; k++) {
    const ch = src[k]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return src.slice(start, k + 1)
    }
  }
  console.error('❌ 函数 ' + name + ' 的大括号没配平')
  process.exit(1)
}

// ⚠️ 2026-10-29 改：mock 原来返回 YYYYMMDD，跟真实 todayStr()（YYYY-MM-DD）不一致
//   ⇒ 遮住了「产出物不是今天写的」永久假红的真 bug。mock 必须跟真实实现逐字一致。
const todayStr = () => {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
}
const existsSync = fs.existsSync
const statSync = fs.statSync
const readdirSync = fs.readdirSync
const join = path.join
const isAbsolute = path.isAbsolute

// checkExpectedOutputs + globToRegExp + checkExpectedDb
const outBody = grabFn('globToRegExp') + '\n' + grabFn('checkExpectedOutputs')
const dbBody = grabFn('checkExpectedDb')
const verifyBody = grabFn('verifyRunOutcome')

// ⚠️ 2026-11-03 修（判据漂移·过期自测）：verifyRunOutcome 里有一句
//   `const _nodeReq = createRequire(import.meta.url)`（生产代码里它是合法 ESM 语法）。
//   但本自测用 `new Function` 把抠出来的函数体当**普通脚本体**跑 ⇒ 在 new Function 的
//   作用域里 `import.meta` 是**语法错误**（`import` 是保留字、没法 polyfill 成变量）。
//   ⇒ 原来自测一进来就整片崩在 SyntaxError，一条用例都跑不了（假红）。
//   修法：喂给 new Function 之前，把片段里的 `import.meta.url` **等价替换成文件 URL 字符串**。
//     createRequire() 只要一个合法 file:// URL ⇒ 行为完全不变（它拿它定位模块解析基准）。
//     用本文件同目录的 index.js 真实路径造这个 URL，最贴近生产语境。
const _importMetaUrlShim = require('url').pathToFileURL(IDX).href
// ⚠️ 同源的第二处（2026-11-03）：生产里 `createRequire` 是模块级 `import { createRequire } from 'node:module'`
//   ⇒ 抠出来的函数体引用它时，new Function 作用域里**没有这个名字** ⇒ 「createRequire is not defined」。
//   垫一行：用已经传进来的 `require` 拿到 createRequire，函数体引用就能解析（行为跟生产一致）。
const _createRequireShim = "const createRequire = require('node:module').createRequire;"
const mk = new Function(
  'existsSync', 'statSync', 'readdirSync', 'join', 'isAbsolute', 'todayStr', 'ownTaskCwd', 'require',
  _createRequireShim + '\n' +
  (outBody + '\n' + dbBody + '\n' + verifyBody).split('import.meta.url').join(JSON.stringify(_importMetaUrlShim)) +
  '\n return { checkExpectedOutputs, checkExpectedDb, verifyRunOutcome };')
const api = mk(existsSync, statSync, readdirSync, join, isAbsolute, todayStr, '<临时目录>', require)

// ── 造测试环境 ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel_outcome_'))
const today = todayStr()
const yday = (() => {
  const d = new Date(); d.setDate(d.getDate() - 1)
  const p = (n) => String(n).padStart(2, '0')
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
})()

// 今天写的文件（带时间戳，像备份快照）
const fStamp = path.join(tmp, 'db_20261027_213152.db')
fs.writeFileSync(fStamp, 'x')
// 昨天的文件
const fOld = path.join(tmp, 'old_' + yday + '.db')
fs.writeFileSync(fOld, 'x')
const old = new Date(); old.setDate(old.getDate() - 1)
fs.utimesSync(fOld, old, old)

section('① 产物在 ⇒ 就算成功（会话那步失败也成功）')
{
  const t = { id: 'T1', cwd: tmp, expectFiles: [fStamp] }
  const r = api.verifyRunOutcome(t, 'sid-1', false)   // ← sessionOk=false（模型没回话）
  check('① 产物齐 + 会话失败 ⇒ 判成功', r.ok === true, JSON.stringify(r))
  check('① 标了 artifactOnly（留痕用）', r.artifactOnly === true, JSON.stringify(r))
}

section('② 产物不在 ⇒ 判失败（假绿照样拦住）')
{
  const t = { id: 'T2', cwd: tmp, expectFiles: [path.join(tmp, 'nope_' + today + '.db')] }
  const r = api.verifyRunOutcome(t, 'sid-2', true)    // ← 会话成功，但产物没出
  check('② 产物缺 + 会话成功 ⇒ 判失败', r.ok === false, JSON.stringify(r))
  check('② 失败信息写清缺哪一项', String(r.msg || '').includes('产出物不存在'), String(r.msg))
}

section('③ 通配符：带时间戳/随机号的文件名能匹配上')
{
  const t = { id: 'T3', cwd: tmp, expectFiles: [path.join(tmp, 'db_*.db')] }
  const r = api.checkExpectedOutputs(t)
  check('③ `db_*.db` 匹配到今天的文件 ⇒ 通过', r.ok === true, JSON.stringify(r.problems))
}
{
  const t = { id: 'T3b', cwd: tmp, expectFiles: [path.join(tmp, 'old_*.db')] }
  const r = api.checkExpectedOutputs(t)
  check('③ `old_*.db` 匹配到昨天的文件 ⇒ 不通过（防旧稿凑数）', r.ok === false, JSON.stringify(r.problems))
}

section('④ 库内证据：今天有行 ⇒ 通过；没有 ⇒ 不通过')
{
  const dbPath = path.join(tmp, 't.db')
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(dbPath)
  db.exec('CREATE TABLE logs (id INTEGER, created_at TEXT)')
  db.prepare('INSERT INTO logs (created_at) VALUES (?)').run(today)
  db.close()

  const t = { id: 'T4', cwd: tmp, expectDb: [{ db: dbPath, table: 'logs', dateCol: 'created_at', min: 1 }] }
  const r = api.checkExpectedDb(t)
  check('④ 今天有 1 行（紧凑日期格式 20261028）⇒ 通过', r.ok === true, JSON.stringify(r.problems))
}
{
  // 库里也常见 `2026-10-28` 这种带横线的格式 ⇒ 也要认
  const dbPath = path.join(tmp, 't3.db')
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(dbPath)
  db.exec('CREATE TABLE logs (id INTEGER, created_at TEXT)')
  db.prepare('INSERT INTO logs (created_at) VALUES (?)').run(today.slice(0, 4) + '-' + today.slice(4, 6) + '-' + today.slice(6))
  db.close()

  const t = { id: 'T4c', cwd: tmp, expectDb: [{ db: dbPath, table: 'logs', dateCol: 'created_at', min: 1 }] }
  const r = api.checkExpectedDb(t)
  check('④ 今天有 1 行（带横线日期格式 2026-10-28）⇒ 通过', r.ok === true, JSON.stringify(r.problems))
}
{
  const dbPath = path.join(tmp, 't2.db')
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(dbPath)
  db.exec('CREATE TABLE logs (id INTEGER, created_at TEXT)')
  db.prepare('INSERT INTO logs (created_at) VALUES (?)').run(yday)
  db.close()

  const t = { id: 'T4b', cwd: tmp, expectDb: [{ db: dbPath, table: 'logs', dateCol: 'created_at', min: 1 }] }
  const r = api.checkExpectedDb(t)
  check('④ 今天 0 行 ⇒ 不通过', r.ok === false, JSON.stringify(r.problems))
}

section('⑤ 会话跑完判定：模型没回话但工具都返回 ⇒ 算干成了')
{
  // ⚠️ 会话日志是 **zstd 压缩**的（session.v4.jsonl.zstd）⇒ 必须真压缩，
  //   否则判定工具读不出（第一版就栽在这：写了明文 ⇒ verdict=undefined）。
  const zstdMod = (() => {
    for (const p of [path.join(ROOT, '..', '..', '..'), '']) {
      try {
        const { execFileSync: ex } = require('child_process')
        const code = 'import zstandard,sys;sys.stdout.write("ok")'
        ex('python', ['-c', code], { stdio: ['ignore', 'pipe', 'pipe'] })
        return true
      } catch (e) { /* 换一种方式 */ }
    }
    return false
  })()
  check('⑤ 环境有 zstandard（会话日志要真压缩）', zstdMod)

  const sessDir = path.join(tmp, 'sess_toolonly')
  fs.mkdirSync(sessDir, { recursive: true })
  const frames = [
    JSON.stringify({ type: 'user/message', data: { r: 'user' } }),
    JSON.stringify({ type: 'tool/call', data: { id: 'c1', name: 'shell' } }),
    JSON.stringify({ type: 'tool/result', data: { id: 'c1', ok: true } }),
  ]
  // 用 python 真压缩成 zstd
  const py = `
import zstandard, sys
data = ${JSON.stringify(frames.join('\n'))}.encode('utf-8')
cctx = zstandard.ZstdCompressor()
sys.stdout.buffer.write(cctx.compress(data))
`
  const zbuf = require('child_process').execFileSync('python', ['-c', py], { stdio: ['ignore', 'pipe', 'pipe'] })
  fs.writeFileSync(path.join(sessDir, 'session.v4.jsonl.zstd'), zbuf)

  let out = ''
  try {
    out = execFileSync('python', [FINISHER, '--json', sessDir],
      { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (e) { out = String(e.stdout || '') }
  let arr = []
  try { arr = JSON.parse(String(out || '').trim() || '[]') } catch (e) { arr = [] }
  const v = arr[0] || {}
  check('⑤ 工具都返回 + 无助手正文 ⇒ 判「干成了」', v.verdictCode === 'done',
    'verdict=' + v.verdict + ' why=' + v.why)
}

section('⑥ 会话跑完判定：工具调了却没返回 ⇒ 仍算没干成（不许放过）')
{
  const sessDir = path.join(tmp, 'sess_unanswered')
  fs.mkdirSync(sessDir, { recursive: true })
  const frames = [
    JSON.stringify({ type: 'user/message', data: { r: 'user' } }),
    JSON.stringify({ type: 'tool/call', data: { id: 'c1', name: 'shell' } }),
    JSON.stringify({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '在跑' }] } } }),
  ]
  const py = `
import zstandard, sys
data = ${JSON.stringify(frames.join('\n'))}.encode('utf-8')
cctx = zstandard.ZstdCompressor()
sys.stdout.buffer.write(cctx.compress(data))
`
  const zbuf = require('child_process').execFileSync('python', ['-c', py], { stdio: ['ignore', 'pipe', 'pipe'] })
  fs.writeFileSync(path.join(sessDir, 'session.v4.jsonl.zstd'), zbuf)

  let out = ''
  try {
    out = execFileSync('python', [FINISHER, '--json', sessDir],
      { encoding: 'utf8', timeout: 60000, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (e) { out = String(e.stdout || '') }
  let arr = []
  try { arr = JSON.parse(String(out || '').trim() || '[]') } catch (e) { arr = [] }
  const v = arr[0] || {}
  check('⑥ 工具没返回 ⇒ 判「没干成」', v.verdictCode === 'notdone',
    'verdict=' + v.verdict + ' why=' + v.why)
}

section('⑦ 生产代码里真的接上了（防止只改测试不改生产）')
{
  check('⑦ verifyRunOutcome 有 sessionOk 参数', /function verifyRunOutcome\(t, sid, sessionOk\)/.test(src))
  check('⑦ 产物齐但会话失败 ⇒ 记成功的分支在', /artifactOnly/.test(src))
  check('⑦ checkExpectedDb 接进 verifyRunOutcome', /checkExpectedDb\(t\)/.test(src))
  check('⑦ 换模型时不释放会话（在同一个会话里续跑）', /__sentinelKeepSession/.test(src))
  check('⑦ 换模型用第 1 轮真实会话 id', /liveSid/.test(src))
}

// ══════════════════════════════════════════════════════════════════
// 变异验证：把修复注回，跑测试必须变红
// ══════════════════════════════════════════════════════════════════
// ⚠️⚠️⚠️ 两条铁律（第一版都踩了）：
//   ① 防递归：变异那两段会**再跑一遍本文件** ⇒ 必须用环境变量守卫，
//      否则无限递归（第一版跑了两分钟没停）。
//   ② **绝不碰生产文件**：变异必须在**临时副本**上做。
//      第一版直接改 index.js / 会话跑完判定.py，靠 finally 还原 ——
//      结果 finally 没兜住，**生产代码被改坏了**（`if (false) { }` 留在源码里）。
//      ⇒ 现在：复制到临时目录 → 改副本 → 跑副本 → 生产文件一个字节都不动。
const IS_MUTANT_CHILD = process.env.SENTINEL_MUTATION_CHILD === '1'

console.log('\n=== 变异验证（在**副本**上改，生产文件不动）===')

if (IS_MUTANT_CHILD) {
  console.log('  （这是变异注入后的子进程，只跑断言）')
} else {
  const childEnv = Object.assign({}, process.env, { SENTINEL_MUTATION_CHILD: '1' })
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel_mut_'))
  const mutPlugin = path.join(work, 'plugin')
  const mutTests = path.join(work, 'tests')
  fs.mkdirSync(mutPlugin, { recursive: true })
  fs.mkdirSync(mutTests, { recursive: true })
  fs.copyFileSync(IDX, path.join(mutPlugin, 'index.js'))
  fs.copyFileSync(FINISHER, path.join(work, '会话跑完判定_20261023.py'))
  fs.copyFileSync(__filename, path.join(mutTests, path.basename(__filename)))

  const runMutant = (label) => {
    let so = ''
    try {
      so = require('child_process').execFileSync('node', [path.join(mutTests, path.basename(__filename))],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: childEnv, timeout: 120000 })
    } catch (e) { so = String(e.stdout || '') }
    check(label + ' 注入后自测变红（说明用例有牙齿）', /\[FAIL\]/.test(so),
      '变异后仍全绿＝用例没牙齿')
  }

  // 变异①：把「产物齐但会话失败 ⇒ 记成功」的分支注掉
  {
    const f = path.join(mutPlugin, 'index.js')
    const bak = fs.readFileSync(f, 'utf8')
    // ⚠️ 2026-11-07 修：实际返回带 artifactOnly: true + note，正则要匹配完整返回块
    const mutated = bak.replace(
      /if \(sessionOk === false\) \{[\s\S]*?return \{[\s\S]*?ok: true,[\s\S]*?msg: ''[\s\S]*?\}\s*\}/,
      "if (false) { }\n      return { ok: true, msg: '' }")
    check('变异① 真的改到副本上了', mutated !== bak)
    fs.writeFileSync(f, mutated, 'utf8')
    runMutant('变异①')
  }

  // 变异②：把「模型没回话但工具都返回 ⇒ 干成了」的分支注掉
  {
    const f = path.join(work, '会话跑完判定_20261023.py')
    const bak = fs.readFileSync(f, 'utf8')
    const mutated = bak.replace(
      /if n_call > 0 and unanswered == 0:/,
      'if False:')
    check('变异② 真的改到副本上了', mutated !== bak)
    fs.writeFileSync(f, mutated, 'utf8')
    runMutant('变异②')
  }

  // ③ 收尾自检：生产文件必须**一个字节都没被改坏**
  {
    const idxNow = fs.readFileSync(IDX, 'utf8')
    const seg = idxNow.slice(idxNow.indexOf('function verifyRunOutcome'),
                             idxNow.indexOf('function verifyRunOutcome') + 3000)
    check('③ 变异全程没碰生产文件（index.js 里没有 if (false)）', !/if \(false\) \{ \}/.test(seg))
    check('③ 变异全程没碰生产文件（会话跑完判定.py 里没有 if False:）',
      !/if False:/.test(fs.readFileSync(FINISHER, 'utf8')))
  }
}

console.log('')
console.log('结果：' + pass + '/' + (pass + fail) + ' 通过' + (fail ? '，**' + fail + ' 条失败**' : ''))
process.exit(fail ? 1 : 0)
