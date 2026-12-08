/**
 * 哨兵系统 · 接口与数据一致性体检（2026-10-21 15:20）
 *
 * 补上「深度体检」没覆盖的两块：
 *   D. 所有接口逐个打一遍，看有没有报错/超时/返回怪数据
 *   E. 任务清单 ↔ 流水 ↔ 会话 三方对账（谁记了什么，对不对得上）
 *
 * 只读。
 */
const API = 'http://127.0.0.1:51698/api/sentinel'
const findings = []
function finding(sev, area, title, detail) {
  findings.push({ sev, area, title, detail })
  console.log(`  [${sev}] ${area}｜${title}`)
  console.log(`        ${detail}`)
}

console.log('=== 哨兵系统 · 接口 + 对账体检 ===')
console.log('')

// ═══ D. 接口逐个打 ═══════════════════════════════════════
console.log('── D. 接口健康 ──')
const GETS = [
  ['status', '/status'],
  ['own-tasks', '/own-tasks'],
  ['own-history?days=7', '/own-history?days=7'],
  ['own-history?days=1', '/own-history?days=1'],
  ['own-history?days=90', '/own-history?days=90'],
  ['tasks', '/tasks'],
  ['models', '/models'],
  ['calendar', '/calendar'],
  ['modes', '/modes'],
  ['recycle', '/recycle'],
  ['folders', '/folders'],
  ['script-catalog', '/script-catalog'],
  ['selfcheck', '/selfcheck'],
  ['probe', '/probe'],
  ['unknown-接口（该404）', '/no-such-endpoint-xyz'],
]
for (const [name, path] of GETS) {
  const t0 = Date.now()
  try {
    const res = await fetch(API + path, { signal: AbortSignal.timeout(20000) })
    const txt = await res.text()
    const ms = Date.now() - t0
    let body = null
    try { body = JSON.parse(txt) } catch { /* 不是 JSON */ }
    const bad = []
    if (res.status >= 500) bad.push('HTTP ' + res.status)
    if (res.status === 404 && !name.startsWith('unknown')) bad.push('HTTP 404（接口没了？）')
    if (body && body.ok === false && body.error) bad.push('返回 ok=false：' + String(body.error).slice(0, 60))
    if (ms > 3000) bad.push('慢：' + ms + 'ms')
    if (bad.length) {
      finding('中', '接口', name + ' 不正常', bad.join('；') + '（耗时 ' + ms + 'ms）')
    } else {
      console.log('  ✅ ' + name.padEnd(26) + ' HTTP ' + res.status + '  ' + ms + 'ms'
        + (body && body.rows ? '  rows=' + body.rows.length : '')
        + (body && body.items ? '  items=' + body.items.length : ''))
    }
  } catch (e) {
    finding('高', '接口', name + ' 调不通', String(e?.message ?? e).slice(0, 100))
  }
}

// POST 接口（只读性质的：ack / read 之类会改状态，标注出来）
console.log('')
console.log('── D2. 写接口（只测不写的那两个）──')
for (const [name, path, payload] of [
  ['own-rename-sessions（会改会话名）', '/own-rename-sessions', { id: '不存在的任务名_探针' }],
  ['own-task（不认识的 op）', '/own-task', { op: '__probe_invalid_op__' }],
]) {
  try {
    const res = await fetch(API + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20000),
    })
    const body = await res.json().catch(() => null)
    // 期望：明确报错（ok=false），而不是 500 或空响应
    if (res.status >= 500) {
      finding('中', '接口', name + ' 报 500', '应该回明确的 ok=false 错误，不该 500')
    } else if (!body || body.ok !== false) {
      finding('低', '接口', name + ' 行为异常', '期望 ok=false，实际 ' + JSON.stringify(body).slice(0, 120))
    } else {
      console.log('  ✅ ' + name.padEnd(30) + ' 明确报错：' + String(body.error || '').slice(0, 50))
    }
  } catch (e) {
    finding('高', '接口', name + ' 调不通', String(e?.message ?? e).slice(0, 100))
  }
}

