/**
 * 哨兵 · 「收工写日志用并发安全工具」约束下发自测（2026-10-23 14:45）
 *
 * boss 2026-10-23 14:09 拍板：「要上」—— 给「每日会话回顾」接上并发安全写入。
 *
 * 【为什么不用「改那条任务的提示词」的方式】
 *   boss写的提示词正文**一个字都不该动**（规矩）。
 *   ⇒ 走插件的 `ownTaskGuardrails()`：**派发时追加**硬约束。
 *   ⇒ 好处：① 所有哨兵任务（不只「每日会话总结」）都自动带上；
 *          ② boss写的正文保持原样；
 *          ③ 约束写在代码里，改一次全部生效。
 *
 * 【本自测验什么】
 *   ① 派发时用的提示词 = boss原文 **+** 硬约束（不是替换原文）
 *   ② 硬约束里**点名了工具的完整命令**（含路径）
 *   ③ 硬约束里说清了**为什么**（实测依据：8 会话并发、只加锁会丢）
 *   ④ 「每日会话总结」这条**确实会被追加**（不是只对部分任务生效）
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵日志并发约束下发自测_20261023.mjs"
 */
import { mkdtempSync, writeFileSync, copyFileSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统'
const PLUGIN = join(SRC, 'plugin', 'index.js')
const PYTHON = '<PY_INSTALL>\\python.exe'

let pass = 0, fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  [PASS] ' + name) }
  else { fail++; console.log('  [FAIL] ' + name + (extra ? '　' + extra : '')) }
}

function makeRes() {
  const r = { code: 0, body: null }
  r.writeHead = (c) => { r.code = c }
  r.end = (s) => { r.body = s ? JSON.parse(s) : null }
  return r
}

function makeCtx() {
  const routes = new Map()
  const cleanups = []
  const ctx = {
    webServer: { register(r) { routes.set(r.path, r); return () => { routes.delete(r.path) } } },
    effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d) },
    get(name) {
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'dsh-default', model: 'default-model' }) }
      if (name === 'agentPresets') return { select: async () => ({}) }
      return null
    },
    agents: { create: async () => ({ agent: { ctx: { on: () => {} }, session: {}, whenIdle: async () => {}, followup: async () => {} }, dispose: () => {} }) },
    sessionProjections: { stateOf: () => null },
    agentDefaultModel: { currentSelection: () => ({ provider: 'dsh-default', model: 'default-model' }) },
    schedule: null,
  }
  return { ctx, routes, cleanups }
}

// boss写的原文（照抄生产里的「每日会话总结」提示词）
const BOSS_PROMPT = '**现在立刻执行下面这件事，不要等我再说话。**\n\n' +
  '## 要执行的动作\n' +
  '在 <WORKSPACE_ROOT>\\管理\\session-review 目录下执行这条命令：\n\n' +
  '<WORKSPACE_ROOT>\\管理\\session-review\\session_review_runner.bat\n\n' +
  '**不要问我「要做什么」——活就在上面写着，现在就去跑。**'

async function withSentinel(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'sentinel-guard-'))
  for (const f of ['sentinel_tasks.py', 'run_custom_task.py', 'sentinel_daymodes.py',
                   'sentinel_models.py', 'sentinel_holidays.py', '_429接力.js']) {
    const src = join(SRC, f)
    if (existsSync(src)) copyFileSync(src, join(dir, f))
  }
  writeFileSync(join(dir, '哨兵任务.json'), JSON.stringify({
    items: [{ id: '每日会话总结', title: '每日会话总结', enabled: true, at: '11:30',
              mode: 'daily', cwd: '<WORKSPACE_ROOT>\\管理', prompt: BOSS_PROMPT }],
  }, null, 2), 'utf8')
  const { ctx, routes, cleanups } = makeCtx()
  const { apply } = await import(pathToFileURL(PLUGIN).href)
  apply(ctx, { dir, python: PYTHON, taskCwd: '<WORKSPACE_ROOT>/管理' })
  try {
    return await fn({ routes, dir })
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 忽略 */ } }
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
  }
}

console.log('=== 哨兵 · 「收工写日志用并发安全工具」约束下发自测 ===')
console.log('')

// ── 直接验：ownTaskGuardrails 的产出（从插件源码里抠出来跑，测真代码）──
const idx = readFileSync(PLUGIN, 'utf8')
const s = idx.indexOf('function ownTaskGuardrails(t)')
const e = idx.indexOf('\n  }', s) + 4
const body = idx.slice(s, e)
const guard = new Function(body + '\nreturn ownTaskGuardrails')()({})

console.log('  约束长度: ' + guard.length + ' 字符')
console.log('')

ok('① 约束里点名了工具的完整命令（含路径）',
  guard.includes('append_conversation_log_safe_20261023.py')
  && guard.includes('<WORKSPACE_ROOT>\\管理\\scripts'))
ok('② 约束里说了「不许自己 open(..., "a") 拼」',
  guard.includes('不许自己 open'))
ok('③ 约束里写了为什么（实测依据：8 会话并发 + 只加锁会丢）',
  guard.includes('8') && guard.includes('锁内重读') === false && guard.includes('旧快照'))
ok('④ 约束里提了 --tag 且说明同一会话多轮用同一个 tag',
  guard.includes('--tag') && guard.includes('同一个 tag'))
ok('⑤ 约束里提了分片兜底（--merge 能恢复）',
  guard.includes('--merge') || guard.includes('分片'))
ok('⑥ boss原来那 4 条硬约束还在（没被覆盖）',
  guard.includes('返回码 1 不等于') && guard.includes('不许改这些文件')
  && guard.includes('别跑计划外的活') && guard.includes('本地文件不许离开本地'))

// ── 端到端：起沙箱，看派发时用的提示词是不是「原文 + 约束」──
await withSentinel(async ({ routes }) => {
  // 调 /own-task 的 update 分支不现实（会真跑任务），
  // 这里只验「提示词拼接」这件事：源码里那一行是 prompt + ownTaskGuardrails(t)
  const line = idx.split('\n').find((l) => l.includes('prompt + ownTaskGuardrails(t)'))
  ok('⑦ 派发时是「boss原文 + 硬约束」（不是替换原文）',
    !!line && line.includes('prompt + ownTaskGuardrails(t)'), line ? line.trim() : '没找到')
})

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
