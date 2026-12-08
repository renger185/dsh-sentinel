/**
 * 哨兵系统 · 「schedule_create 接哨兵」桥接层 · 2026-10-24
 *
 * ⛔ boss 10-24 的原话（这是本文件的全部理由）：
 *   「我们之前让你把自动化任务从官方插件接到我们自己默认的『哨兵』里面。
 *     你不要再走之前的方案去修改官方文件了……
 *     所以，你应该想另外一条路：**我们在创建的时候，就应该直接走『哨兵』的任务**，
 *     而不是想着去修改官方的。」
 *
 * ── 这份代码做什么 ────────────────────────────────────────────────
 *   **不修改官方任何文件**（app.asar 一个字节不动）。
 *   而是在**哨兵插件自己这层**注册一个同名工具 `schedule_create`，
 *   让 AI 调用「建定时器」这个动作时，**实际建出来的是哨兵任务**。
 *
 *   ⇒ 效果：AI 照旧调 `schedule_create`（不用改它的调用习惯），
 *     但建出来的东西**落在哨兵任务表里** ⇒ 有记录、能巡检、跑没跑成看得到。
 *
 * ── 为什么「同名注册」能行（查 DSH 源码查实的，不是猜）─────────────
 *   DSH 的工具注册表规则（`dsh-tools/lib/index.js`）：
 *     · **同一层**注册同名 ⇒ 抛错（`tool "xxx" is already registered`）
 *     · **不同层**注册同名 ⇒ **后注册的覆盖先注册的**（`inherited.set(name, definition)`）
 *     · 文档原话：「Scoped tools shadow globals」
 *   ⇒ 关键：官方 `tool-schedule` 插件注册在「schedule 服务解析后」的那层；
 *     哨兵插件用 `ctx.inject(['schedule'], ...)` 拿到的是**同一个 scope**，
 *     但哨兵插件的 `apply` 在**自己的 fiber** 里 ⇒ 是**不同层** ⇒ 可以覆盖。
 *
 *   ⚠️ **风险与兜底**：如果实际覆盖失败（同名冲突抛错），
 *     **不能拖垮插件** ⇒ 挂不上就退化成「guard 拦截」（见 sentinel_route_guard.js），
 *     两条路都能保证「新建任务走哨兵」。
 *
 * ── 参数怎么翻译（AI 的调用习惯一个字不用改）──────────────────────
 *   | AI 传的 | 哨兵侧落点 |
 *   |---|---|
 *   | `title` | 任务名 |
 *   | `prompt` | 提示词（哨兵任务的正文） |
 *   | `daily.time`（"09:00:00"） | `at`（"09:00"） |
 *   | `weekly.weekdays` + `weekly.time` | `mode=weekly` + `weekdays` + `at` |
 *   | `at.timestamp` + `at.time_zone` | `mode=once` + `onDate=YYYY-MM-DD` + `at=HH:mm` |
 *   | `every_seconds` | ⚠️ **不支持** → 明确报错（哨兵最小间隔 5 分钟，语义不同） |
 *   | `after_seconds` | ⚠️ **不支持** → 明确报错（哨兵没有「N 秒后」这档） |
 *   | `cron` | ⚠️ **不支持** → 明确报错 |
 *
 *   ⛔ **不支持的就明确报错，不静默改语义** ——
 *     静默把 `every_seconds=3600` 改成「每天 1 点」＝任务跑的时间全变了，
 *     而 AI 以为它建的是「每小时一次」⇒ 这种"贴心的翻译"最危险。
 */

/** DSH 官方 schedule_create 支持的时间选择器（用于判「能不能接」） */
export const NATIVE_SELECTORS = ['after_seconds', 'at', 'every_seconds', 'daily', 'weekly', 'cron']

/**
 * 哨兵能接的时间选择器（含 once 对应 at）。
 *
 * ⚠️ 2026-12-02 加两个（boss报「所有任务定义时间频率出问题」的直接原因之一）：
 *   · `monthly`      —— 「每月哪几天」（可多天，如 1 号和 15 号）
 *   · `every_n_days` —— 「每隔 N 天跑一次」
 *   修前这两条路**根本没有入口**：桥接层只收 daily / weekly / at
 *   ⇒ boss在对话里让 AI 建「每月 1 号和 15 号」「每 3 天」的任务，
 *     AI 只能报「哨兵不支持这种触发方式」，或者退化成「每天」——
 *     而「每天」是**语义都变了**，比报错更危险。
 */
