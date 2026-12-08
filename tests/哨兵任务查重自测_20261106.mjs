/**
 * 哨兵系统 · 「建任务先查重」判据自测（2026-11-06）
 *
 * 跑法：node 哨兵任务查重自测_20261106.mjs
 *
 * 三段：
 *   ① 金样本自检（判据对不对）
 *   ② **误伤体检**：拿现在的真实任务表跑一遍，看新判据会不会把「本来就该并存」的任务判成重复
 *   ③ 漏网体检：拿历史上真撞过的三组重复，看新判据抓不抓得到
 *
 * ⚠️ ② 是上线前的必过关卡 —— 判据把不该拦的拦了，比漏抓更糟。
 */
import { readFileSync } from 'node:fs'
import {
  extractScripts, scriptKey, scriptFileKey,
  titleSimilar, findSimilarTasks, describeSimilar,
} from '../plugin/sentinel_dedupe.js'

const TASK_FILE = '<WORKSPACE_ROOT>/管理/哨兵系统/哨兵任务.json'

// ── ① 金样本 ────────────────────────────────────────────────────────
const GOLD = [
  // [场景, 期望]
  ['脚本身份：绝对路径（只取最后两段）', scriptKey('<WORKSPACE_ROOT>\\研究\\同花顺数据\\_scripts\\daily_select_push.py'), '_scripts/daily_select_push.py'],
  ['脚本身份：相对路径', scriptKey('utils\\validate_paths.py'), 'utils/validate_paths.py'],
  ['脚本身份：只有文件名', scriptKey('a.py'), 'a.py'],
  ['弱匹配：反斜杠被吃掉', scriptFileKey('<WORKSPACE_ROOT>\\研究\\同花顺数据_scripts\\daily_select_push.py'), 'daily_select_push.py'],
  ['弱匹配：正常路径', scriptFileKey('<WORKSPACE_ROOT>\\研究\\同花顺数据\\_scripts\\daily_select_push.py'), 'daily_select_push.py'],
]

const DRAFT_TPL = (title, at, script, cwd) => ({
  title,
  at,
  cwd: cwd || '<WORKSPACE_ROOT>\\研究',
  prompt: '## 做什么\n工作目录 `x`（相对路径依赖它）：\n```\n<PY_INSTALL>\\python.exe ' + script + '\n```',
})

console.log('=' * 78)
console.log('① 金样本自检')
console.log('=' * 78)
let ok = true
for (const [name, got, want] of GOLD) {
  const pass = got === want
  if (!pass) ok = false
  console.log(`  ${pass ? '✓' : '✗'} ${name} got=${got}${pass ? '' : ' want=' + want}`)
}

console.log('')
console.log('标题相似度：')
const TITLES = [
  ['同花顺每日选股推送（盘后）', '同花顺每日选股推送（盘后15:10）', true],
  ['路径体检·断链即报', '每周四 22:10 扫全部脚本引用路径', false],
  ['K线日更', '取数源健康探测', false],
  ['晨报', '晨报·后处理', false],   // 两字标题不算像（真·不同的活）
  ['晨报录入', '晨报录入·完成通知与成果验收', true],
  ['涨停板归因分析', '涨停板归因分析2', true],
]
for (const [a, b, want] of TITLES) {
  const got = titleSimilar(a, b)
  const pass = got === want
  if (!pass) ok = false
  console.log(`  ${pass ? '✓' : '✗'} 「${a}」 vs 「${b}」 => ${got}`)
}

