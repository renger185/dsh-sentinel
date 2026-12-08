/**
 * 哨兵 · 「原生任务」页签 · 渲染核对（2026-10-24）
 *
 * ⛔ 为什么要做这个（规矩：前端改动必须实跑看效果，不能只看语法）：
 *   boss 10-24 拍板第 ① 条的配套：把「第三条路」（DSH 原生定时器）摊在台面上。
 *   10-24 实测发现原生里有活跃任务在跑，而哨兵里没有它 ⇒ 巡检看不见它。
 *   ⇒ 加一个「原生任务」页签，让漏网的能被看见。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵原生任务页渲染核对_20261024.mjs"
 *
 * ⚠️ 数据是真的：直接打运行中的 DSH 后端接口拿原生任务清单，
 *    不是造出来的假数据（boss要「看得见漏网的真东西」）。
 */

import { writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT = join(HERE, '..', '报告')

const TOKENS = `
  --dsw-alias-body-text-color: #1f2329;
  --dsw-alias-interface-primary-border-color: rgba(127,127,127,.18);
  --dsw-alias-interface-secondary-background-color: rgba(127,127,127,.08);
  --dsw-alias-error-color: #f43146;
  --dsw-alias-success-color: #0d9458;
`

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// ── 真实数据：直接问运行中的 DSH ──────────────────────────────────────
let rows = []
let apiNote = ''
const PORTS = [45123, 52573]
for (const p of PORTS) {
  try {
    const res = await fetch('http://127.0.0.1:' + p + '/api/sentinel/dsh-schedules')
    const body = await res.json()
    if (body && body.ok && Array.isArray(body.items)) {
      rows = body.items
      apiNote = '接口 /api/sentinel/dsh-schedules @ 端口 ' + p
      break
    }
  } catch (e) {
    apiNote = '端口 ' + p + ' 连不上：' + String(e && e.message ? e.message : e)
  }
}
if (!rows.length) {
  console.log('⚠️ 没拿到真实数据（' + apiNote + '）——生成的是空表核对稿')
}

const act = rows.filter((r) => r.status === 'active')
const dead = rows.filter((r) => r.status !== 'active')

const rowHtml = (r) => `
  <div class="row">
    <span class="td"><span class="pill ${r.status === 'active' ? 'bad' : 'dim'}">${r.status === 'active' ? '活跃' : '失效'}</span></span>
    <span class="td">${esc(r.title || r.id)}</span>
    <span class="td">${esc(r.kind || '—')}</span>
    <span class="td">${esc(r.time || '—')}</span>
    <span class="td mono dim">${esc(String(r.sessionId || '—').slice(0, 36))}</span>
    <span class="td"><button class="btn">清理</button></span>
  </div>`

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
:root { ${TOKENS} }
* { box-sizing:border-box }
body { margin:0; font-family:system-ui,-apple-system,"Segoe UI",sans-serif;
  color:var(--dsw-alias-body-text-color); background:#fbfbfc; }
.page { padding:20px 24px; }
h3 { font-size:15px; margin:0 0 6px; font-weight:600; }
.hint { font-size:12.5px; opacity:.68; margin:0 0 16px; line-height:1.7; }
.title { font-size:15px; font-weight:700; margin-bottom:3px; }
.sub { font-size:12px; opacity:.65; line-height:1.65; }
.rule { border:none; border-top:1px solid var(--dsw-alias-interface-primary-border-color); margin:11px 0 12px; }
.grid { display:grid; grid-template-columns: 64px minmax(0,1fr) 110px 130px minmax(0,300px) 90px; gap:8px; }
.head span { font-size:11px; font-weight:700; letter-spacing:.8px; opacity:.72; padding:11px 16px;
  background:var(--dsw-alias-interface-secondary-background-color);
  border-bottom:1px solid var(--dsw-alias-interface-primary-border-color); }
.td { font-size:12.5px; padding:9px 10px; min-width:0; overflow-wrap:anywhere; line-height:1.5;
  border-left:1px solid var(--dsw-alias-interface-primary-border-color); }
.row { display:grid; grid-template-columns: 64px minmax(0,1fr) 110px 130px minmax(0,300px) 90px;
  gap:8px; align-items:center; border-bottom:1px solid var(--dsw-alias-interface-primary-border-color); }
.row:last-child { border-bottom:none; }
.mono { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; }
.pill { display:inline-block; font-size:11px; font-weight:600; padding:2px 9px; border-radius:999px; }
.pill.bad { color:var(--dsw-alias-error-color); border:1px solid var(--dsw-alias-error-color); }
.pill.dim { opacity:.7; border:1px solid var(--dsw-alias-interface-primary-border-color); }
.dim { opacity:.75; font-size:12px; }
.btn { font-size:11.5px; padding:3px 9px; border-radius:6px; cursor:pointer;
  border:1px solid var(--dsw-alias-interface-primary-border-color); background:transparent; }
.warn { font-size:13px; line-height:1.7; margin:0 0 10px; padding:8px 12px; border-radius:10px;
  border:1px solid var(--dsw-alias-error-color); color:var(--dsw-alias-error-color); }
.ok { font-size:13px; line-height:1.7; opacity:.75; }
</style></head><body>
<div class="page">
  <h3>哨兵 · 「原生任务」页签 · 渲染核对</h3>
  <p class="hint">真实生产数据（${esc(apiNote)}）：原生任务 ${rows.length} 条（活跃 ${act.length} ／ 失效 ${dead.length}）。<br>
  「活跃」＝还会再触发，但不在哨兵任务表、也不在基线里 ⇒ <b>哨兵巡检看不见它</b>，属漏网。<br>
  「失效」＝一次性提醒跑完的残留，已经不会再触发 ⇒ 只看不管，可清理。</p>
  <div class="title">原生任务</div>
  <div class="sub">DSH 自己那套定时器（第三条路）的任务清单。正常应该全是「失效」；出现「活跃」就说明有漏网的。</div>
  <hr class="rule">
  ${act.length > 0
    ? `<div class="warn">⛔ 有 ${act.length} 条原生任务<b>还会再触发</b>，但它们不在哨兵里 ⇒ 哨兵巡检看不见它们。处理：①在「哨兵任务」页建同款任务 ②回到这一页把原生那条清掉。</div>`
    : `<div class="ok">✅ 没有活跃的原生任务——所有定时任务都归哨兵管，状态干净。</div>`}
  ${rows.length > 0 ? `
  <div class="grid head"><span>状态</span><span>任务名</span><span>触发方式</span><span>时刻</span><span>绑定会话</span><span>操作</span></div>
  ${rows.map(rowHtml).join('')}
  <p class="hint" style="margin-top:10px">共 ${rows.length} 条（活跃 ${act.length} 条 ／ 失效 ${dead.length} 条）。清理走 DSH 官方接口，不是直接改磁盘——直接改会被 DSH 内存写回覆盖。</p>
  ` : ''}
</div></body></html>`

const file = join(OUT, '哨兵原生任务页_渲染核对_20261024_1520.html')
writeFileSync(file, html, 'utf8')
console.log('已生成：' + file)
console.log('原生任务 ' + rows.length + ' 条 ／ 活跃 ' + act.length + ' ／ 失效 ' + dead.length)
for (const r of act) console.log('   ⚠️ 活跃：' + (r.title || r.id))