export const SUPPORTED_SELECTORS = ['daily', 'weekly', 'at', 'monthly', 'every_n_days']

/**
 * 判「给了几个时间条件」时要数到的全集。
 *
 * ⚠️ 2026-12-02 踩到并修：原来这里数的是 NATIVE_SELECTORS（官方那 6 个）。
 *   新增的 monthly / every_n_days **不在里面** ⇒ 一眼看过去"一个时间条件都没给"
 *   ⇒ 直接报「要正好给一个时间条件（可用：daily / weekly）」，
 *   明明参数是对的却被挡回去。（自测当场抓到，见 _selftest_bridge_20261202.mjs）
 */
export const ALL_SELECTORS = [...NATIVE_SELECTORS, 'monthly', 'every_n_days']

/**
 * DSH 官方 schedule_create 的**输出 schema**（同名注册时必须匹配）。
 *
 * ⚠️⚠️ 2026-10-24 20:3x：**栽了两次才找对的**（两次都要等boss重启才发现）。
 *   ① 20:1x：写 `{ type: 'json' }` ⇒ DSH 拒收：
 *      「schema.type must be one of object/array/string/number/integer/boolean/null」
 *      ⇒ 根因：**根必须是 object**（输出是 object-rooted）。
 *   ② 20:2x：根改成 object 了，但 property 里写 `required: true` ⇒ DSH 又拒收：
 *      「schema.properties.ok.required is not supported on type "boolean"」
 *      ⇒ 根因：**`required` 只能用数组形式放在对象根上**（`required: ["ok"]`），
 *        property 内部**不能**写 `required`（官方 `oneOf` 分支里的写法有别的语境，不能照抄）。
 *
 *   ⇒ **教训**：DSH 的 schema 子集很窄（type/oneOf/properties/required/additionalProperties/
 *      items/enum/const ＋ 注解），光看官方写法容易照抄错位。
 *      **必须拿 DSH 自己的校验器验**（脚本见 `哨兵系统\tests\哨兵DSHschema校验器_20261024.mjs`）。
 */
export const CREATE_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['ok'],
  properties: {
    ok: { type: 'boolean', description: '任务建成没有。' },
    text: { type: 'string', description: '建好了/没建成的说明（人话）。' },
    error: { type: 'string', description: '没建成的原因（人话，说明该改用什么）。' },
    taskId: { type: 'string', description: '建出来的哨兵任务名。' },
  },
}

/**
 * 把返回值渲染成人看的文本（DSH 的 output.render 契约）。
 * @param {Object} value 工具返回值
 * @returns {Array} 文本块
 */
export function renderCreateResult(value) {
  const v = value || {}
  const lines = []
  if (typeof v.text === 'string' && v.text) lines.push(v.text)
  else if (typeof v.error === 'string' && v.error) lines.push('没建成：' + v.error)
  else lines.push(JSON.stringify(v))
  return [{ type: 'text', text: lines.join('\n') }]
}

/**
 * DSH 官方 schedule_create 的参数规格。
 *
 * ⚠️ 2026-11-08 20:50 改成**标准 JSON Schema**（原先是 DSH 的「扁平 + 每项 required:true」旧写法）。
 *   **为什么必须改**：哨兵插件注册工具时**没有走 defineTool**，而是直接
 *   `ctx.tools.register({ parameters })` ⇒ DSH 不会把旧写法编译成标准 JSON Schema，
 *   而是**原样**塞进请求的 tools 里。智谱对工具参数做严格校验，看到旧写法整条请求
 *   回 400 `{"code":"1210","message":"API 调用参数有误"}`（2026-11-08 实测复现：
 *   33 个工具原样发 → 1210；去掉本工具 → 200；本工具换成标准写法 → 200）。
 *   MiniMax 不较真，所以以前只有智谱挂。
 *   标准写法：外层 `type:'object'` + `properties` + `required: [...]`（字符串数组）。
 */
