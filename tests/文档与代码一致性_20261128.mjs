/**
 * 文档与代码一致性校验：`技术文档_AI自动化任务流程_20261128.md` ⇄ `ai_auto.js`
 *
 * 为什么要有：2026-11-28 写这份流程文档时，差点照抄注释里的「九类禁区」，
 *   而代码 FORBIDDEN 里实际只有 7 条正则。文档一旦跟代码脱节，比没有文档更坏
 *   —— 后面接手的人按文档改，会把错的当对的。
 *
 * 校验两件事：
 *   ① **数字类**：文档写的默认值 / 阈值，必须能在代码里找到对应字面量
 *   ② **枚举类**：文档列出的禁区条数，必须等于代码数组的实际长度
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\文档与代码一致性_20261128.mjs"
 * 退出码 0 = 一致；非 0 = 有一条对不上（会打印是哪条）
 */
import { readFileSync } from 'node:fs'

const DOC = '<WORKSPACE_ROOT>/管理/哨兵系统/plugin/技术文档_AI自动化任务流程_20261128.md'
const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统/plugin/ai_auto.js'

const doc = readFileSync(DOC, 'utf8')
const src = readFileSync(SRC, 'utf8')

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('✅ ' + name) }
  else { fail++; console.error('❌ ' + name + (extra ? '  —— ' + extra : '')) }
}

