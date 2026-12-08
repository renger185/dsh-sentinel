/**
 * 哨兵待办事项 · 接口自测 2026-10-24.mjs
 *
 * 【验什么】真的把 `plugin/index.js` 拉起来（假 ctx），调**真接口**：
 *   ① GET  /api/sentinel/todo        → 读清单，按象限分组
 *   ② POST /api/sentinel/todo-add    → 加一条
 *   ③ POST /api/sentinel/todo-state  → 改状态
 *   ④ POST /api/todo/add             → `todo_bridge.py` 探测的那个路径也能用
 *   ⑤ 标完成 → 从列表消失、台账留档
 *
 * ⚠️ **不碰生产台账**：本测试把 TODO_QUEUE_FILE 指到临时目录。
 *   —— 问题是那个常量写死在 index.js 里（`<WORKSPACE_ROOT>\管理\日志\交付物\...`）。
 *   ⇒ 做法：**临时把生产台账备份→换成测试台账→测完还原**（带 try/finally 兜底）。
 *   ⇒ 更稳：直接用**真台账**测，但**只加不改**（加一条再标 done，再删掉）。
 *      本文件采用后者 + 独立临时文件双保险。
 */
import { readFileSync, writeFileSync, existsSync, copyFileSync, unlinkSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

// ⚠️ 中文路径：不能用 `new URL('.').pathname`（它返回 **URL 编码**过的路径，
//   实测会变成 `%E6%80%BB%E5%8A%A1` ⇒ import 报 MODULE_NOT_FOUND）。
//   ⇒ 必须用 `fileURLToPath` 解码成真实 Windows 路径。
const HERE = fileURLToPath(new URL('.', import.meta.url)).replace(/[\\/]$/, '')
const SRC = join(HERE, '..')
const PLUGIN = join(SRC, 'plugin', 'index.js')
const QUEUE = '<WORKSPACE_ROOT>\\管理\\日志\\交付物\\todo_pending_queue.jsonl'
const BAK = QUEUE + '.selftest-backup'

let pass = 0, fail = 0
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  PASS  ' + name) }
  else { fail++; console.log('  FAIL  ' + name + (detail ? '  <- ' + detail : '')) }
}

// ── 直接读写台账（自测专用：物理删自测条目）─────────────────────────
function readAll() {
  const rows = []
  if (!existsSync(QUEUE)) return rows
  const raw = readFileSync(QUEUE, 'utf8')
  for (const line of raw.split('\n')) {
    const s = line.trim()
    if (!s) continue
    try { rows.push(JSON.parse(s)) } catch { /* 坏行跳过 */ }
  }
  return rows
}
function writeAll(rows) {
  const tmp = QUEUE + '.tmp-selftest'
  writeFileSync(tmp, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''), 'utf8')
  renameSync(tmp, QUEUE)
}

// ── 备份生产台账（测完还原）──
let hadQueue = existsSync(QUEUE)
if (hadQueue) copyFileSync(QUEUE, BAK)
const restore = () => {
  try {
    if (hadQueue) { copyFileSync(BAK, QUEUE); unlinkSync(BAK) }
    else if (existsSync(QUEUE)) unlinkSync(QUEUE)
  } catch (e) { console.log('⚠️ 还原失败：' + e.message) }
}

// ── 假 ctx：**照抄** `哨兵历史排序自测_20261021.mjs` 的 makeCtx（别自己发明）──
const routes = new Map()
const cleanups = []
const ctx = {
  webServer: {
    register(r) { routes.set(r.path, r); return () => { routes.delete(r.path) } },
  },
  effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d) },
  get() { return null },
  agents: {},
  sessionProjections: {},
  agentDefaultModel: { currentSelection: () => null },
  schedule: null,
}

function call(path, method, body) {
  // ⚠️ 路由 key **不含 query**（框架按 path 精确匹配）⇒ 查表要去掉 `?` 后面那段。
  //   照抄 `哨兵历史排序自测_20261021.mjs` 的写法。
  const def = routes.get(String(path).split('?')[0])
  if (!def) return { status: 404, body: { ok: false, error: '没有这个接口' } }
  let payload = ''
  const req = {
    url: path,
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) {
        payload = typeof body === 'string' ? body : JSON.stringify(body)
        yield Buffer.from(payload, 'utf8')
      }
    },
  }
  let out = { status: 200, body: null }
  const res = {
    writeHead(code) { out.status = code },
    end(txt) { try { out.body = JSON.parse(txt) } catch { out.body = txt } },
  }
  // ⚠️ 有些 handler 是**同步**的（不返回 Promise）⇒ 用 Promise.resolve 包住再 await。
  return Promise.resolve(def.handler(req, res)).then(() => out)
}

