/**
 * 哨兵 · 任务列表改版渲染核对（2026-10-21 20:00）
 *
 * boss三件事：
 *   ① 删掉「补挂旧会话」按钮（历史过渡方案，现在不需要）
 *   ② 任务名下面**不再显示提示词摘要**（点进去能看到）
 *   ③ 蓝框位置**加「运行状态」列**：今天已完成 / 中断 / 失败（三选一）
 *      且「下次运行」**只写时间**，不写「今天已跑」
 *
 * 用真实数据 + DSH 真实 token 渲染，看效果。
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

const OUT = '<WORKSPACE_ROOT>/管理/哨兵系统/报告'
const EDGE = '<WIN_PROGRAM> Files (x86)/Microsoft/Edge/Application/msedge.exe'
const API = 'http://127.0.0.1:54936/api/sentinel'
mkdirSync(OUT, { recursive: true })

const TOKENS = `
  --dsw-alias-bg-layer-2: #ffffff;
  --dsw-alias-interface-primary-border-color: rgba(127,127,127,.28);
  --dsw-alias-body-text-color: #1a1c20;
  --dsw-alias-success-color: #0d9458;
  --dsw-alias-error-color: #f43146;
  --dsw-alias-state-warning-primary: #e8a33c;
  --dsw-alias-interface-primary-text-color: #6b7280;
  --dsw-alias-interactive-bg-hover: rgba(127,127,127,.05);
`

const own = await (await fetch(API + '/own-tasks')).json()
const items = (own.items || []).slice(0, 10)

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** 跟 client.js 里 taskRunState 同一套判据 */
function taskRunState(t) {
  const today = new Date()
  const p = (n) => String(n).padStart(2, '0')
  const todayStr = today.getFullYear() + '-' + p(today.getMonth() + 1) + '-' + p(today.getDate())
  const ranToday = String(t.lastRunDate || '') === todayStr
  if (t.lastError) return { text: '失败', cls: 'bad', why: String(t.lastError).slice(0, 70) }
  if (t.running) return { text: '中断', cls: 'warn', why: '这次跑到一半还没结束' }
  if (!ranToday && t.lastSlot) return { text: '中断', cls: 'warn', why: '今天到点了但没跑成' }
  if (ranToday) return { text: '今天已完成', cls: 'ok', why: t.lastRunAt ? ('今天 ' + String(t.lastRunAt).slice(5, 16) + ' 跑通了') : '今天跑通了' }
  return { text: '今天未跑', cls: 'dim', why: t.nextRun ? ('下次 ' + t.nextRun) : '今天还没到点' }
}

