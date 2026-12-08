/**
 * 哨兵系统 · 「建任务查重」端到端验证（2026-11-06）
 *
 * 验三件事：
 *   ① 建一个**跟现有任务撞车**的（同时刻 + 同脚本）⇒ 应当被拒绝，且报错说清撞的是谁
 *   ② 建一个**跟现有任务不撞**的 ⇒ 应当成功
 *   ③ 建任务时有没有偷偷建出重复的（查任务表条数变化）
 *
 * ⛔ 验证用的任务建完即删，不留在任务表里。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'

const TASK_FILE = '<WORKSPACE_ROOT>/管理/哨兵系统/哨兵任务.json'
const API = 'http://127.0.0.1:45123/api/sentinel/own-task'

async function call(payload) {
  const body = JSON.stringify(payload)
  // ⚠️ 不用 fetch：Node 24 的 fetch 退出时必崩（libuv 断言）⇒ 退出码变 0xC0000409
  //   ⇒ 哨兵判「跑失败」。用 http.request + agent:false（不建连接池）。
  return await new Promise((resolve) => {
    const req = http.request(API, {
      method: 'POST',
      agent: false,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
      },
    }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (c) => { text += c })
      res.on('end', () => {
        try { resolve({ http: res.statusCode, data: JSON.parse(text) }) }
        catch { resolve({ http: res.statusCode, data: { raw: text } }) }
      })
    })
    req.on('error', (e) => resolve({ http: 0, data: { ok: false, error: String(e) } }))
    req.end(body)
  })
}

function countTasks() {
  const raw = readFileSync(TASK_FILE, 'utf8').replace(/^\uFEFF/, '')
  return (JSON.parse(raw).items || []).length
}

const PROBE = 'zz查重验证_临时任务_20261106'

console.log('='.repeat(78))
console.log('建任务查重 · 端到端验证')
console.log('='.repeat(78))

const before = countTasks()
console.log(`任务表建前 = ${before}`)

// ── ① 撞车：跟「同花顺每日选股推送（盘后）」同时刻、同脚本 ──────────
console.log('')
console.log('① 撞车用例（同时刻 15:10 + 同一个脚本）')
const r1 = await call({
  op: 'create',
  title: PROBE + '_撞车',
  prompt: '## 做什么\n工作目录 `x`（相对路径依赖它）：\n```\n<PY_INSTALL>\\python.exe <WORKSPACE_ROOT>\\研究\\同花顺数据\\_scripts\\daily_select_push.py\n```\n',
  at: '15:10',
  runKind: 'daily',
  mode: 'daily',
  cwd: '<WORKSPACE_ROOT>\\研究',
})
if (r1.data && r1.data.ok === false) {
  console.log('  ✅ 被拒绝（正是要的）')
  console.log('  理由：' + String(r1.data.error || '').split('\n').join('\n  '))
} else {
  console.log('  ❌ 没被拦住 —— 查重没生效')
}

// ── ② 不撞：随便一个时刻 + 随便一个脚本 ───────────────────────────
console.log('')
console.log('② 不撞用例（另挑时刻 + 另挑脚本）')
const r2 = await call({
  op: 'create',
  title: PROBE + '_不撞',
  prompt: '## 做什么\n工作目录 `x`（相对路径依赖它）：\n```\n<PY_INSTALL>\\python.exe <WORKSPACE_ROOT>\\研究\\同花顺数据\\_scripts\\daily_select_push.py\n```\n',
  at: '03:17',
  runKind: 'daily',
  mode: 'daily',
  cwd: '<WORKSPACE_ROOT>\\研究',
})
if (r2.data && r2.data.ok === true) {
  console.log('  ✅ 建成功（不撞的应当放行）')
} else {
  console.log('  ❌ 被误拦了：' + JSON.stringify(r2.data))
}

// ── ③ 清掉探测任务 ─────────────────────────────────────────────────
console.log('')
console.log('③ 清理探测任务')
for (const t of [PROBE + '_撞车', PROBE + '_不撞']) {
  const d = await call({ op: 'delete', id: t })
  console.log(`  delete ${t} => ok=${d.data && d.data.ok}`)
}
const after = countTasks()
console.log(`任务表建后 = ${after}（应与建前一致：${before}）`)

console.log('')
console.log('='.repeat(78))
const pass = (r1.data && r1.data.ok === false) && (r2.data && r2.data.ok === true) && (after === before)
console.log(pass ? '✅ 端到端验证通过' : '❌ 端到端验证没过')
console.log('='.repeat(78))
process.exit(pass ? 0 : 1)