export const CREATE_PARAMETERS = {
  type: 'object',
  properties: {
    prompt: {
      type: 'string',
      description: 'Reminder content to present when the target becomes due.',
    },
    title: {
      type: 'string',
      description: 'Concise task name in the user\'s language, at most 120 characters.',
    },
    after_seconds: {
      type: 'number',
      description: 'Delay in whole seconds.',
    },
    every_seconds: {
      type: 'number',
      description: 'Fixed-rate interval in whole seconds.',
    },
    daily: {
      type: 'object',
      additionalProperties: false,
      description: 'Every day at a local time.',
      properties: {
        time: { type: 'string', description: 'HH:mm:ss with optional fractional digits.' },
        time_zone: { type: 'string', description: 'UTC or IANA Area/Location.' },
      },
      required: ['time', 'time_zone'],
    },
    weekly: {
      type: 'object',
      additionalProperties: false,
      description: 'On the given weekdays at a local time.',
      properties: {
        time: { type: 'string', description: 'HH:mm:ss with optional 1-3 fractional digits, for example 09:00:00.' },
        time_zone: { type: 'string', description: 'UTC or IANA Area/Location, for example Asia/Shanghai.' },
        weekdays: {
          type: 'array',
          description: 'ISO weekdays, Monday 1 through Sunday 7, without repetitions.',
          items: { type: 'integer' },
        },
      },
      required: ['time', 'time_zone', 'weekdays'],
    },
    at: {
      type: 'object',
      additionalProperties: false,
      description: 'One specific moment.',
      properties: {
        timestamp: { type: 'string', description: 'RFC 3339 timestamp.' },
        time_zone: { type: 'string', description: 'UTC or IANA Area/Location.' },
      },
      required: ['timestamp', 'time_zone'],
    },
    cron: {
      type: 'object',
      additionalProperties: false,
      description: 'Cron expression with a timezone.',
      properties: {
        expression: { type: 'string', description: 'Cron expression.' },
        time_zone: { type: 'string', description: 'UTC or IANA Area/Location.' },
      },
      required: ['expression', 'time_zone'],
    },
    // ⚠️ 2026-12-02 加：按月选日（可多天）
    monthly: {
      type: 'object',
      additionalProperties: false,
      description: '每月哪一天（可多天）跑，例如每月 1 号和 15 号。',
      properties: {
        time: { type: 'string', description: 'HH:mm:ss 或 HH:mm' },
        time_zone: { type: 'string', description: 'Asia/Shanghai' },
        days: {
          type: 'array',
          description: '每个月哪几号跑（1-31），可多天，例如 [1, 15]。',
          items: { type: 'integer' },
        },
        months: {
          type: 'array',
          description: '限定哪几个月（1-12），可多选；不填 = 每个月都算。',
          items: { type: 'integer' },
        },
        year: { type: 'string', description: '选填。填 4 位年份 = 只跑那一年（一次性）；不填 = 每年都跑。' },
      },
      required: ['time', 'time_zone', 'days'],
    },
    // ⚠️ 2026-12-02 加：每隔 N 天
    every_n_days: {
      type: 'object',
      additionalProperties: false,
      description: '每隔 N 天跑一次（1-365），例如每 3 天、每 10 天。',
      properties: {
        time: { type: 'string', description: 'HH:mm:ss 或 HH:mm' },
        time_zone: { type: 'string', description: 'Asia/Shanghai' },
        days: { type: 'integer', description: 'N：每隔几天（1-365）。' },
        start_date: { type: 'string', description: '算起那天 yyyy-MM-dd；不填 = 今天。' },
      },
      required: ['time', 'time_zone', 'days'],
    },
  },
  required: ['prompt', 'title'],
}

/**
 * 把 'HH:mm:ss' / 'HH:mm' 归一成哨兵要的 'HH:mm'。
 * @param {string} s
 * @returns {string} 'HH:mm'；不对就是空串
 */
export function normalizeHm(s) {
  const m = String(s == null ? '' : s).trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?/)
  if (!m) return ''
  const h = Number(m[1])
  const mi = Number(m[2])
  if (!(h >= 0 && h <= 23) || !(mi >= 0 && mi <= 59)) return ''
  return String(h).padStart(2, '0') + ':' + String(mi).padStart(2, '0')
}

/**
 * 判定：这份参数能不能翻译成哨兵任务。
 *
 * @param {Object} args AI 传来的 schedule_create 参数
 * @param {string} [cwd] 调用会话的工作目录（从 agent.ctx.meta.cwd 传入）
 * @returns {{ok: boolean, error?: string, mode?: string, at?: string, weekdays?: number[], cwd?: string}}
 */