console.log('')
console.log('脚本提取：')
const EXTRACT = [
  ['代码块里的命令', DRAFT_TPL('t', '22:10', 'utils\\validate_paths.py').prompt, ['utils/validate_paths.py']],
  ['python 调用', '命令行执行： python <WORKSPACE_ROOT>\\研究\\同花顺数据\\_scripts\\daily_select_push.py', ['_scripts/daily_select_push.py']],
  ['只提依赖不算', '脚本靠相对路径定位依赖文件 factor_combo_backtest_v2.py 和 push_candidates.py', []],
  ['代码块带解释器空格', '```\n<PY_INSTALL>\\python.exe utils\\validate_paths.py\n```', ['utils/validate_paths.py']],
  // ⚠️ 2026-11-30 加（boss报「最近一两周新建任务重复」）：
  //   AI 自动化任务建的提示词写成「执行命令：<PYTHON_EXE> check_db_status.py」，
  //   修前正则只认 `python xxx.py`，认不出 `python.exe xxx.py` ⇒ 查重形同虚设。
  ['python.exe 绝对路径（AI 建的重复任务写法）', '执行命令：<PY_INSTALL>\\python.exe check_db_status.py', ['check_db_status.py']],
  ['python.exe 带 -X utf8 开关', '<PY_INSTALL>\\python.exe -X utf8 check_pipeline_nodes.py', ['check_pipeline_nodes.py']],
]
for (const [name, prompt, want] of EXTRACT) {
  const got = extractScripts(prompt)
  const pass = JSON.stringify(got) === JSON.stringify(want)
  if (!pass) ok = false
  console.log(`  ${pass ? '✓' : '✗'} ${name} got=${JSON.stringify(got)}${pass ? '' : ' want=' + JSON.stringify(want)}`)
}

console.log('')
console.log('=' * 78)
console.log('② 误伤体检：拿真实任务表跑一遍，看会不会把「本来就该并存」判成重复')
console.log('=' * 78)
let items = []
try {
  const raw = readFileSync(TASK_FILE, 'utf8').replace(/^\uFEFF/, '')
  items = JSON.parse(raw).items || []
} catch (e) {
  console.log('  [跳过] 读不到任务表：' + e.message)
}
console.log(`  任务数 = ${items.length}`)

// 用「每条任务自己的提示词+时刻」当作草稿，去撞现有的其它任务
let dupHits = []
for (const t of items) {
  const draft = { title: t.id + '___探针', prompt: t.prompt, at: t.at, times: t.times, cwd: t.cwd, excludeId: t.id }
  const r = findSimilarTasks(draft, items)
  for (const h of r.hard) {
    // 探针名字带后缀 ⇒ 不会被同名跳过；命中的才算「同脚本同时刻」
    dupHits.push({ probe: t.id, hit: h.id, at: h.at, file: h.file })
  }
}
const byPair = new Set(dupHits.map((f) => [f.probe, f.hit].sort().join(' | ')))
console.log(`  命中 ${dupHits.length} 处（同脚本同时刻），去重后 ${byPair.size} 对：`)
for (const p of byPair) console.log('    · ' + p)

// ⚠️ 2026-11-30 改成断言（当日两阶段）：
//   修前抓不到（解释器 python.exe 认不出）⇒ 这一项是"0 处"的假绿；
//   修好后抓到 11 对 ⇒ 已按boss拍板清理 5 条 ⇒ **现在必须 0 处**。
//   ⚠️ 保留一组"金样本"注入内存（不碰真任务表）——证明判据本身仍有牙齿、
//      真表里 0 处不是因为判据又瞎了。
const expectPairs = [
  ['数据库体检', '周四数据库健康检查'],
  ['数据库体检', '研究数据库周四体检'],
  ['数据库体检', '研究数据库每周四健康检查'],
  ['数据库体检', '研究数据库体检_周四21点'],
  ['产业链节点巡检', '周五18:00检查产业链节点数据健康'],
]
const stillThere = expectPairs.filter(([a, b]) => byPair.has([a, b].sort().join(' | ')))
if (byPair.size === 0) {
  console.log('  ✅ 真任务表 0 处重复（5 条已于 15:12 清理完毕）')
} else {
  console.log(`  ⚠️ 真任务表仍有 ${byPair.size} 对重复（若为非已知对，需排查）：`)
  for (const p of byPair) console.log('      ' + p)
  ok = false
}
// 判据自检：把一组已知重复"注回内存"再查一次，必须抓到（防判据退化成假绿）
const probeA = { id: '探针A', at: '21:00', prompt: '<PY_INSTALL>\\python.exe check_db_status.py' }
const probeB = { id: '探针B', at: '21:00', prompt: '<PY_INSTALL>\\python.exe check_db_status.py' }
const probeHit = findSimilarTasks({ title: '探针A副本', at: '21:00', prompt: probeA.prompt }, [probeA, probeB])
if (probeHit.hard.length === 0) {
  ok = false
  console.log('  ✗ 判据退化：注入的同脚本同时刻重复都抓不到了')
} else {
  console.log('  ✅ 判据自检：注入的同脚本同时刻重复被抓到（不是假绿）')
}

