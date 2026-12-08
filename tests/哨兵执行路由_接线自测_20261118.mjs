/**
 * 哨兵 · 执行路由「接线自测」（2026-11-18）
 *
 * 为什么单独做一个源码级自测（`judge-drift-guard` 的规矩）：
 *   判据本身有 `哨兵执行路由自测_20261118.mjs` 守着（76 条，含变异验证）。
 *   但**判据对 ≠ 接线在**：完全可能出现「判据写好了、index.js 里没挂」
 *   或者「老接力那道让路的闸被谁顺手删了」——
 *   这两种情况判据测试**一条都不会红**，可功能实际是死的。
 *   ⇒ 这一份专盯「挂没挂、挂对没挂对」。
 *
 * 跑法：
 *   & $node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵执行路由_接线自测_20261118.mjs"
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const PLUGIN = join(HERE, '..', 'plugin')
const INDEX = readFileSync(join(PLUGIN, 'index.js'), 'utf8')
const RESCUE = readFileSync(join(PLUGIN, '_429接力.js'), 'utf8')
const ROUTER = readFileSync(join(PLUGIN, 'exec_router.js'), 'utf8')

let pass = 0
let fail = 0
const failures = []
function ok(name, cond, detail) {
  if (cond) pass += 1
  else { fail += 1; failures.push(name + (detail ? ' :: ' + detail : '')) }
}

// ── ① index.js 真的把执行路由装上了 ──
ok('index.js 导入了执行路由', /import\s*\{\s*installExecRouter\s*\}\s*from\s*'\.\/exec_router\.js'/.test(INDEX))
ok('index.js 真的调了 installExecRouter', /installExecRouter\s*\(/.test(INDEX))
ok('装的时候用哨兵自己的 5 个备选（globalFallbacks）', /globalFallbacks\s*,/.test(INDEX))
ok('装了之后的句柄叫 execRouter', /const\s+execRouter\s*=\s*installExecRouter/.test(INDEX))
ok('提供了「这条会话我管了」的查询口', /isOwned/.test(ROUTER))

// ── ② 老接力给新路让路（这道闸最容易被删，删了会两边抢同一个会话）──
ok('_429接力 有让路判据 routedByExecRouter', /function\s+routedByExecRouter/.test(RESCUE))
ok('_429接力 导出了 setRouterOwned', /setRouterOwned\s*,/.test(RESCUE))
ok('index.js 回填了 setRouterOwned',
  /limitRescue\.setRouterOwned\s*&&\s*limitRescue\.setRouterOwned\(/.test(INDEX))
ok('onError 那条路上有让路判断',
  /if\s*\(routedByExecRouter\(sessionId\)\)/.test(RESCUE))
ok('巡检轨（sweep）也有让路判断',
  /if\s*\(routedByExecRouter\(it\.id\)\)/.test(RESCUE),
  '只在一个地方让路 = 等于没让')

// ── ③ 判据不另写一份（同源，防两处打架）──
ok('执行路由用的是同一个 isModelSideError 判据',
  /isModelSideError\s*,/.test(INDEX) && /isModelSideError/.test(ROUTER))
ok('执行路由没有自己再写一张限流关键词表',
  !/rate limit/i.test(ROUTER) && !/请求过于频繁/.test(ROUTER),
  '这里应该是复用 rescue_watch，不该另造一份')

// ── ④ 面板接口在 ──
ok('挂了面板接口 /api/sentinel/exec-router', INDEX.includes("'/api/sentinel/exec-router'"))

// ── ⑤ 只读开关在（出事能一键退回，不用改代码）──
ok('有只读开关的读取函数', /function\s+readRouterDryRun/.test(INDEX))
ok('只读开关接进了 installExecRouter', /dryRun:\s*readRouterDryRun\(\)/.test(INDEX))
ok('只读文件名写死在代码里（好找）', INDEX.includes('执行路由_只读.json'))

// ── ⑥ ⛔ 不许返回 {kind:'retry'}（原地重试用的是旧模型，白烧请求）──
// ⚠️ 判据必须**先剥掉注释**再查（自测第一版就在这里误判了一次）：
//   文件头明明写着「返回 retry 是假的」，那是**说明文字**，不是代码。
//   连注释一起匹配 ⇒ 好好写着说明反而被判违规 ⇒ 逼着人删掉重要说明才能过（方向修反了）。
const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')   // 块注释
  .replace(/^\s*\/\/.*$/gm, '')       // 整行行注释
  .replace(/\/\/[^\n]*$/gm, '')       // 行尾注释
ok('执行路由的**代码**里没有返回 retry（注释里说明不算）',
  !/kind:\s*'retry'/.test(stripComments(ROUTER)),
  '返回 retry 会原地用旧模型重试，靠它换模型是假的')

// ── ⑦ 版本号更新了（一眼能看出线上跑的是哪一版）──
ok('SENTINEL_VERSION 已更新到 2026-11-18 之后',
  /const SENTINEL_VERSION = '(\d{8})-\d{4}'/.test(INDEX)
  && Number((INDEX.match(/const SENTINEL_VERSION = '(\d{8})-\d{4}'/) || [])[1]) >= 20261118,
  (INDEX.match(/const SENTINEL_VERSION = '([^']+)'/) || [])[1] || '找不到')

console.log('\n════════ 接线自测结果 ════════')
console.log('通过 ' + pass + ' ／ 失败 ' + fail + '（共 ' + (pass + fail) + ' 条）')
if (fail > 0) {
  console.log('\n失败明细：')
  for (const f of failures) console.log('  ✗ ' + f)
  process.exit(1)
}
console.log('✅ 全部通过')
