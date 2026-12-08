/**
 * 哨兵界面美化 · 真机渲染核对 v1（2026-10-21）
 *
 * boss 11:5x 三条：
 *   ① 界面美化：表格形式优化，可以迭代 1~2 个版本，**不要破坏原有功能**
 *   ② 数据同步：历史完成里已删除的会话要剔除
 *   ③ 表头**不要用底色充填**
 *
 * 这个脚本：用**真实数据**（真接口拉）+ **DSH 真实 token** 渲染三个页签，
 * 截图给人看效果 —— 不是代码审查。
 *
 * 怎么跑：node 本文件
 * 产出：哨兵系统\报告\哨兵界面_v2_渲染核对_20261021_1150.png
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

const OUT_DIR = '<WORKSPACE_ROOT>/管理/哨兵系统/报告'
const EDGE = '<WIN_PROGRAM> Files (x86)/Microsoft/Edge/Application/msedge.exe'
// ⚠️ 2026-10-22 23:35：端口原来**写死**成 52573，DSH 重启后端口变了就连不上（ECONNREFUSED）。
//   → 改成**可传参**，默认从环境变量 DSH_PORT 取，都没有就用 45123。
const PORT = process.argv[2] || process.env.DSH_PORT || '45123'
const API = 'http://127.0.0.1:' + PORT + '/api/sentinel'
mkdirSync(OUT_DIR, { recursive: true })

// DSH 真实 token（浅色主题，从 app.asar 扒的）
const TOKENS = `
  --dsw-alias-bg-layer-2: #ffffff;
  --dsw-alias-label-primary: #1a1c20;
  --dsw-alias-label-secondary: #5a616b;
  --dsw-alias-interface-primary-border-color: rgba(127,127,127,.28);
  --dsw-alias-interface-primary-text-color: #6b7280;
  --dsw-alias-interface-secondary-background-color: rgba(127,127,127,.06);
  --dsw-alias-interactive-bg-hover: rgba(127,127,127,.05);
  --dsw-alias-body-text-color: #1a1c20;
  --dsw-alias-success-color: #0d9458;
  --dsw-alias-error-color: #f43146;
  --dsw-alias-state-warning-primary: #e8a33c;
`

// 拉真实数据
const own = await (await fetch(API + '/own-tasks')).json()
const hist = await (await fetch(API + '/own-history?days=7')).json()
const items = own.items || []
const rows = hist.rows || []

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// ── 页签 1：哨兵任务 ──
const taskRows = items.slice(0, 8).map((t) => `
  <div class="r g1">
    <div class="c1">
      <div class="t1"><b>${esc(t.title || t.id)}</b>${t.fromScript ? `<span class="from">← ${esc(t.fromScript)}</span>` : ''}</div>
      <div class="p1">${esc(String(t.prompt || '').slice(0, 62))}</div>
    </div>
    <div class="c2"><div class="t2"><span class="at">${esc(t.at || '—')}</span><button class="mini">改</button></div><div class="m2">${esc(t.modeText || '每天')}</div></div>
    <div class="c3"><span class="nr">${esc(String(t.nextRun || '').slice(5, 16))}</span><span class="sub">${t.ranToday ? '今天已跑' : (t.lastRunAt ? '上次 ' + esc(String(t.lastRunAt).slice(5, 16)) : '还没跑过')}</span></div>
    <div class="c4"><span class="sel">— 全局备用链 —</span></div>
    <div class="c5"><button class="mini">立刻跑</button><button class="mini">改这条</button><button class="mini warn">删除</button></div>
  </div>`).join('')

// ── 页签 2：历史完成 ──
const histRows = rows.slice(0, 8).map((s) => `
  <div class="r g2">
    <div class="c1">
      <div class="t1">
        <b>${esc(s.title || s.task)}</b>
        ${s.ok && !s.seen ? '<span class="unread">未读</span>' : ''}
        ${s.sessionId ? `<button class="mini ${s.seen ? '' : 'hot'}">${s.seen ? '再看看' : '看这次'}</button>` : ''}
      </div>
      <div class="p1 dim">${esc(s.task)}</div>
    </div>
    <div class="c2">
      <div class="r2"><span class="pill ${s.ok ? 'ok' : 'bad'}">${s.ok ? '跑通' : '失败'}</span></div>
      ${!s.ok && s.error ? `<div class="err">${esc(String(s.error).slice(0, 46))}</div>` : ''}
    </div>
    <div class="c3"><span class="mono">${esc(s.at || '—')}</span></div>
    <div class="c4"><span class="dim sm">${s.sessionId ? '有会话' : '—'}</span></div>
  </div>`).join('')

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
:root { ${TOKENS} }
* { box-sizing:border-box }
body { margin:0; font-family:system-ui,-apple-system,"Segoe UI",sans-serif; color:var(--dsw-alias-body-text-color); background:#fbfbfc; }
.page { padding:18px 20px; }
.tabs { display:flex; gap:6px; margin-bottom:14px; border-bottom:1px solid var(--dsw-alias-interface-primary-border-color); padding-bottom:10px; }
.tab { font-size:13px; padding:7px 15px; border-radius:9px; border:1px solid var(--dsw-alias-interface-primary-border-color); background:transparent; color:inherit; }
.tab.on { background:var(--dsw-alias-interface-secondary-background-color); font-weight:600; }
h3 { font-size:14px; margin:20px 0 8px; font-weight:600; }
.hint { font-size:12.5px; opacity:.68; margin:0 0 12px; line-height:1.7; }
.bar { display:flex; align-items:center; gap:12px; margin-bottom:12px; }
.bar .btn { font-size:12.5px; padding:6px 13px; border-radius:8px; border:1px solid var(--dsw-alias-interface-primary-border-color); background:transparent; color:inherit; }
.bar .n { font-size:12px; opacity:.6; }

/* ★ 表头：无底色，只有细字重 + 字距 + 下边线（boss 11:5x 第 3 点） */
.shell { border-radius:12px; border:1px solid var(--dsw-alias-interface-primary-border-color); overflow:hidden; background:transparent; }
.hd { display:grid; align-items:center; gap:14px; padding:0 0; }
.hd > span { font-size:11px; font-weight:600; letter-spacing:.8px; opacity:.5; padding:11px 16px; white-space:nowrap;
  border-bottom:1px solid var(--dsw-alias-interface-primary-border-color); }
