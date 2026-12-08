/**
 * 哨兵 · 「schedule_create 接哨兵」桥接层 · 单元自测（2026-10-24）
 *
 * ⛔ 这层要保证的事（boss 10-24 第 ③ 条）：
 *   「我们在创建的时候，就应该直接走『哨兵』的任务。」
 *   ⇒ AI 调 schedule_create 时，传进来的参数要被**正确翻译**成哨兵任务。
 *
 * ⚠️ 最危险的一种错：**静默改语义**。
 *   例如 AI 传 `every_seconds=3600`（每小时一次），
 *   如果我们"贴心地"改成「每天 1 点」⇒ 任务跑的时间全变了，而 AI 以为它建的是每小时一次。
 *   ⇒ 不支持的必须**明确报错**（这一条是本自测的重点）。
 *
 * ⚠️ 反向用例：不该拦的不能拦、该拦的必须拦（防漏 + 防误伤）。
 * ⚠️ 变异测试：证明尺子有牙齿。
 */

import { readFileSync } from 'node:fs'
import {
  planCreate, successText, normalizeHm,
  NATIVE_SELECTORS, SUPPORTED_SELECTORS, CREATE_PARAMETERS,
  CREATE_OUTPUT_SCHEMA, renderCreateResult,
} from '../plugin/sentinel_schedule_bridge.js'

let pass = 0
let fail = 0
const fails = []
function check(name, cond, detail) {
  if (cond) { pass++; return true }
  fail++
  fails.push(name + (detail ? ' -> ' + detail : ''))
  return false
}

// ── ① 时刻归一 ───────────────────────────────────────────────────────
console.log('[1] 时刻归一')
check("'09:00:00' -> '09:00'", normalizeHm('09:00:00') === '09:00', normalizeHm('09:00:00'))
check("'09:00' -> '09:00'", normalizeHm('09:00') === '09:00')
check("'23:59:59.123' -> '23:59'", normalizeHm('23:59:59.123') === '23:59', normalizeHm('23:59:59.123'))
check("'9:05' -> '09:05'", normalizeHm('9:05') === '09:05', normalizeHm('9:05'))
check("'24:00' 不合法", normalizeHm('24:00') === '', normalizeHm('24:00'))
check("'abc' 不合法", normalizeHm('abc') === '')
check("空 不合法", normalizeHm('') === '')

// ── ② daily 能接 ────────────────────────────────────────────────────
console.log('[2] daily 能接')
{
  const p = planCreate({
    title: '每日体检',
    prompt: '跑一次体检',
    daily: { time: '09:30:00', time_zone: 'Asia/Shanghai' },
  })
  check('daily -> 可建', p.ok === true, p.error)
  check('daily -> at=09:30', p.at === '09:30', p.at)
  check('daily -> mode=daily', p.mode === 'daily', p.mode)
  check('daily -> 保留标题', p.title === '每日体检', p.title)
  check('daily -> 保留提示词', p.prompt === '跑一次体检', p.prompt)
}

// ── ③ weekly 能接 ───────────────────────────────────────────────────
console.log('[3] weekly 能接')
{
  const p = planCreate({
    title: '每周五复盘',
    prompt: '做周复盘',
    weekly: { weekdays: [5], time: '20:00:00', time_zone: 'Asia/Shanghai' },
  })
  check('weekly -> 可建', p.ok === true, p.error)
  check('weekly -> at=20:00', p.at === '20:00', p.at)
  check('weekly -> mode=weekly', p.mode === 'weekly', p.mode)
  check('weekly -> weekdays=[5]', JSON.stringify(p.weekdays) === '[5]', JSON.stringify(p.weekdays))
}
{
  // 多天 + 乱序 + 重复 ⇒ 要归一
  const p = planCreate({
    title: '多天', prompt: 'x',
    weekly: { weekdays: [3, 1, 1, 7], time: '08:00:00', time_zone: 'Asia/Shanghai' },
  })
  check('weekly 多天归一（去重+排序）', JSON.stringify(p.weekdays) === '[1,3,7]', JSON.stringify(p.weekdays))
}
{
  const p = planCreate({
    title: '空星期', prompt: 'x',
    weekly: { weekdays: [], time: '08:00:00', time_zone: 'Asia/Shanghai' },
  })
  check('weekly 一天都没选 -> 拒绝', p.ok === false, JSON.stringify(p))
  check('weekly 空星期理由说清', /至少要选一天/.test(p.error || ''), p.error)
}

