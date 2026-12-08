/**
 * 哨兵 · 执行路由「只读开关」自测（2026-11-18）
 *
 * 为什么单独给这一个开关写自测：
 *   它是boss出事时**唯一能自己按的刹车**。这个刹车要是「看着在、其实不认」，
 *   后果是boss以为停下了、程序还在换模型 —— 典型假绿，而且现场不会有人发现。
 *
 * ⚠️ 真实踩到的坑（2026-11-18 11:5x，自测抓到）：
 *   Windows 上 `Set-Content -Encoding UTF8`（记事本同理）写出来的文件**开头带 BOM**。
 *   带 BOM 的 JSON 用 `utf8` 读再 `JSON.parse`，会抛「Unexpected token ''」——
 *   而当时的兜底是「解析不了 ⇒ 当真跑」⇒ **boss建了开关也不停**。
 *   ⇒ 现在：先剥 BOM；实在解析不了就按「文件在＝只读」处理（刹车优先，宁可少换也不许停不下来）。
 *   这两条都必须被这几条断言钉死。
 *
 * 跑法：
 *   & $node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵执行路由_只读开关自测_20261118.mjs"
 */
import { readFileSync, writeFileSync, mkdtempSync, rmSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = readFileSync(join(HERE, '..', 'plugin', 'index.js'), 'utf8')

let pass = 0
let fail = 0
const failures = []
function ok(name, cond, detail) {
  if (cond) pass += 1
  else { fail += 1; failures.push(name + (detail ? ' :: ' + detail : '')) }
}

// ── 把生产代码里那个函数原样抠出来跑（不复制逻辑，改了生产这边跟着变）──
function extractFn(source, name) {
  const start = source.indexOf('function ' + name + '(')
  if (start < 0) throw new Error('找不到函数：' + name)
  // 从函数体的第一个 { 开始做大括号配对，跳过字符串与注释
  let i = source.indexOf('{', start)
  if (i < 0) throw new Error('找不到函数体：' + name)
  let depth = 0
  const begin = i
  while (i < source.length) {
    const ch = source[i]
    const nx = source[i + 1]
    if (ch === '/' && nx === '/') { while (i < source.length && source[i] !== '\n') i += 1; continue }
    if (ch === '/' && nx === '*') {
      i += 2
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1
      i += 2
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      const q = ch
      i += 1
      while (i < source.length) {
        if (source[i] === '\\') { i += 2; continue }
        if (source[i] === q) { i += 1; break }
        i += 1
      }
      continue
    }
    if (ch === '{') { depth += 1; i += 1; continue }
    if (ch === '}') {
      depth -= 1
      i += 1
      if (depth === 0) return source.slice(begin, i)
      continue
    }
    i += 1
  }
  throw new Error('函数体没闭合：' + name)
}

const body = extractFn(SRC, 'readRouterDryRun')

// 造一个假的运行环境：dir 指向临时目录，其它依赖用真的
const fakeDir = mkdtempSync(join(tmpdir(), 'router_switch_'))

/** 用真实依赖把这个函数拼出来（existsSync/readFileSync/join 都是真的） */
function makeFn() {
  const factory = new Function(
    'existsSync', 'readFileSync', 'join', 'dir',
    'return function readRouterDryRun() ' + body,
  )
  return factory(fsExists, fsRead, fsJoin, fakeDir)
}
const fsExists = (p) => { try { readFileSync(p); return true } catch { return false } }
const fsRead = (p, enc) => readFileSync(p, enc || 'utf8')
const fsJoin = (...a) => join(...a)

const SWITCH = join(fakeDir, '执行路由_只读.json')

// ① 没有开关文件 ⇒ 真跑（默认状态，别误停）
unlinkSyncSafe(SWITCH)
ok('没有开关文件 → 真跑（功能默认开着）', makeFn()() === false)

// ② 干净 JSON 写 true ⇒ 只读
writeFileSync(SWITCH, '{"dryRun": true}', 'utf8')
ok('干净 JSON 写 true → 只读', makeFn()() === true)

// ③ 干净 JSON 写 false ⇒ 真跑
writeFileSync(SWITCH, '{"dryRun": false}', 'utf8')
ok('干净 JSON 写 false → 真跑', makeFn()() === false)

// ④ ⚠️ 带 BOM 的 true ⇒ 必须仍然只读（**这就是那个真 bug**）
writeFileSync(SWITCH, '\uFEFF{"dryRun": true}', 'utf8')
ok('带 BOM 的 true → 仍然只读（boss用记事本建开关也得停得下来）', makeFn()() === true,
  '这条挂了说明 BOM 那个 bug 回来了：开关看着在、实际不认')

// ⑤ 带 BOM 的 false ⇒ 真跑
writeFileSync(SWITCH, '\uFEFF{"dryRun": false}', 'utf8')
ok('带 BOM 的 false → 真跑', makeFn()() === false)

// ⑥ 文件在但内容是坏的 ⇒ 按只读处理（刹车优先，保守方向）
writeFileSync(SWITCH, '这不是 JSON', 'utf8')
ok('内容坏了但文件在 → 按只读处理（刹车优先，不许停不下来）', makeFn()() === true)

// ⑦ 空文件也一样（boss可能只建了个空文件就想停下）
writeFileSync(SWITCH, '', 'utf8')
ok('空文件 → 按只读处理', makeFn()() === true)

// ⑧ 真插件里这个开关确实接进了执行路由（不然函数写对了也不生效）
ok('installExecRouter 的 dryRun 接的是这个开关',
  /dryRun:\s*readRouterDryRun\(\)/.test(SRC))
ok('开关文件名写死在代码里（好找好记）', SRC.includes('执行路由_只读.json'))

// 清场
try { rmSync(fakeDir, { recursive: true, force: true }) } catch { /* 清不掉不影响结果 */ }

function unlinkSyncSafe(p) { try { unlinkSync(p) } catch { /* 本来就没有 */ } }

console.log('\n════════ 只读开关自测结果 ════════')
console.log('通过 ' + pass + ' ／ 失败 ' + fail + '（共 ' + (pass + fail) + ' 条）')
if (fail > 0) {
  console.log('\n失败明细：')
  for (const f of failures) console.log('  ✗ ' + f)
  process.exit(1)
}
console.log('✅ 全部通过')