.g1 { grid-template-columns:minmax(0,1fr) 158px 120px 190px 186px; }
.g2 { grid-template-columns:minmax(0,1fr) 150px 150px 100px; }
.r { display:grid; align-items:center; gap:14px; font-size:13px; padding:12px 16px;
  border-bottom:1px solid var(--dsw-alias-interface-primary-border-color); }
.r:last-child { border-bottom:none; }
.t1 { font-size:12.5px; font-weight:600; display:flex; align-items:center; gap:7px; min-width:0; }
.from { font-size:10.5px; padding:1px 6px; border-radius:999px; font-weight:600; color:var(--dsw-alias-interface-primary-text-color); background:rgba(127,127,127,.12); }
.unread { font-size:10.5px; padding:1px 6px; border-radius:999px; font-weight:600; color:var(--dsw-alias-state-warning-primary); border:1px solid var(--dsw-alias-state-warning-primary); flex-shrink:0; }
.p1 { font-size:11.5px; opacity:.62; margin-top:3px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.p1.dim { opacity:.48; }
.t2 { display:flex; align-items:center; gap:7px; }
.at { font-size:12.5px; opacity:.85; }
.m2 { font-size:11px; opacity:.62; margin-top:2px; }
.nr { font-size:12px; opacity:.78; display:block; white-space:nowrap; }
.sub { font-size:11px; opacity:.6; display:block; margin-top:2px; white-space:nowrap; }
.sel { font-size:11.5px; padding:4px 8px; border-radius:6px; border:1px solid var(--dsw-alias-interface-primary-border-color); color:inherit; display:inline-block; }
.mini { font-size:11.5px; padding:3px 9px; border-radius:6px; cursor:pointer; background:transparent; color:inherit;
  border:1px solid var(--dsw-alias-interface-primary-border-color); white-space:nowrap; flex-shrink:0; }
.mini.hot { color:var(--dsw-alias-state-warning-primary); border-color:var(--dsw-alias-state-warning-primary); }
.mini.warn { color:var(--dsw-alias-error-color); border-color:var(--dsw-alias-error-color); }
.c5 { display:flex; gap:6px; }
.c2 { min-width:0; }
.r2 { display:flex; }
.pill { display:inline-block; font-size:11px; font-weight:600; padding:2px 10px; border-radius:999px; white-space:nowrap; }
.pill.ok { color:var(--dsw-alias-success-color); background:rgba(13,148,88,.12); }
.pill.bad { color:var(--dsw-alias-error-color); background:rgba(244,49,70,.12); }
.err { opacity:.62; font-size:11px; margin-top:4px; line-height:1.5;
  display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
.mono { font-size:12px; opacity:.72; white-space:nowrap; font-family:ui-monospace,Consolas,monospace; }
.dim { opacity:.6; } .sm { font-size:11px; }
.note { margin-top:16px; font-size:12px; opacity:.6; line-height:1.9; }
</style></head><body>
<div class="page">
  <div class="tabs"><span class="tab on">哨兵任务</span><span class="tab">现行脚本</span><span class="tab">历史完成</span><span class="tab">回收站</span></div>

  <h3>① 哨兵任务</h3>
  <p class="hint">这里放的是「到点开一个新会话、把一段固定提示词重跑一遍」的任务。跟「现行脚本」不一样：现行脚本跑的是脚本和命令，这里跑的是会话。</p>
  <div class="bar"><span class="btn">＋ 新建哨兵任务</span><span class="n">共 ${items.length} 条</span><span class="btn">补挂旧会话</span></div>
  <div class="shell">
    <div class="hd g1"><span>任务</span><span>时刻</span><span>下次运行</span><span>主模型</span><span>操作</span></div>
    ${taskRows}
  </div>

  <h3>② 历史完成</h3>
  <p class="hint">这一页只放哨兵任务跑完的记录：每次到点开一个新会话跑一遍就记一条，跑成功、跑失败都记。</p>
  <div class="bar"><span class="btn">近 7 天</span><span class="n">共 ${rows.length} 条运行记录</span></div>
  <div class="shell">
    <div class="hd g2"><span>任务</span><span>结果</span><span>完成时间</span><span>会话</span></div>
    ${histRows}
  </div>

  <p class="note">
    ① <b>表头没有底色</b>（boss 11:5x 第 3 点）—— 靠细字重 + 字距 + 一条下边线区分，表格是一整块。<br>
    ② 结果列改成<b>药丸</b>（跑通绿/失败红），扫一眼就知道哪几行有问题。<br>
    ③ 每行<b>悬停有反馈</b>，看得出哪行能点。<br>
    ④ 「历史完成」里<b>已归档/已删的会话自动剔除</b>（boss 11:5x 第 2 点）。
  </p>
</div>
</body></html>`

const htmlPath = join(OUT_DIR, '_ui_v1.html')
const pngPath = join(OUT_DIR, '哨兵界面_v2_渲染核对_20261021_1150.png')
writeFileSync(htmlPath, html, 'utf8')

try {
  execFileSync(EDGE, ['--headless=new', '--disable-gpu', '--hide-scrollbars',
    `--screenshot=${pngPath}`, '--window-size=1360,1180', htmlPath],
    { stdio: 'pipe', timeout: 60000 })
  console.log('已渲染: ' + pngPath)
  console.log('真实数据：任务 ' + items.length + ' 条，历史 ' + rows.length + ' 条')
} catch (e) {
  console.log('渲染异常: ' + String(e.message).slice(0, 200))
}
