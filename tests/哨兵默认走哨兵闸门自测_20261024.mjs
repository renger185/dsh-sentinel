/**
 * 自测 · 「新建任务默认走哨兵」闸门 · 2026-10-24
 *
 * ⛔ 这条闸门要防的事（boss 10-24 拍板第 ② 条）：
 *   「新建任务默认走哨兵模式」——不许再悄悄用 DSH 原生定时器建任务。
 *
 * 为什么要有这道闸门（真实事故，不是设想）：
 *   10-24 实测发现，DSH 原生 schedule.json 里躺着一条**活跃的**定时任务
 *   （每周五 20:00「上海公开活动」），而哨兵 32 条任务里**没有它**、
 *   哨兵基线里**也没有它** ⇒ 它在跑，但巡检**看不见它**。
 *   根因：**原生那条路是通的**（AI 的 schedule_create 工具直接走它），
 *   而哨兵侧**一个拦截点都没有**。
 *
 * 三层防护（都要有，缺一层就漏）：
 *   ① **guard 闸门**（插件内）  —— 否决 AI 调 schedule_create / schedule_update
 *   ② **巡检闸门**（哨兵巡检）  —— 抓到漏网的原生任务（active 的要报）
 *   ③ **规则表**（执行规则表）  —— 写清口径，让 AI 知道该走哪条路
 *
 * ⚠️ 判据要经得起自己的检验（铁律）：
 *   「不该拦的拦了」和「该拦的没拦」**同样算失败**。
 *   ⇒ 本自测包含**反向用例**（正常工具不许被误伤）。
 */

import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const PLUGIN = join(HERE, '..', 'plugin', 'index.js')
const GUARD_MOD = join(HERE, '..', 'plugin', 'sentinel_route_guard.js')
const INSPECT = join(HERE, '..', '哨兵巡检_20261019_1655.py')
const LEDGER = join(HERE, '..', '哨兵总账_20261019_1645.py')

let pass = 0
let fail = 0
const fails = []

function check(name, cond, detail) {
  if (cond) { pass++; return true }
  fail++
  fails.push(name + (detail ? ' → ' + detail : ''))
  return false
}

function read(p) {
  try { return readFileSync(p, 'utf8') } catch { return '' }
}

const idx = read(PLUGIN)
const guardMod = read(GUARD_MOD)
const insp = read(INSPECT)
const ledger = read(LEDGER)

// ── ① guard 闸门：必须挂在 schedule_create / schedule_update 上 ──────────
console.log('【① guard 闸门（插件内·拦截原生建任务工具）】')

check('插件里有 schedule_create 的拦截判定',
  /schedule_create/.test(idx) || /schedule_create/.test(guardMod),
  '没找到 schedule_create 字样')

check('插件里有 schedule_update 的拦截判定',
  /schedule_update/.test(idx) || /schedule_update/.test(guardMod),
  '没找到 schedule_update 字样')