const rows = items.map((t) => {
  const st = taskRunState(t)
  return `
  <div class="r g">
    <div class="c1">
      <div class="t1"><b>${esc(t.title || t.id)}</b>${t.fromScript ? `<span class="from">← ${esc(t.fromScript)}</span>` : ''}</div>
    </div>
    <div class="c2"><div class="t2"><span class="at">${esc(t.at || '—')}</span><button class="mini">改</button></div><div class="m2">${esc(t.modeText || '每天')}</div></div>
    <div class="c3"><span class="nr">${esc(t.nextRun ? String(t.nextRun).slice(5) : '—')}</span></div>
    <div class="c4"><span class="st ${st.cls}" title="${esc(st.why)}"><i class="dot ${st.cls}"></i>${st.text}</span></div>
    <div class="c5"><span class="sel">— 全局备用链 —</span></div>
    <div class="c6"><button class="mini">立刻跑</button><button class="mini">改这条</button><button class="mini warn">删除</button></div>
  </div>`
}).join('')

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
:root { ${TOKENS} }
* { box-sizing:border-box }
body { margin:0; font-family:system-ui,-apple-system,"Segoe UI",sans-serif; color:var(--dsw-alias-body-text-color); background:#fbfbfc; }
.page { padding:18px 20px; }
h3 { font-size:14px; margin:0 0 8px; font-weight:600; }
.hint { font-size:12.5px; opacity:.68; margin:0 0 12px; line-height:1.7; }
.bar { display:flex; align-items:center; gap:12px; margin-bottom:12px; }
.bar .btn { font-size:12.5px; padding:6px 13px; border-radius:8px; border:1px solid var(--dsw-alias-interface-primary-border-color); background:transparent; color:inherit; }
.bar .n { font-size:12px; opacity:.6; }

.shell { border-radius:12px; border:1px solid var(--dsw-alias-interface-primary-border-color); overflow:hidden; }
.hd { display:grid; align-items:center; gap:10px; }
.hd > span { font-size:11px; font-weight:600; letter-spacing:.8px; opacity:.5; padding:11px 16px; white-space:nowrap;
  border-bottom:1px solid var(--dsw-alias-interface-primary-border-color); }
.g { grid-template-columns:minmax(0,1fr) 150px 110px 96px 180px 176px; }
.r { display:grid; align-items:center; gap:10px; font-size:13px; padding:12px 16px;
  border-bottom:1px solid var(--dsw-alias-interface-primary-border-color); }
.r:last-child { border-bottom:none; }
.t1 { font-size:12.5px; font-weight:600; display:flex; align-items:center; gap:7px; min-width:0; }
.from { font-size:10.5px; padding:1px 6px; border-radius:999px; font-weight:600; color:var(--dsw-alias-interface-primary-text-color); background:rgba(127,127,127,.12); }
.t2 { display:flex; align-items:center; gap:7px; }
.at { font-size:12.5px; opacity:.85; }
.m2 { font-size:11px; opacity:.62; margin-top:2px; }
.nr { font-size:12px; opacity:.78; white-space:nowrap; }
.sel { font-size:11.5px; padding:4px 8px; border-radius:6px; border:1px solid var(--dsw-alias-interface-primary-border-color); display:inline-block; }
.mini { font-size:11.5px; padding:3px 9px; border-radius:6px; cursor:pointer; background:transparent; color:inherit;
  border:1px solid var(--dsw-alias-interface-primary-border-color); white-space:nowrap; }
.mini.warn { color:var(--dsw-alias-error-color); border-color:var(--dsw-alias-error-color); }
.c6 { display:flex; gap:6px; }
/* ★ 新增的运行状态 */
.st { display:inline-flex; align-items:center; gap:5px; font-size:11px; font-weight:600; white-space:nowrap; }
.st.ok { color:var(--dsw-alias-success-color); }
.st.warn { color:var(--dsw-alias-state-warning-primary); }
.st.bad { color:var(--dsw-alias-error-color); }
.st.dim { color:var(--dsw-alias-interface-primary-text-color); }
.dot { width:6px; height:6px; border-radius:50%; display:inline-block; }
.dot.ok { background:var(--dsw-alias-success-color); }
.dot.warn { background:var(--dsw-alias-state-warning-primary); }
.dot.bad { background:var(--dsw-alias-error-color); }
.dot.dim { background:var(--dsw-alias-interface-primary-text-color); }
.note { margin-top:16px; font-size:12px; opacity:.6; line-height:1.9; }
</style></head><body>
<div class="page">
  <h3>哨兵任务</h3>
  <p class="hint">这里放的是「到点开一个新会话、把一段固定提示词重跑一遍」的任务。</p>
  <div class="bar"><span class="btn">＋ 新建哨兵任务</span><span class="n">共 ${own.items.length} 条</span></div>
  <div class="shell">
    <div class="hd g"><span>任务</span><span>时刻</span><span>下次运行</span><span>运行状态</span><span>主模型</span><span>操作</span></div>
    ${rows}
  </div>
  <p class="note">
    ① <b>「补挂旧会话」按钮已删</b>（历史过渡方案）。<br>
    ② <b>任务名下面不再显示提示词摘要</b> —— 点任务名进去看全文。<br>
    ③ <b>新增「运行状态」列</b>：今天已完成（绿）/ 中断（黄）/ 失败（红）；今天还没跑显示「今天未跑」（灰，不报错）。<br>
    ④ <b>「下次运行」只写时间</b>，不再写「今天已跑」。
  </p>
</div>
</body></html>`

const htmlPath = join(OUT, '_tasks_v3.html')
const pngPath = join(OUT, '哨兵任务列表_加运行状态_渲染核对_20261021_2000.png')
writeFileSync(htmlPath, html, 'utf8')
try {
  execFileSync(EDGE, ['--headless=new', '--disable-gpu', '--hide-scrollbars',
    `--screenshot=${pngPath}`, '--window-size=1420,900', htmlPath],
    { stdio: 'pipe', timeout: 60000 })
  console.log('已渲染: ' + pngPath)
  console.log('任务 ' + items.length + ' 条')
} catch (e) {
  console.log('渲染异常: ' + String(e.message).slice(0, 200))
}