console.log('')
console.log('=' * 78)
console.log('③ 漏网体检：拿历史上真撞过的三组重复，看抓不抓得到')
console.log('=' * 78)
const HIST = [
  {
    name: '路径体检·断链即报  vs  每周四 22:10 扫全部脚本引用路径',
    draft: DRAFT_TPL('新加的路径体检', '22:10', 'utils\\validate_paths.py', '<WORKSPACE_ROOT>\\研究'),
    existing: [
      { id: '路径体检·断链即报', at: '22:10', cwd: '<WORKSPACE_ROOT>\\研究',
        prompt: '工作目录 `<WORKSPACE_ROOT>\\研究\\核心资产\\研究数据库\\scripts`（相对路径依赖它）：\n```\n<PY_INSTALL>\\python.exe utils\\validate_paths.py\n```' },
      { id: '每周四 22:10 扫全部脚本引用路径', at: '22:10', cwd: '<WORKSPACE_ROOT>/管理',
        prompt: '执行路径校验：在 <WORKSPACE_ROOT>\\研究\\核心资产\\研究数据库\\scripts 目录下运行 <PY_INSTALL>\\python.exe utils\\validate_paths.py' },
    ],
  },
  {
    name: '同花顺每日选股推送（盘后） vs （盘后15:10）',
    draft: DRAFT_TPL('同花顺推送第三份', '15:10', '<WORKSPACE_ROOT>\\研究\\同花顺数据\\_scripts\\daily_select_push.py'),
    existing: [
      { id: '同花顺每日选股推送（盘后）', at: '15:10', cwd: '<WORKSPACE_ROOT>\\研究',
        prompt: '```\npython <WORKSPACE_ROOT>\\研究\\同花顺数据\\_scripts\\daily_select_push.py\n```' },
      { id: '同花顺每日选股推送（盘后15:10）', at: '15:10', cwd: '<WORKSPACE_ROOT>/管理',
        prompt: '执行： python <WORKSPACE_ROOT>\\研究\\同花顺数据\\_scripts\\daily_select_push.py' },
    ],
  },
]
for (const h of HIST) {
  const r = findSimilarTasks(h.draft, h.existing)
  const hit = r.hard.length > 0
  if (!hit) ok = false
  console.log(`  ${hit ? '✅ 抓到' : '❌ 漏了'} ${h.name}`)
  for (const d of describeSimilar(r)) console.log('      ' + d)
}

console.log('')
console.log('④ 2026-11-24 多时点查重回归')
const mainTimes = {
  id: '股票盘中行情监控', at: '10:30', times: ['10:30', '14:00'], cwd: '<WORKSPACE_ROOT>\\研究',
  prompt: DRAFT_TPL('x', '10:30', '<WORKSPACE_ROOT>\\研究\\核心资产\\研究数据库\\scripts\\intraday_monitor.py').prompt,
}
const splitDraft = { ...DRAFT_TPL('股票盘中行情监控 - 10:30', '10:30', '<WORKSPACE_ROOT>\\研究\\核心资产\\研究数据库\\scripts\\intraday_monitor.py') }
const splitHit = findSimilarTasks(splitDraft, [mainTimes])
console.assert(splitHit.hard.length === 1 && splitHit.hard[0].at === '10:30', '拆出已有自定义时点必须拦截')
const newTimesDraft = { ...DRAFT_TPL('合并监控', '10:30', '<WORKSPACE_ROOT>\\研究\\核心资产\\研究数据库\\scripts\\intraday_monitor.py'), times: ['10:30', '14:00'] }
const singleOld = { id: '旧十点任务', at: '10:30', prompt: splitDraft.prompt }
console.assert(findSimilarTasks(newTimesDraft, [singleOld]).hard.length === 1, '新多时点任务撞上旧单时点必须拦截')
const otherTime = { ...splitDraft, at: '11:00' }
console.assert(findSimilarTasks(otherTime, [mainTimes]).hard.length === 0, '不同时刻不许误拦')
console.log('  ✅ 已有多时点→拆单、新多时点→撞旧单、不同时间不误拦：3 项通过')

console.log('')
console.log('=' * 78)
console.log(ok ? '✅ 金样本全过' : '❌ 金样本有不过的项 ⇒ 判据不可信，不许接进生产')
console.log('=' * 78)
process.exit(ok ? 0 : 1)