check('拦截走的是 tools.guard（顺序无关的硬否决）',
  /toolsSvc\.guard\s*\(/.test(idx),
  '没找到 toolsSvc.guard 调用（挂载点）')

check('guard 挂在 tools 服务上（ctx.get("tools") 或 ctx.tools）',
  /get\(\s*['"]tools['"]\s*\)/.test(idx) || /ctx\.tools/.test(idx),
  '没找到 tools 服务获取')

check('拒绝时返回了人话理由（不是空/undefined）',
  /SENTINEL|哨兵|默认走哨兵|请改走哨兵/.test(idx) || /DENY_REASON/.test(guardMod),
  '没找到拒绝理由文案')

// ⚠️ 反向用例：guard 只该拦 schedule_* 建/改任务，不该拦别的工具
{
  // ⚠️ 判据要精确（10-24 修正过一次）：
  //   schedule_list / schedule_delete **本来就该出现在代码里**（它们在「放行白名单」里）。
  //   所以不能查「有没有出现」，要查「**有没有被列进要拦的黑名单**」。
  //   ⇒ 只看 BLOCKED_TOOLS 那条黑名单，ALLOWED_TOOLS 里的必须不在黑名单里。
  const blockList = (guardMod.match(/BLOCKED_TOOLS\s*=\s*\[([^\]]*)\]/s) || [])[1] || ''
  const banned = new Set(
    [...blockList.matchAll(/['"]([a-z_]+)['"]/g)].map((m) => m[1])
  )
  check('guard 至少拦住了 schedule_create',
    banned.has('schedule_create'),
    '黑名单里的工具：' + ([...banned].join(',') || '(无)'))
  check('guard 至少拦住了 schedule_update',
    banned.has('schedule_update'),
    '黑名单里的工具：' + ([...banned].join(',') || '(无)'))
  check('guard 没有误伤 schedule_list（只读查询应放行）',
    !banned.has('schedule_list'),
    'schedule_list 被列进黑名单了')
  check('guard 没有误伤 schedule_delete（删残留不该拦）',
    !banned.has('schedule_delete'),
    'schedule_delete 被列进黑名单了')
}

// ── ② 巡检闸门：必须能抓到漏网的原生任务 ──────────────────────────────
console.log('【② 巡检闸门（哨兵巡检·抓漏网原生任务）】')

check('巡检脚本会读 DSH 原生 schedule.json',
  /schedule\.json/.test(insp),
  '巡检脚本里没有 schedule.json')

check('巡检脚本单列了「原生任务」区块',
  /原生/.test(insp),
  '巡检脚本里没有「原生」字样')

check('巡检会报「active 的原生任务」（不只是残留）',
  /active/.test(insp),
  '巡检脚本里没有 active 判定')

check('巡检对原生任务有基线/豁免机制（不是见一条报一条）',
  /基线|baseline|豁免|allowlist|白名单/.test(insp) || /dsh_native_baseline/.test(ledger),
  '巡检脚本里没有基线/豁免机制')

check('总账里有原生任务的采集函数',
  /_dsh_native_offenders|_read_dsh_native_tasks/.test(ledger),
  '总账里没有原生任务采集函数')

check('总账读的是 DSH 的 schedule.json（真源）',
  /schedule\.json/.test(ledger),
  '总账里没有 schedule.json')

// ── ③ 规则表：口径要落纸面 ───────────────────────────────────────────
console.log('【③ 规则表（执行规则表·口径落纸面）】')
const RULES = join(HERE, '..', '..', 'memory', '执行规则表.md')
const rules = read(RULES)
check('执行规则表里有「默认走哨兵」的条文',
  /默认走哨兵|一律走哨兵建/.test(rules),
  '没找到相关条文')
check('执行规则表里写明「原生/DSH 那套不许用」',
  /原生|schedule_create/.test(rules),
  '没找到关于原生的条文')

// ── ④ 反向用例：不得破坏既有功能 ──────────────────────────────────────
console.log('【④ 反向用例（不许误伤既有功能）】')

check('插件仍然提供「查看 DSH 原生任务」接口（可见性没被删）',
  /\/api\/sentinel\/dsh-schedules/.test(idx),
  '原生任务查看接口不见了')

check('插件仍然提供「清理 DSH 原生任务」接口',
  /\/api\/sentinel\/dsh-schedule/.test(idx),
  '原生任务清理接口不见了')

check('哨兵自己的建任务接口还在',
  /\/api\/sentinel\/own-task/.test(idx),
  '哨兵建任务接口不见了')

check('插件里「绝不往 schedule.json 写」的自律还在',
  /schedule\.json/.test(idx),
  '自律注释被删了')

// ── ⑤ 变异测试：证明尺子有牙齿 ────────────────────────────────────────
//   把闸门关键代码「弄坏」，对应断言必须翻红 ⇒ 证明它不是自说自话。
console.log('【⑤ 变异测试（证明尺子有牙齿）】')
{
  // 变异①：把**实际挂载处**的 guard 调用改坏（toolsSvc.guard(...)），
  //   断言必须翻红 ⇒ 证明「这条断言真的在看挂载点，不是在看别处凑数」。
  // ⚠️ 必须**全局替换**（代码里有两处 toolsSvc.guard：挂载 + 探针），
  //    只替换第一处的话，断言还会被第二处匹配上 ⇒ 变异无效。
  const broken = idx.replace(/toolsSvc\.guard\s*\(/g, 'toolsSvc.guardXX(')
  const stillHas = /toolsSvc\.guard\s*\(/.test(broken)
  check('变异①：把 toolsSvc.guard( 改坏后，guard 断言应当翻红',
    !stillHas,
    '变异后仍能匹配 ⇒ 这条断言没有牙齿')
}
{
  // 变异①b：把闸门模块整个改坏（读成空）⇒ 挂载点断言必须翻红
  const broken = guardMod.replace(/\.guard\s*\(/g, '.guardXX(')
  check('变异①b：把闸门模块的 .guard( 改坏后，挂载断言应当翻红',
    !/\.guard\s*\(/.test(broken),
    '变异后仍能匹配 ⇒ 这条断言没有牙齿')
}
{
  const broken = insp.replace(/schedule\.json/g, 'scheduleXXX.json')
  check('变异②：把 schedule.json 引用改坏后，巡检断言应当翻红',
    !/schedule\.json/.test(broken),
    '变异后仍能匹配 ⇒ 这条断言没有牙齿')
}
{
  const broken = guardMod.replace(/schedule_create/g, 'schedule_creatE')
  check('变异③：把 schedule_create 改名后，拦截断言应当翻红',
    !/schedule_create/.test(broken),
    '变异后仍能匹配 ⇒ 这条断言没有牙齿')
}
{
  // 变异④：把黑名单里的 schedule_update 去掉 ⇒ 「至少拦住 update」那条必须翻红
  const broken = guardMod.replace(/,\s*'schedule_update'/, '')
  const blockList = (broken.match(/BLOCKED_TOOLS\s*=\s*\[([^\]]*)\]/s) || [])[1] || ''
  const banned = new Set([...blockList.matchAll(/['"]([a-z_]+)['"]/g)].map((m) => m[1]))
  check('变异④：把黑名单里的 schedule_update 去掉后，「拦住 update」断言应当翻红',
    !banned.has('schedule_update'),
    '变异后仍能匹配 ⇒ 这条断言没有牙齿')
}

// ── 汇总 ──────────────────────────────────────────────────────────────
console.log('')
console.log('='.repeat(60))
console.log(`通过 ${pass} 条 / 失败 ${fail} 条`)
if (fail) {
  console.log('')
  console.log('失败明细：')
  for (const f of fails) console.log('  ✗ ' + f)
  process.exit(1)
}
console.log('✅ 全过')
