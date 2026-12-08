/**
 * 哨兵 · 四组改版渲染核对（2026-10-21 20:15）
 *
 * boss四组：
 *   ① 运行状态列放在任务列后面
 *   ② 「时刻」抬头改「时间」，内容 = 时间 / 频率 / 改按钮
 *   ③ 现行脚本里跟 DSH 无关的→待boss圈（这轮只出清单）
 *   ④ 历史完成：紧凑 + 每条删除按钮 + 批量删除
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

const OUT = '<WORKSPACE_ROOT>/管理/哨兵系统/报告'
const EDGE = '<WIN_PROGRAM> Files (x86)/Microsoft/Edge/Application/msedge.exe'
// ⚠️ 2026-10-22 23:35：端口原来**写死**成 54936，DSH 重启后端口变了就连不上。
//   → 改成**可传参**，默认 45123。
const PORT = process.argv[2] || process.env.DSH_PORT || '45123'
const API = 'http://127.0.0.1:' + PORT + '/api/sentinel'
mkdirSync(OUT, { recursive: true })

const TOKENS = `
  --dsw-alias-bg-layer-2:#fff; --dsw-alias-interface-primary-border-color:rgba(127,127,127,.28);
  --dsw-alias-body-text-color:#1a1c20; --dsw-alias-success-color:#0d9458;
  --dsw-alias-error-color:#f43146; --dsw-alias-state-warning-primary:#e8a33c;
  --dsw-alias-interface-primary-text-color:#6b7280; --dsw-alias-interactive-bg-hover:rgba(127,127,127,.05);
`
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const own = await (await fetch(API + '/own-tasks')).json()
const hist = await (await fetch(API + '/own-history?days=7')).json()
const items = (own.items || []).slice(0, 6)
const rows = (hist.rows || []).slice(0, 8)

function taskRunState(t) {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0')
  const todayStr = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
  const ranToday = String(t.lastRunDate || '') === todayStr
  if (t.lastError) return { text: '失败', cls: 'bad' }
  if (t.running) return { text: '中断', cls: 'warn' }
  if (!ranToday && t.lastSlot) return { text: '中断', cls: 'warn' }
  if (ranToday) return { text: '今天已完成', cls: 'ok' }
  return { text: '今天未跑', cls: 'dim' }
}

const taskRows = items.map((t) => {
  const st = taskRunState(t)
  return `
  <div class="r g1">
    <div class="c1"><div class="t1"><b>${esc(t.title)}</b>${t.fromScript ? `<span class="from">← ${esc(t.fromScript)}</span>` : ''}</div></div>
    <div><span class="st ${st.cls}"><i class="dot ${st.cls}"></i>${st.text}</span></div>
    <div class="c2"><span class="at">${esc(t.at || '—')}</span><span class="freq">${esc(t.modeText || '每天')}</span><button class="mini">改</button></div>
    <div><span class="nr">${esc(t.nextRun ? String(t.nextRun).slice(5) : '—')}</span></div>
    <div><span class="sel">— 全局备用链 —</span></div>
    <div class="c6"><button class="mini">立刻跑</button><button class="mini">改这条</button><button class="mini warn">删除</button></div>
  </div>`
}).join('')

const histRows = rows.map((s) => `
  <div class="r g2">
    <div class="c1" style="display:flex;align-items:center;gap:6px">
      <input type="checkbox" ${s.sessionId ? '' : 'disabled'}>
      <span class="t1"><b>${esc(s.title || s.task)}</b>${s.ok && !s.seen && !s.archived ? '<span class="unread">未读</span>' : ''}${s.archived ? '<span class="arch">已归档</span>' : ''}</span>
      ${s.sessionId ? '<button class="mini">看这次</button>' : ''}
      <span class="tid">${esc(s.task)}</span>
    </div>
    <div>${s.ok ? '<span class="pill ok">跑通</span>' : '<span class="pill bad">失败</span>'}</div>
    <div><span class="mono">${esc(s.at || '—')}</span></div>
    <div><span class="dim sm">${s.sessionId ? '有会话' : '—'}</span></div>
    <div style="text-align:right">${s.sessionId ? '<button class="mini">删除</button>' : '<span class="dim">—</span>'}</div>
  </div>`).join('')

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
:root { ${TOKENS} }
* { box-sizing:border-box }
body { margin:0; font-family:system-ui,-apple-system,"Segoe UI",sans-serif; color:var(--dsw-alias-body-text-color); background:#fbfbfc; }
.page { padding:18px 20px; }
h3 { font-size:13.5px; margin:20px 0 8px; font-weight:600; }
h3:first-child { margin-top:0; }
.hint { font-size:12px; opacity:.66; margin:0 0 10px; line-height:1.7; }
.bar { display:flex; align-items:center; gap:12px; margin-bottom:10px; font-size:12px; }
.bar .btn { font-size:12.5px; padding:5px 12px; border-radius:8px; border:1px solid var(--dsw-alias-interface-primary-border-color); background:transparent; }
.shell { border-radius:12px; border:1px solid var(--dsw-alias-interface-primary-border-color); overflow:hidden; }
.hd { display:grid; align-items:center; gap:10px; }
.hd > span { font-size:11px; font-weight:600; letter-spacing:.8px; opacity:.5; padding:10px 14px; white-space:nowrap;
  border-bottom:1px solid var(--dsw-alias-interface-primary-border-color); }
.g1 { grid-template-columns:minmax(0,1fr) 92px 150px 110px 170px 170px; }
.g2 { grid-template-columns:minmax(0,1fr) 92px 138px 78px 74px; }
.r { display:grid; align-items:center; gap:10px; font-size:12.5px; padding:9px 14px;
  border-bottom:1px solid var(--dsw-alias-interface-primary-border-color); }
.r:last-child { border-bottom:none; }
.t1 { font-size:12.5px; font-weight:600; display:flex; align-items:center; gap:6px; min-width:0; }
.from { font-size:10px; padding:1px 5px; border-radius:999px; font-weight:600; color:var(--dsw-alias-interface-primary-text-color); background:rgba(127,127,127,.12); }
.at { font-size:12.5px; opacity:.85; }
.freq { font-size:11px; opacity:.6; margin-left:6px; }
.nr { font-size:12px; opacity:.78; white-space:nowrap; }
.sel { font-size:11px; padding:3px 7px; border-radius:6px; border:1px solid var(--dsw-alias-interface-primary-border-color); display:inline-block; }
.mini { font-size:10.5px; padding:2px 8px; border-radius:5px; cursor:pointer; background:transparent; color:inherit;
  border:1px solid var(--dsw-alias-interface-primary-border-color); white-space:nowrap; }
.mini.warn { color:var(--dsw-alias-error-color); border-color:var(--dsw-alias-error-color); }
.c6 { display:flex; gap:5px; }
.c2 { display:flex; align-items:center; }
.st { display:inline-flex; align-items:center; gap:5px; font-size:11px; font-weight:600; white-space:nowrap; }
.st.ok { color:var(--dsw-alias-success-color); } .st.warn { color:var(--dsw-alias-state-warning-primary); }
.st.bad { color:var(--dsw-alias-error-color); } .st.dim { color:var(--dsw-alias-interface-primary-text-color); }
.dot { width:6px; height:6px; border-radius:50%; display:inline-block; }
.dot.ok { background:var(--dsw-alias-success-color); } .dot.warn { background:var(--dsw-alias-state-warning-primary); }
.dot.bad { background:var(--dsw-alias-error-color); } .dot.dim { background:var(--dsw-alias-interface-primary-text-color); }
.unread { font-size:10px; padding:1px 5px; border-radius:999px; font-weight:600; color:var(--dsw-alias-state-warning-primary); border:1px solid var(--dsw-alias-state-warning-primary); }
.arch { font-size:10px; padding:1px 5px; border-radius:999px; font-weight:600; color:var(--dsw-alias-interface-primary-text-color); background:rgba(127,127,127,.12); }
.tid { opacity:.5; font-size:11px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.pill { display:inline-block; font-size:10.5px; font-weight:600; padding:2px 8px; border-radius:999px; white-space:nowrap; }
.pill.ok { color:var(--dsw-alias-success-color); background:rgba(13,148,88,.12); }
.pill.bad { color:var(--dsw-alias-error-color); background:rgba(244,49,70,.12); }
.mono { font-size:11.5px; opacity:.72; white-space:nowrap; font-family:ui-monospace,Consolas,monospace; }
.dim { opacity:.5; } .sm { font-size:11px; }
.batch { border:1px solid var(--dsw-alias-error-color); color:var(--dsw-alias-error-color); font-size:11.5px; padding:3px 10px; border-radius:6px; background:transparent; }
.note { margin-top:14px; font-size:11.5px; opacity:.55; line-height:1.9; }
</style></head><body>
<div class="page">
  <h3>① ② 哨兵任务（状态列在任务后面｜「时间」= 时间/频率/改）</h3>
  <p class="hint">这里放的是到点开一个新会话、把一段固定提示词重跑一遍的任务。</p>
  <div class="bar"><span class="btn">＋ 新建哨兵任务</span><span>共 ${own.items.length} 条</span></div>
  <div class="shell">
    <div class="hd g1"><span>任务</span><span>运行状态</span><span>时间</span><span>下次运行</span><span>主模型</span><span>操作</span></div>
    ${taskRows}
  </div>

  <h3>④ 历史完成（紧凑 + 每条删除 + 批量删除）</h3>
  <p class="hint">这一页只放哨兵任务跑完的记录。</p>
  <div class="bar">
    <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px"><input type="checkbox"> 全选</label>
    <button class="batch">批量删除（3）</button>
    <span style="opacity:.55">勾几行可以批量删</span>
  </div>
  <div class="shell">
    <div class="hd g2"><span>任务</span><span>结果</span><span>完成时间</span><span>会话</span><span>操作</span></div>
    ${histRows}
  </div>

  <p class="note">
    ① 运行状态列已挪到任务列后面 ｜ ② 抬头改「时间」，内容排成 时间 · 频率 · 改按钮<br>
    ④ 列宽收紧（结果 92 / 时间 138 / 会话 78 / 操作 74）｜ 每行前面加勾选框 ｜ 最后加「删除」（点一次变「确认」，3 秒不点自动收回）｜ 顶部「全选 + 批量删除」
  </p>
</div>
</body></html>`

const htmlPath = join(OUT, '_v4.html')
const pngPath = join(OUT, '哨兵四组改版_渲染核对_20261021_2015.png')
writeFileSync(htmlPath, html, 'utf8')
try {
  execFileSync(EDGE, ['--headless=new', '--disable-gpu', '--hide-scrollbars',
    `--screenshot=${pngPath}`, '--window-size=1400,1050', htmlPath],
    { stdio: 'pipe', timeout: 60000 })
  console.log('已渲染: ' + pngPath)
} catch (e) {
  console.log('渲染异常: ' + String(e.message).slice(0, 200))
}