// ── ① 数字类：文档里写的每个默认值，代码里必须有同样的字面量 ──
const numeric = [
  ['scanMinutes 默认 30', 'scanMinutes: 30', '扫描周期 30 分钟'],
  ['batchSize 默认 1', 'batchSize: 1', '每轮 1 条'],
  ['sessionHours 默认 4', 'sessionHours: 4', '会话周期 4 小时'],
  ['repeatHours 默认 24', 'repeatHours: 24', '重跑间隔 24 小时'],
  ['execTimeoutMinutes 默认 15', 'execTimeoutMinutes: 15', '单轮超时 15 分钟'],
]
for (const [name, lit, human] of numeric) {
  ok('代码里有 ' + name, src.includes(lit), '找不到字面量 ' + lit)
  ok('文档里提到 ' + human, new RegExp(human.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(doc) || doc.includes(human),
    '文档里没写「' + human + '」')
}

// ── ② 体检有效期必须是扫描周期（boss 11-28 23:16 口径） ──
{
  const m = src.match(/HEALTH_FRESH_MS\s*=\s*(\d+)\s*\*\s*60\s*\*\s*1000/)
  const mins = m ? Number(m[1]) : NaN
  const scan = Number((src.match(/scanMinutes:\s*(\d+)/) || [])[1])
  ok('体检窗口 = 30 分钟（代码真值）', mins === 30, '实际 ' + mins)
  ok('体检窗口刚好等于一个扫描周期', mins === scan, '窗口 ' + mins + ' vs 周期 ' + scan)
  ok('文档写明窗口=扫描周期', doc.includes('也是体检有效期') || doc.includes('正好等于你的扫描周期'), '')
  ok('文档里不残留旧值 90 分钟的说法',
    !/窗口收到 \*\*90|90 分钟足够/.test(doc) && !doc.includes('有效期 90 分钟'), '')
}

// ── ③ 禁区条数：文档不许写「九类」当结论，必须跟数组长度一致 ──
{
  const match = src.match(/const FORBIDDEN = \[([\s\S]*?)\n\]/)
  const body = match ? match[1] : ''
  const count = (body.match(/\{\s*re:/g) || []).length
  ok('能数出禁区条数', count > 0, '正则数组解析失败')
  ok('文档写的条数 = 代码实际条数（' + count + ' 条）',
    doc.includes(count + ' 条正则') || doc.includes('**' + count + ' 条**'), '文档没写「' + count + ' 条正则」')
  // 「九类」只许出现在"解释为什么叫历史叫法"的段落里，不许当结论用
  const asConclusion = /命中九类禁区|九类禁区永不动/.test(doc)
  ok('文档没有把「九类」当结论用（与实际 ' + count + ' 条不符）', !asConclusion,
    '仍把九类当结论')
}

// ── ④ 关键机制名：文档提到的函数/文件必须真实存在 ──
const mustExist = [
  ['modelChainList', src],
  ['runOneSession', src],
  ['continueSession', src],
  ['findRescueTargets', src],
  ['NO_HEALTHY_MODEL', src],
  ['isArchived', readFileSync('<WORKSPACE_ROOT>/管理/哨兵系统/plugin/_429接力.js', 'utf8')],
]
for (const [name, hay] of mustExist) {
  ok('文档提到的机制「' + name + '」真实存在', hay.includes(name), '')
  ok('文档里解释了这个机制「' + name + '」', doc.includes(name), '')
}

// ── ⑤ 黑名单语义必须写清楚（这是 11-28 踩过的坑，不许文档含糊） ──
ok('文档写明用"黑名单"语义（只剔 badIds）', doc.includes('黑名单语义') && doc.includes('badIds'), '')
ok('文档写明"不许用白名单语义"的原因', doc.includes('白名单') && doc.includes('静默剔除'), '')

// ── ⑥ 文档总纲里写的「技术文档 N 份」必须等于磁盘实际份数 ──
//   （11-28 新增这份后，总纲还写着 6 份 —— 属于"文档自己过时"，一并机器校验）
{
  const fs = await import('node:fs')
  const dir = '<WORKSPACE_ROOT>/管理/哨兵系统/plugin'
  const real = fs.readdirSync(dir).filter((f) => f.startsWith('技术文档_') && f.endsWith('.md')).length
  const summary = fs.readFileSync(dir + '/文档总纲.md', 'utf8')
  ok('总纲里的技术文档份数 = 磁盘实际（' + real + ' 份）',
    summary.includes(real + ' 份'), '总纲写的跟实际 ' + real + ' 份对不上')
  ok('总纲里点名了这份 AI 自动化流程文档',
    summary.includes('技术文档_AI自动化任务流程_20261128.md'), '总纲没登记这份新文档')
  ok('总纲里登记了 ai_auto.js', summary.includes('ai_auto.js'), '总纲没登记 AI 自动化模块')
}

// ── ⑦ 文档里写的"体检耗时范围"必须与历史实测分布相符（不许凭印象写） ──
//   11-29 00:1x 实测发现：文档原写"2-3 分钟"，而历史 32 次最短 31 秒 / 最长 303 秒。
{
  const fs = await import('node:fs')
  const logPath = '<WORKSPACE_ROOT>/管理/哨兵系统/logs/AI自动化任务.jsonl'
  const lines = fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean)
  const secs = []
  for (const l of lines) {
    try {
      const o = JSON.parse(l)
      if (o.type === 'model-refresh' && Number.isFinite(o.elapsedMs)) secs.push(o.elapsedMs / 1000)
    } catch { /* 坏行跳过 */ }
  }
  if (secs.length >= 10) {
    const max = Math.round(Math.max(...secs))
    ok('文档的体检耗时上限覆盖真实最大值（实测最长 ' + max + ' 秒）',
      doc.includes('303 秒') || doc.includes(max + ' 秒') || new RegExp('最长(约)?\\s*' + Math.ceil(max / 60) + '\\s*分钟').test(doc),
      '文档写的上限跟实测 ' + max + ' 秒 对不上')
    ok('文档不再写死"2-3 分钟"这种偏短的旧说法', !doc.includes('2-3 分钟'), '仍写着 2-3 分钟')
  } else {
    console.log('⚠️  体检历史不足 10 次，跳过耗时校验')
  }
}

// ── ⑧ 跨时区提醒必须在文档里（体检写本地时间、审计有些行写 UTC，差 8 小时） ──
ok('文档写明体检时间戳与审计 UTC 差 8 小时这件事',
  doc.includes('差 8 小时') || doc.includes('UTC'), '跨午夜时容易误判成时钟错')

// ── ⑨「执行记录」功能：文档写了、代码有、接口挂了（2026-11-29 加） ──
{
  const fs = await import('node:fs')
  const cli = fs.readFileSync('<WORKSPACE_ROOT>/管理/哨兵系统/plugin/client.js', 'utf8')
  const idx = fs.readFileSync('<WORKSPACE_ROOT>/管理/哨兵系统/plugin/index.js', 'utf8')

  ok('代码里有 history 函数', src.includes('function history('), '')
  ok('history 挂进了导出（界面才调得到）', /history,\s*\n/.test(src) || src.includes('history,'), '')
  ok('接口 /api/sentinel/ai-auto/history 已注册', idx.includes('/api/sentinel/ai-auto/history'), '')
  ok('前端有「执行记录」按钮', cli.includes('执行记录'), '')
  ok('前端会去调 history 接口', cli.includes('/ai-auto/history'), '')
  ok('文档写了「执行记录」这一节', doc.includes('执行记录') && doc.includes('8.2'), '')
  ok('文档写明了句子生成规则（四种情况）',
    doc.includes('没干活') && doc.includes('都失败') && doc.includes('做完'), '')
  ok('文档记了"跳过模型不许冒充主因"这个坑',
    doc.includes('跳过') && /答非所问|不当主因/.test(doc), '')
}

// ── ⑩「不许重复开工」：四条改动必须文档与代码同时存在（2026-11-29 加） ──
{
  ok('代码里有同类合并（mergePerSession）', src.includes('mergePerSession'), '')
  ok('代码里有组轮转（lastGroupKey）', src.includes('lastGroupKey'), '')
  ok('代码里有 exec-group 审计', src.includes("audit('exec-group'"), '')
  ok('代码里有续做前缀（接着上一次继续做）', src.includes('接着上一次继续做'), '')
  ok('代码里复用钥匙不是只看 workspace（有 type: 分支）',
    src.includes("'type:' + String(todo._type") || src.includes("('type:' +"), '')
  // 只在"可执行代码"里禁，注释里引用旧写法是允许的（便于后人看懂改了什么）
  {
    const noComments = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ')
    ok('第 4 阶段不再放大条数（可执行代码里没有 cfg.batchSize + 2）',
      !noComments.includes('cfg.batchSize + 2'), '注释里留着旧写法是允许的')
  }
  ok('没工作区不再一律扔 review（保留 hasWorkspace 逻辑）', src.includes('hasWorkspace'), '')

  ok('文档写了 8.3 节「不许重复开工」', doc.includes('8.3') && doc.includes('不许重复开工'), '')
  ok('文档记了三组实测数字（6 个/12 次/72%）',
    doc.includes('24 秒') && doc.includes('12 次') && doc.includes('72%'), '')
  ok('文档写了"没工作区但类型已授权可执行"这个修正',
    doc.includes('没工作区但类型已授权'), '')
  ok('文档事件表里有 exec-group', doc.includes('exec-group'), '')

  // 8.4 类型名别混日期（2026-11-29 13:5x 实机抓出）
  ok('代码里类型名归一化会去掉日期（YYYY-MM-DD）',
    src.includes('\\d{4}-\\d{1,2}-\\d{1,2}'), '')
  ok('文档写了 8.4 节「类型名不许混日期」',
    doc.includes('8.4') && doc.includes('类型名不许混日期'), '')
  ok('文档写明了这个 bug 的现场（晨报 2026-11-25 vs 晨报）',
    doc.includes('晨报 2026-11-25'), '')

  // 8.5 晨报拆分（2026-11-29 14:0x）
  ok('文档写了 8.5 节「晨报不许碰」', doc.includes('8.5') && doc.includes('晨报不允许碰'), '')
  ok('文档写明序号要写在方括号外面（否则类型算错）',
    doc.includes('[待研究] 1/8'), '')
  ok('文档写明原晨报仍不可自动执行', doc.includes('晨报不允许碰'), '')
  ok('白名单里有「待研究」类型', (() => {
    const fs2 = JSON.parse(readFileSync('<WORKSPACE_ROOT>/管理/哨兵系统/AI自动化白名单.json', 'utf8'))
    return fs2.some((x) => String(x.todoType || '') === '待研究' && x.enabled === true)
  })(), '')

  // 8.6 不许反复救同一个坑（2026-11-29 16:1x，boss拍板 1+2+3）
  {
    const fsr = await import('node:fs')
    const RESCUE = fsr.readFileSync('<WORKSPACE_ROOT>/管理/哨兵系统/plugin/_429接力.js', 'utf8')
    ok('代码里有账本落盘（saveBookNow / loadBook）',
      RESCUE.includes('function saveBookNow') && RESCUE.includes('function loadBook'), '')
    ok('账本文件名是 自动复活账本.json', RESCUE.includes('自动复活账本.json'), '')
    ok('代码里读账本落盘了（install 时 loadBook）', /loadBook\(\)/.test(RESCUE), '')
    ok('代码里记账后标脏了（markBookDirty 至少两处）',
      (RESCUE.match(/markBookDirty\(\)/g) || []).length >= 2, '')
    ok('代码里读了 error.code（lastEndCode）', RESCUE.includes('lastEndCode'), '')
    ok('代码里读了 error.message（lastEndMsg）', RESCUE.includes('lastEndMsg'), '')
    ok('判据层有 judgeAccountFault', src.includes('judgeAccountFault') || RESCUE.includes('judgeAccountFault'), '')
    ok('账户故障记了 skip-account-fault 审计', RESCUE.includes('skip-account-fault'), '')

    ok('文档写了 8.6 节', doc.includes('8.6') && doc.includes('不许反复救同一个坑'), '')
    ok('文档写明了"429 要分两种（要注册 vs 临时忙）"',
      doc.includes('要注册') && (doc.includes('temporarily busy') || doc.includes('临时忙')), '')
    ok('文档记了旧格式钥匙兼容这一处',
      doc.includes('旧格式兼容') || doc.includes('ws:管理'), '')
  }

  // 8.7 灯不再"过期"：实时对账（A）+ 跨天补漏（D）（2026-11-29 23:1x）
  {
    const fsr2 = await import('node:fs')
    const SRC2 = fsr2.readFileSync('<WORKSPACE_ROOT>/管理/哨兵系统/plugin/index.js', 'utf8')
    const REC = fsr2.readFileSync('<WORKSPACE_ROOT>/管理/哨兵系统/plugin/realtime_reconcile.js', 'utf8')

    ok('代码里有实时对账模块 realtime_reconcile.js', REC.includes('createReconciler'), '')
    ok('对账结论会落盘（实时对账结论.json）', REC.includes('实时对账结论.json'), '')
    ok('对账走子进程（spawn）', REC.includes('spawn('), '')
    ok('对账有超时保护（RUN_TIMEOUT_MS）', /RUN_TIMEOUT_MS\s*=/.test(REC), '')
    ok('软过期仍可用（SOFT_STALE_MS 只标 stale 不判死）',
      /SOFT_STALE_MS\s*=/.test(REC) && REC.includes('stale: age > SOFT_STALE_MS'), '')
    ok('index.js 里过期分支用了实时结论', /if \(reconSum\) \{/.test(SRC2), '')
    ok('index.js 里起了后台对账循环', /reconciler\.start\(/.test(SRC2), '')
    ok('跨天补漏函数在（isMissedBeforeToday）', /function isMissedBeforeToday/.test(SRC2), '')
    ok('早上 6 点门槛在（EARLY_CATCHUP_MIN）', /EARLY_CATCHUP_MIN\s*=\s*6\s*\*\s*60/.test(SRC2), '')
    ok('新模块在 files 清单里', (() => {
      const pk = JSON.parse(fsr2.readFileSync('<WORKSPACE_ROOT>/管理/哨兵系统/plugin/package.json', 'utf8'))
      return (pk.files || []).includes('realtime_reconcile.js')
    })(), '')

    ok('文档写了 8.7 节', doc.includes('8.7') && doc.includes('灯不再"过期"'), '')
    ok('文档写明"插件只做到半常驻"', doc.includes('半常驻'), '')
    ok('文档写明软过期仍可用这条取舍', doc.includes('带时间戳的真实结论'), '')
    ok('文档写明三环叠加（漏一晚灰一天）', doc.includes('漏一晚灰一天'), '')
  }

  // 8.8 判活要看产物（2026-11-29 23:3x）
  {
    const fsr3 = await import('node:fs')
    const SRC3 = fsr3.readFileSync('<WORKSPACE_ROOT>/管理/哨兵系统/plugin/index.js', 'utf8')

    ok('代码里有产物校验函数 checkExpectedOutputs',
      /function checkExpectedOutputs/.test(SRC3), '')
    ok('「工具跑过」那条路里真的调了产物校验',
      /if \(usedTool\) \{[\s\S]{0,900}checkExpectedOutputs\(t\)/.test(SRC3), '')
    ok('产物没过时会抛错（推翻算成功）',
      /_out\.checked > 0 && !_out\.ok[\s\S]{0,600}throw new Error/.test(SRC3), '')
    ok('没留下"只读工具"那条错误方向的代码',
      !/onlyReadTools/.test(SRC3), '')

    // 巡检任务真的配上了产物判据
    const TASKS = JSON.parse(fsr3.readFileSync('<WORKSPACE_ROOT>/管理/哨兵系统/哨兵任务.json', 'utf8'))
    const patrol = (TASKS.items || []).find((x) => String(x.id) === '哨兵系统·每日巡检')
    ok('「哨兵系统·每日巡检」配上了 expectFiles',
      !!(patrol && Array.isArray(patrol.expectFiles) && patrol.expectFiles.length >= 2),
      JSON.stringify(patrol && patrol.expectFiles))
    ok('产物路径带 哨兵系统/ 前缀（否则永远找不到）',
      !!(patrol && (patrol.expectFiles || []).every((e) => String(e.path || e).startsWith('哨兵系统/'))),
      '')

    ok('文档写了 8.8 节', doc.includes('8.8') && doc.includes('判活要看产物'), '')
    ok('文档写明"工具跑过不等于活干成了"',
      doc.includes('工具跑过') && doc.includes('不等于'), '')
    ok('文档如实记了我走错的"只读工具"那段', doc.includes('只读工具'), '')
  }
}

console.log('\n通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