export function planCreate(args, cwd) {
  const a = args || {}
  // 标题 + 提示词必填（跟官方一样）
  const title = String(a.title || '').trim()
  const prompt = String(a.prompt || '').trim()
  if (!title) return { ok: false, error: '任务名不能空' }
  if (!prompt) return { ok: false, error: '提示词不能空' }

  // 官方规则：正好一个时间选择器
  const used = ALL_SELECTORS.filter((k) => a[k] !== undefined && a[k] !== null)
  if (used.length !== 1) {
    return {
      ok: false,
      error: '要正好给一个时间条件（可用：daily / weekly / monthly / every_n_days / at）。',
    }
  }
  const sel = used[0]
  if (SUPPORTED_SELECTORS.indexOf(sel) < 0) {
    const how = {
      after_seconds: '「N 秒后跑一次」',
      every_seconds: '「每隔 N 秒/分钟跑一次」',
      cron: '「cron 表达式」',
    }[sel] || ('「' + sel + '」')
    return {
      ok: false,
      error: '哨兵任务不支持' + how + '这种触发方式（哨兵支持：「每天几点」daily、「每周哪几天几点」weekly、'
        + '「指定某天一次性」at、「每月哪几天」monthly（可多天）、「每隔 N 天」every_n_days）。'
        + '改成 daily / weekly / monthly / every_n_days / at 其中一个再调一次。',
    }
  }

  const callerCwd = cwd || process.cwd()

  if (sel === 'daily') {
    const at = normalizeHm(a.daily && a.daily.time)
    if (!at) return { ok: false, error: 'daily.time 的时刻格式不对，要 HH:mm' }
    return { ok: true, mode: 'daily', at, weekdays: [], title, prompt, cwd: callerCwd }
  }

  if (sel === 'weekly') {
    const at = normalizeHm(a.weekly && a.weekly.time)
    if (!at) return { ok: false, error: 'weekly.time 的时刻格式不对，要 HH:mm' }
    const raw = Array.isArray(a.weekly.weekdays) ? a.weekly.weekdays : []
    const ws = Array.from(new Set(raw.map((x) => Number(x)).filter((x) => x >= 1 && x <= 7))).sort()
    if (!ws.length) {
      return { ok: false, error: 'weekly.weekdays 至少要选一天（一天都不选 = 永远不会跑）' }
    }
    return { ok: true, mode: 'weekly', at, weekdays: ws, title, prompt, cwd: callerCwd }
  }

  // at -> once + onDate
  if (sel === 'at') {
    const ts = String(a.at && a.at.timestamp || '').trim()
    const tz = String(a.at && a.at.time_zone || 'Asia/Shanghai').trim()
    if (!ts) return { ok: false, error: 'at.timestamp 不能为空（RFC 3339，如 2026-11-19T14:30:00+08:00）' }
    // 解析出日期与时刻
    const m = ts.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/)
    if (!m) return { ok: false, error: 'at.timestamp 格式不对，要 RFC 3339（如 2026-11-19T14:30:00+08:00）' }
    const onDate = m[1]
    const atTime = m[2]
    // 校验时区一致（只做简单提示，不强行转）
    if (tz !== 'Asia/Shanghai' && tz !== 'UTC') {
      // 允许但提示
    }
    return { ok: true, mode: 'once', at: atTime, onDate, title, prompt, cwd: callerCwd }
  }

  // ⚠️ 2026-12-02 加：monthly（每月哪几天，可多天）
  if (sel === 'monthly') {
    const at = normalizeHm(a.monthly && a.monthly.time)
    if (!at) return { ok: false, error: 'monthly.time 的时刻格式不对，要 HH:mm' }
    const rawD = Array.isArray(a.monthly && a.monthly.days) ? a.monthly.days : []
    const days = Array.from(new Set(rawD.map((x) => Number(x)).filter((x) => x >= 1 && x <= 31))).sort((x, y) => x - y)
    if (!days.length) {
      return { ok: false, error: 'monthly.days 至少要给一天（1-31）。要「每月 1 号和 15 号」就传 [1,15]。' }
    }
    const rawM = Array.isArray(a.monthly && a.monthly.months) ? a.monthly.months : []
    const months = Array.from(new Set(rawM.map((x) => Number(x)).filter((x) => x >= 1 && x <= 12))).sort((x, y) => x - y)
    if (rawM.length && !months.length) {
      return { ok: false, error: 'monthly.months 只能填 1-12' }
    }
    const yrRaw = String((a.monthly && a.monthly.year) || '').trim()
    if (yrRaw && !/^\d{4}$/.test(yrRaw)) {
      return { ok: false, error: 'monthly.year 要 4 位年份（如 2026），不填就是每年都跑' }
    }
    return {
      ok: true, mode: 'monthly', at, months, monthDays: days, year: yrRaw,
      title, prompt, cwd: callerCwd,
    }
  }

  // ⚠️ 2026-12-02 加：every_n_days（每隔 N 天）
  if (sel === 'every_n_days') {
    const at = normalizeHm(a.every_n_days && a.every_n_days.time)
    if (!at) return { ok: false, error: 'every_n_days.time 的时刻格式不对，要 HH:mm' }
    const n = Number(a.every_n_days && a.every_n_days.days)
    if (!Number.isInteger(n) || n < 1 || n > 365) {
      return { ok: false, error: 'every_n_days.days 要填 1-365 的整数（每隔几天）' }
    }
    // 算起日：不填就用今天（并在回报里写明，别让boss以为它一直是"从今天滚动"）
    const p2 = (x) => String(x).padStart(2, '0')
    const now = new Date()
    const todayStamp = now.getFullYear() + '-' + p2(now.getMonth() + 1) + '-' + p2(now.getDate())
    const startRaw = String((a.every_n_days && a.every_n_days.start_date) || '').trim()
    const anchorDate = startRaw || todayStamp
    if (!/^\d{4}-\d{2}-\d{2}$/.test(anchorDate)) {
      return { ok: false, error: 'every_n_days.start_date 格式不对，要 yyyy-MM-dd' }
    }
    return {
      ok: true, mode: 'everyndays', at, everyDays: n,
      anchorDate, anchorDefaulted: !startRaw,
      title, prompt, cwd: callerCwd,
    }
  }
}