// ── ④ 不支持的必须明确报错（重点：不许静默改语义）──────────────────
console.log('[4] 不支持的时间条件必须明确报错')
for (const sel of ['after_seconds', 'every_seconds', 'at', 'cron']) {
  const args = { title: '测试', prompt: 'x' }
  args[sel] = sel === 'after_seconds' ? 420
    : sel === 'every_seconds' ? 3600
      : sel === 'at' ? { timestamp: '2026-10-30T01:20:00Z', time_zone: 'Asia/Shanghai' }
        : { expression: '0 9 * * *', time_zone: 'Asia/Shanghai' }
  const p = planCreate(args)
  check(sel + ' -> 拒绝', p.ok === false, JSON.stringify(p))
  check(sel + ' -> 理由说清不支持', /不支持/.test(p.error || ''), p.error)
  check(sel + ' -> 理由告诉它该用什么', /daily/.test(p.error || '') && /weekly/.test(p.error || ''), p.error)
}

// ── ⑤ 必填校验 ─────────────────────────────────────────────────────
console.log('[5] 必填校验')
check('没标题 -> 拒绝', planCreate({ prompt: 'x', daily: { time: '09:00' } }).ok === false)
check('没提示词 -> 拒绝', planCreate({ title: 'x', daily: { time: '09:00' } }).ok === false)
{
  const p = planCreate({ title: 'x', prompt: 'y' })
  check('一个时间条件都没给 -> 拒绝', p.ok === false, JSON.stringify(p))
}
{
  const p = planCreate({
    title: 'x', prompt: 'y',
    daily: { time: '09:00' }, weekly: { weekdays: [1], time: '10:00' },
  })
  check('给了两个时间条件 -> 拒绝（官方规则：正好一个）', p.ok === false, JSON.stringify(p))
}
{
  const p = planCreate({ title: 'x', prompt: 'y', daily: { time: '99:00' } })
  check('时刻不合法 -> 拒绝', p.ok === false, JSON.stringify(p))
}

// ── ⑥ 成功后回报是人话 ─────────────────────────────────────────────
console.log('[6] 成功回报')
{
  const p = planCreate({
    title: '每日体检', prompt: 'x',
    daily: { time: '09:30:00', time_zone: 'Asia/Shanghai' },
  })
  const s = successText(p, '每日体检')
  check('回报含任务名', s.includes('每日体检'), s)
  check('回报含时刻', s.includes('09:30'), s)
  check('回报说明落在哨兵里', /哨兵/.test(s), s)
  check('回报说清怎么查', /哨兵任务/.test(s), s)
}
{
  // ⚠️ 2026-10-24 22:3x 修：weekly 的回报原来写「每周 5 20:00」⇒ 看着像"每周 5 次"。
  //   ⇒ 必须是中文星期几（每周五 20:00）。
  const p = planCreate({
    title: '每周五复盘', prompt: 'x',
    weekly: { weekdays: [5], time: '20:00:00', time_zone: 'Asia/Shanghai' },
  })
  const s = successText(p, '每周五复盘')
  check('weekly 回报用中文星期几（每周五）', s.includes('每周五'), s)
  check('weekly 回报不含「每周 5」（那看着像 5 次）', !s.includes('每周 5'), s)
}
{
  // 多天也要是中文
  const p = planCreate({
    title: '多天', prompt: 'x',
    weekly: { weekdays: [1, 3, 5], time: '08:00:00', time_zone: 'Asia/Shanghai' },
  })
  const s = successText(p, '多天')
  check('weekly 多天回报是「周一、周三、周五」',
    s.includes('周一') && s.includes('周三') && s.includes('周五'), s)
}