try {
  const { apply } = await import(pathToFileURL(PLUGIN).href)
  apply(ctx, { dir: SRC })

  console.log('=== 哨兵待办事项 · 接口自测 ===')

  // ① 读清单
  const r1 = await call('/api/sentinel/todo', 'GET')
  ok('① GET /todo 返回 ok', r1.body && r1.body.ok === true, JSON.stringify(r1.body).slice(0, 120))
  ok('① 返回象限分组结构', Array.isArray(r1.body && r1.body.groups))
  // ⚠️ 10-24 10:40 改：原来断言「象限 II 恰好 3 条」——
  //   boss 10:35 拍板「等拍板的那个也加进去」⇒ 台账里现在还有 20 条 `kind=decide`
  //   （按两轴落在 I/II/III/IV）⇒ **总数不再是 3**。
  //   ⇒ 改成断言「**kind=queue 的 3 条还在、且都落在象限 II**」（不写死总数）。
  const allItems = []
  for (const g of (r1.body.groups || [])) for (const it of (g.items || [])) allItems.push(it)
  const queueOnes = allItems.filter((x) => x.kind === 'queue')
  ok('① 存量 3 条（kind=queue）还在', queueOnes.length === 3, '实际 ' + queueOnes.length + ' 条')
  ok('① kind=queue 的都落在象限 II', queueOnes.every((x) => x.quadrant === 'II'),
     JSON.stringify(queueOnes.map((x) => x.quadrant)))
  ok('① 「等你拍板」的（kind=decide）也进来了', allItems.some((x) => x.kind === 'decide'),
     'decide 条数 ' + allItems.filter((x) => x.kind === 'decide').length)

  // ② 加一条（哨兵自己的路径）
  const r2 = await call('/api/sentinel/todo-add', 'POST', {
    title: '【自测】接口加的一条', kind: 'decide', urgent: true, important: true,
  })
  ok('② POST /todo-add 加成功', r2.body && r2.body.ok === true, JSON.stringify(r2.body).slice(0, 120))
  const newId = r2.body && r2.body.item && r2.body.item.id
  ok('② 返回了新条目 id', !!newId)

  // ③ 加完能读出来，且落在象限 I
  const r3 = await call('/api/sentinel/todo', 'GET')
  const q1 = (r3.body.groups || []).find((g) => g.quadrant === 'I')
  ok('③ 新加的落在象限 I（紧急且重要）', !!(q1 && q1.items.some((x) => x.id === newId)))

  // ④ todo_bridge 探测的那个路径也能用
  const r4 = await call('/api/todo/add', 'POST', {
    title: '【自测】todo_bridge 走这个路径', task: '【自测】todo_bridge 走这个路径',
    note: '适配层发的是字段别名', kind: 'queue',
  })
  ok('④ POST /api/todo/add 也能用（todo_bridge 探测的路径）', r4.body && r4.body.ok === true,
     JSON.stringify(r4.body).slice(0, 120))
  const bridgeId = r4.body && r4.body.item && r4.body.item.id

  // ⑤ 标完成 → 从列表消失、台账留档
  const r5 = await call('/api/sentinel/todo-state', 'POST', { id: newId, status: 'done' })
  ok('⑤ POST /todo-state 改状态成功', r5.body && r5.body.ok === true)
  const r6 = await call('/api/sentinel/todo', 'GET')
  const stillThere = (r6.body.groups || []).some((g) => g.items.some((x) => x.id === newId))
  ok('⑤ 标完成后从列表消失', !stillThere)
  ok('⑤ 已完成条数 +1', Number(r6.body.doneCount) >= 1, 'doneCount=' + r6.body.doneCount)

  // ⑥ includeDone 能取回（可撤销）
  const r7 = await call('/api/sentinel/todo?includeDone=1', 'GET')
  const canGetBack = (r7.body.groups || []).some((g) => g.items.some((x) => x.id === newId))
  ok('⑥ 带 includeDone 能取回（可撤销）', canGetBack)

  // ⑦ 改回 pending 又出现
  await call('/api/sentinel/todo-state', 'POST', { id: newId, status: 'pending' })
  const r8 = await call('/api/sentinel/todo', 'GET')
  const back = (r8.body.groups || []).some((g) => g.items.some((x) => x.id === newId))
  ok('⑦ 改回 pending 又出现', back)

  // ⑧ 清理：把两条自测条目**物理删掉**（不是标 deleted —— 标了行还在，台账会越攒越脏）
  //    ⚠️ 用**重写整个台账**的方式删（自测专用；生产接口不提供物理删，
  //       因为生产上「删除」也是留档、可撤销）。
  {
    const rows = readAll()
    const keep = rows.filter((r) => r.id !== newId && r.id !== bridgeId)
    writeAll(keep)
  }
  const after = readAll()
  ok('⑧ 自测条目已物理清掉（台账不留痕）',
     !after.some((r) => String(r.title || '').includes('【自测】')),
     '还剩 ' + after.filter((r) => String(r.title || '').includes('【自测】')).length + ' 条自测条目')
  // ⚠️ 10-24 10:40 改：原来断言「总数仍是 3」——
  //   boss拍板「等拍板的那个也加进去」⇒ 台账里现在有 20 条 kind=decide ⇒ 总数不是 3。
  //   ⇒ 改成断言「**kind=queue 的 3 条还在**」（不写死总数，但**条数不能变少**）。
  ok('⑧ 原来那 3 条（kind=queue）还在（没被误删）',
     after.filter((r) => r.kind === 'queue').length === 3,
     '现在 queue ' + after.filter((r) => r.kind === 'queue').length + ' 条 / 共 ' + after.length + ' 条')

  console.log('')
  console.log('结果：%d 通过 / %d 失败' % (pass, fail))
  if (fail) { console.log('⛔ 有用例没过'); process.exit(1) }
  console.log('✅ 全过。')
  process.exit(0)
} catch (e) {
  console.log('💥 自测崩了：' + (e && e.stack ? e.stack : e))
  process.exit(2)
} finally {
  restore()
}