/** 星期几 → 中文（回报里显示用；跟界面、Python 端同源） */
const WEEKDAY_NAMES = {
  1: '周一', 2: '周二', 3: '周三', 4: '周四', 5: '周五', 6: '周六', 7: '周日',
}

/** 建任务成功后回报给 AI 的话（人话，告诉它落在哪了、怎么查） */
export function successText(plan, taskId) {
  const lines = []
  lines.push('已建成哨兵任务：' + plan.title)
  lines.push('任务名：' + taskId)
  if (plan.mode === 'weekly') {
    // ⚠️ 2026-10-24 22:3x 修：原来写「每周 5 20:00」⇒ 看着像"每周 5 次"。
    //   ⇒ 改成中文星期几（每周五 20:00）。
    const names = plan.weekdays.map((n) => WEEKDAY_NAMES[n] || String(n)).join('、')
    lines.push('触发：每周 ' + names + ' ' + plan.at)
  } else if (plan.mode === 'monthly') {
    const ds = Array.isArray(plan.monthDays) ? plan.monthDays : []
    const ms = Array.isArray(plan.months) ? plan.months : []
    lines.push('触发：' + (ms.length ? ms.join('、') + ' 月的 ' + ds.join('、') + ' 号'
      : '每月的 ' + ds.join('、') + ' 号')
      + ' ' + plan.at
      + (plan.year ? '（只跑 ' + plan.year + ' 年）' : '（每年都跑）'))
  } else if (plan.mode === 'everyndays') {
    lines.push('触发：从 ' + plan.anchorDate + ' 算起，每 ' + plan.everyDays + ' 天一次，' + plan.at
      + (plan.anchorDefaulted ? '（算起日默认今天——要改请说一声）' : ''))
  } else if (plan.mode === 'once') {
    lines.push('触发：一次性 ' + plan.onDate + ' ' + plan.at)
  } else {
    lines.push('触发：每天 ' + plan.at)
  }
  // ⚠️ 2026-11-06：把「可能跟已有的任务撞车」也说出来（软相似不拦，但要让人知道）
  const sim = (plan && plan.similar) || []
  if (sim.length) {
    lines.push('⚠️ 注意：跟已有的这几条任务名字很像，建之前最好确认不是同一件事：'
      + sim.join('、'))
  }
  lines.push('这条任务落在哨兵系统里 ⇒ 跑没跑成、成没成功、错在哪，都能查得到'
    + '（DSH 原生那套定时器不记这些）。')
  lines.push('想看它：在哨兵插件的「哨兵任务」页；想手动跑：那条任务详情里的「跑一次」。')
  return lines.join('\n')
}