// ═══ E. 三方对账 ═══════════════════════════════════════════
console.log('')
console.log('── E. 任务 ↔ 流水 ↔ 会话 对账 ──')
{
  const own = (await (await fetch(API + '/own-tasks')).json()).items || []
  const hist = (await (await fetch(API + '/own-history?days=7')).json()).rows || []
  const histTaskIds = new Set(hist.map((r) => r.task))

  // E1 有流水但清单里没这条任务（任务被删了，流水还在）
  const ghost = [...histTaskIds].filter((id) => !own.some((t) => t.id === id))
  if (ghost.length) {
    finding('中', '对账', '流水里有任务，但任务清单里已经没有了',
      ghost.join('、') + '（任务被删了 → 流水成了孤儿）')
  }
  // E2 清单里 lastRunAt 跟流水对不上
  const mism = []
  for (const t of own) {
    const rows = hist.filter((r) => r.task === t.id)
    if (!rows.length) continue
    const newest = rows.reduce((a, b) => (a.at > b.at ? a : b))
    if (t.lastRunAt && newest.at && t.lastRunAt !== newest.at) {
      mism.push(`${t.title}：清单说 ${t.lastRunAt}，流水最新 ${newest.at}`)
    }
  }
  if (mism.length) {
    finding('低', '对账', '清单的「上次跑」跟流水最新对不上',
      mism.slice(0, 5).join('；') + (mism.length > 5 ? ' …' : ''))
  }
  // E3 runs 里的条数跟历史接口返回的对不上
  const cntMism = []
  for (const t of own) {
    const runs = (t.runs || []).filter((r) => {
      const ms = Date.parse(String(r.at || '').replace(' ', 'T'))
      return Number.isFinite(ms) && ms >= Date.now() - 7 * 86400000
    })
    const fromHist = hist.filter((r) => r.task === t.id).length
    if (runs.length !== fromHist) {
      cntMism.push(`${t.title}：任务里 ${runs.length} 条 / 历史接口 ${fromHist} 条`)
    }
  }
  if (cntMism.length) {
    finding('中', '对账', '同一任务的运行条数，两边对不上',
      cntMism.slice(0, 6).join('；') + (cntMism.length > 6 ? ' …' : ''))
  }
  // E4 历史接口排序是否真按「异常→未看→已看」
  const rank = (r) => (!r.ok || r.taskError) ? 0 : (r.seen ? 2 : 1)
  let orderOk = true
  let where = ''
  for (let i = 1; i < hist.length; i++) {
    if (rank(hist[i]) < rank(hist[i - 1])) { orderOk = false; where = `${hist[i - 1].title} → ${hist[i].title}`; break }
  }
  if (!orderOk) {
    finding('中', '排序', '历史记录的排序不符合「异常→未看→已看」',
      '在「' + where + '」这里乱了')
  } else {
    console.log('  ✅ 历史排序符合「异常 → 未看 → 已看」')
  }
  // E5 异常层在最上面
  const firstNormal = hist.findIndex((r) => r.ok && !r.taskError)
  const badCount = hist.filter((r) => !r.ok || r.taskError).length
  if (firstNormal >= 0 && firstNormal < badCount) {
    finding('中', '排序', '有异常的记录没排在最上面',
      `前面 ${badCount} 条异常里，第 ${firstNormal + 1} 条就开始是正常记录了`)
  }
}

console.log('')
console.log('=== 汇总 ===')
const c = { 高: 0, 中: 0, 低: 0 }
for (const f of findings) c[f.sev]++
console.log(`  高 ${c['高']} 条 / 中 ${c['中']} 条 / 低 ${c['低']} 条`)
if (!findings.length) console.log('  ✅ 没查出问题')
console.log('')
console.log('（只读体检：没改任何生产数据）')