// ── ⑦ 参数规格与官方一致（同名注册的前提）─────────────────────────
console.log('[7] 参数规格')
check('CREATE_PARAMETERS 有 title', !!CREATE_PARAMETERS.title)
check('CREATE_PARAMETERS 有 prompt', !!CREATE_PARAMETERS.prompt)
check('CREATE_PARAMETERS title 必填', CREATE_PARAMETERS.title.required === true)
check('CREATE_PARAMETERS prompt 必填', CREATE_PARAMETERS.prompt.required === true)
check('CREATE_PARAMETERS 含官方全部选择器',
  NATIVE_SELECTORS.every((k) => k in CREATE_PARAMETERS),
  NATIVE_SELECTORS.filter((k) => !(k in CREATE_PARAMETERS)).join(',') || '(全有)')
check('支持的选择器是 daily+weekly',
  JSON.stringify(SUPPORTED_SELECTORS) === '["daily","weekly"]',
  JSON.stringify(SUPPORTED_SELECTORS))

// ── ⑦之三：注册位置必须在 **agent 层**（2026-10-24 21:4x 实测栽过）──
// ⚠️ 病根（今天栽得最深的一个坑）：
//   官方工具注册在 **agent 层**；我最初注册在 **全局层** ⇒
//   DSH 的 `view(scope)` 规则是「agent 自己那层**最后覆盖**」⇒
//   **全局层的同名注册被 agent 层压住** ⇒
//   全局视图里看到哨兵那个、agent 视图里看到官方那个 ⇒
//   ⇒ 真执行时跑的是官方的 ⇒ **建到了原生定时器那边（漏网）**。
//   ⇒ 插件源码必须**往 agent.ctx 上注册**（不是 ctx.tools）。
console.log('[7c] 注册位置：必须在 agent 层')
{
  const idxSrc = readFileSync(
    new URL('../plugin/index.js', import.meta.url), 'utf8')
  // 找桥接层注册那一段
  const at = idxSrc.indexOf('registerBridgeOn')
  check('插件里有 registerBridgeOn（往某个 ctx 上注册的函数）', at >= 0)
  const seg = at >= 0 ? idxSrc.slice(at, at + 2600) : ''
  // ⚠️⚠️ 2026-11-06 13:0x **判据升级**（别再扫 2600 字符窗口）：
  //   **旧判据哪错了**：`seg` 是从 `registerBridgeOn` **函数定义起点**往后切 2600 字符，
  //   找 `agent.ctx` / `a.ctx` 字面量。函数体里写的是 `targetCtx`（形参），
  //   真正的 agent ctx 在**调用点**（`registerBridgeOn(a.ctx, a)`）⇒
  //   调用点在 2600 字符窗口**之外** ⇒ 断言必然红。
  //   **这不是代码错了，是判据用「文本窗口」代替了「注册位置」这件事本身**（假阴性）。
  //   **新判据**：直接查**调用点**传进去的第一个参数是不是 agent 的 ctx
  //   （`a.ctx` / `agent.ctx`），以及**反向**确认没有走全局 `ctx.tools`。
  //   这才是「注册落在 agent 层」的真实表达，改写实现也不会误判。
  const callSites = [...idxSrc.matchAll(/registerBridgeOn\s*\(\s*([^,)]+)/g)].map((m) => m[1].trim())
  check('注册走的是 agent.ctx（不是全局 ctx.tools）',
    callSites.length > 0 && callSites.every((a) => /(^|\.)ctx$/.test(a) && /(^a\.ctx$|^agent\.ctx$)/.test(a)),
    '调用点传的 ctx 不是 agent 的：' + JSON.stringify(callSites))
  check('监听了 agent/created（新 agent 也要注册）',
    /agent\/created/.test(idxSrc),
    '没找到 agent/created 监听')
  check('bridgeToolDefinition 定义了 schedule_create',
    /name:\s*'schedule_create'/.test(idxSrc))
  // ⚠️ 2026-11-06 13:0x 加：**cwd 取法必须走正解**（别再退回 meta.cwd / _cwd 两条死路）。
  //   死路一：`meta.cwd` —— agent ctx 上根本没有 meta 字段（DSH 会报 "without inject"）。
  //   死路二：工具定义上挂 `_cwd` —— DSH 的 register 只保留白名单字段，自造键当场被丢。
  check('cwd 取法不是 meta.cwd（agent ctx 上没有这个字段）',
    !/\.meta\.cwd|meta\?\.cwd/.test(seg),
    '又用了 meta.cwd ⇒ 永远取不到')
  check('cwd 取法不是工具定义上的 _cwd（register 会丢掉自造键）',
    !/_cwd\s*:/.test(seg),
    '又挂了 _cwd ⇒ register 会丢掉 ⇒ 恒为 undefined')
  check('cwd 取法走 session.header.cwd 或工作区反查',
    /session\.header\.cwd|header\.cwd/.test(idxSrc) || /workspaceRegistry/.test(idxSrc),
    '没找到正解：session.header.cwd / workspaceRegistry 反查')
  // ⛔ 反向断言：**不能**只注册到全局 ctx.tools（那正是今天的坑）
  const globalReg = idxSrc.match(/ctx\.tools\.register\s*\(\s*\{[\s\S]{0,200}?name:\s*'schedule_create'/)
  check('没有把 schedule_create 直接注册到全局 ctx.tools',
    !globalReg,
    '又出现全局注册了 ⇒ 会被 agent 层压住 ⇒ 漏网')
}

// ── ⑦之二：输出 schema 必须符合 DSH 的规则（2026-10-24 20:1x 栽过的坑）──
// ⚠️ 病根：第一次写 `{ type: 'json' }` ⇒ DSH 的注册器直接拒收：
//   「unsupported JSON schema: schema.type must be one of
//     object/array/string/number/integer/boolean/null」
//   ⇒ 注册失败 ⇒ 覆盖没生效 ⇒ **要等boss重启才发现**。
//   ⇒ 把 DSH 的规则抄成断言，让这类错**在自测里就红**，不用重启。
console.log('[7b] 输出 schema 契约（DSH 的硬规矩）')
{
  const SCHEMA_TYPES = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']
  const CONSTRAINT_KEYWORDS = new Set([
    'type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const',
  ])
  const ANNOTATION_KEYWORDS = new Set(['description', 'title', 'default', 'examples'])

  check('输出 schema 存在', !!CREATE_OUTPUT_SCHEMA)
  check('输出 schema 根 type = object（json 会被 DSH 拒收）',
    CREATE_OUTPUT_SCHEMA.type === 'object', CREATE_OUTPUT_SCHEMA.type)
  check('输出 schema 根 type 在 DSH 允许的类型里',
    SCHEMA_TYPES.includes(CREATE_OUTPUT_SCHEMA.type), CREATE_OUTPUT_SCHEMA.type)
  check('输出 schema 没用 oneOf（那要求至少两个分支）',
    !('oneOf' in CREATE_OUTPUT_SCHEMA))

  if ('additionalProperties' in CREATE_OUTPUT_SCHEMA) {
    check('根 additionalProperties 是布尔',
      typeof CREATE_OUTPUT_SCHEMA.additionalProperties === 'boolean',
      typeof CREATE_OUTPUT_SCHEMA.additionalProperties)
  }
  if ('required' in CREATE_OUTPUT_SCHEMA) {
    check('根 required 是字符串数组',
      Array.isArray(CREATE_OUTPUT_SCHEMA.required)
      && CREATE_OUTPUT_SCHEMA.required.every((x) => typeof x === 'string'),
      JSON.stringify(CREATE_OUTPUT_SCHEMA.required))
  }

  const props = CREATE_OUTPUT_SCHEMA.properties || {}
  for (const [pname, pdef] of Object.entries(props)) {
    for (const key of Object.keys(pdef || {})) {
      const ok = CONSTRAINT_KEYWORDS.has(key) || ANNOTATION_KEYWORDS.has(key)
      check('property「' + pname + '」的键「' + key + '」是 DSH 允许的', ok, key)
    }
    if ('type' in (pdef || {})) {
      check('property「' + pname + '」的 type 合法',
        SCHEMA_TYPES.includes(pdef.type), pdef.type)
    }
    if ('required' in (pdef || {})) {
      check('property「' + pname + '」的 required 是布尔（官方同款写法）',
        typeof pdef.required === 'boolean', typeof pdef.required)
    }
    if ('description' in (pdef || {})) {
      check('property「' + pname + '」的 description 是字符串',
        typeof pdef.description === 'string', typeof pdef.description)
    }
  }
  const r = renderCreateResult({ ok: true, text: '建好了' })
  check('renderCreateResult 返回文本块', Array.isArray(r) && r.length > 0 && r[0].type === 'text')
  check('renderCreateResult 带上了正文', String(r[0].text).includes('建好了'), JSON.stringify(r))
  const r2 = renderCreateResult({ ok: false, error: '不支持' })
  check('renderCreateResult 错误也变成人话', String(r2[0].text).includes('不支持'), JSON.stringify(r2))
}

// ── ⑧ 变异测试：证明尺子有牙齿 ────────────────────────────────────
console.log('[8] 变异测试')
{
  // 变异①：把「不支持的时间条件」改成「默默当成 daily 处理」
  //   ⇒ 断言「该翻红」这条**必须翻红**（说明尺子抓得住这个错）
  const broken = (args) => {
    if (args && args.every_seconds) {
      return { ok: true, mode: 'daily', at: '01:00', weekdays: [], title: args.title, prompt: args.prompt }
    }
    return planCreate(args)
  }
  const real = planCreate({ title: 'x', prompt: 'y', every_seconds: 3600 })
  const mut = broken({ title: 'x', prompt: 'y', every_seconds: 3600 })
  check('变异①：「默默当 daily」与「真实现」结论不同 ⇒ 尺子抓得住',
    (real.ok === false) !== (mut.ok === false),
    '真实现 ok=' + real.ok + ' ／ 变异后 ok=' + mut.ok + ' ⇒ 两者相同 ⇒ 断言没牙齿')
}
{
  // 变异②：把「weekly 归一（去重+排序）」改成「原样保留」
  const args = {
    title: '多天', prompt: 'x',
    weekly: { weekdays: [3, 1, 1, 7], time: '08:00:00', time_zone: 'Asia/Shanghai' },
  }
  const real = planCreate(args)
  const mut = { ...real, weekdays: args.weekly.weekdays }   // 变异：不归一
  check('变异②：「不归一」与「真实现」结论不同 ⇒ 尺子抓得住',
    JSON.stringify(real.weekdays) !== JSON.stringify(mut.weekdays),
    '真实现=' + JSON.stringify(real.weekdays) + ' ／ 变异后=' + JSON.stringify(mut.weekdays))
}
{
  // 变异③：把「时刻归一」改成「原样返回」
  const real = normalizeHm('09:00:00')
  const mut = String('09:00:00').trim()
  check('变异③：「时刻不归一」与「真实现」结论不同 ⇒ 尺子抓得住',
    real !== mut,
    '真实现=' + real + ' ／ 变异后=' + mut)
}
{
  // 变异④：把「两个时间条件」当成合法（不检查唯一性）
  const real = planCreate({
    title: 'x', prompt: 'y',
    daily: { time: '09:00' }, weekly: { weekdays: [1], time: '10:00' },
  })
  const mut = { ok: true, mode: 'daily', at: '09:00' }   // 变异：不检查唯一性
  check('变异④：「不检查唯一性」与「真实现」结论不同 ⇒ 尺子抓得住',
    (real.ok === false) !== (mut.ok === false),
    '真实现 ok=' + real.ok + ' ／ 变异后 ok=' + mut.ok)
}

// ── 汇总 ─────────────────────────────────────────────────────────────
console.log('')
console.log('='.repeat(60))
console.log('通过 ' + pass + ' 条 / 失败 ' + fail + ' 条')
if (fail) {
  console.log('')
  for (const f of fails) console.log('  x ' + f)
  process.exit(1)
}
console.log('OK - all passed')
