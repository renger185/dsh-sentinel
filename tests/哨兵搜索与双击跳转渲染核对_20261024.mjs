/**
 * 哨兵 · 「任务搜索」＋「图标双击跳待办」· 渲染核对（2026-10-24）
 *
 * ⛔ 为什么要有这个（规矩：前端改动必须实跑看效果，不能只看语法）：
 *   boss 22:3x 提了两个新功能：
 *   ① 侧边栏图标**双击/右击** → 跳「待办事项」页；
 *   ② 哨兵任务页的**自定义搜索**（精确 + 模糊）。
 *   这两样都是**看得见的**（按钮位置、搜索框长什么样、搜出来什么样）⇒ 必须出核对稿。
 *
 * ⚠️ 数据是真的：任务清单读生产那份 `哨兵任务.json`；
 *    搜索结果用**生产同一套判据**（`sentinel_search.js`）算，不是造出来的假数据。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵搜索与双击跳转渲染核对_20261024.mjs"
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { filterTasks, matchWhere } from '../plugin/sentinel_search.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT = join(HERE, '..', '报告')

const TOKENS = `
  --dsw-alias-body-text-color: #1f2329;
  --dsw-alias-interface-primary-border-color: rgba(127,127,127,.22);
  --dsw-alias-interface-secondary-background-color: rgba(127,127,127,.07);
  --dsw-alias-interface-primary-text-color: #6b7280;
  --dsw-alias-error-color: #f43146;
  --dsw-alias-success-color: #0d9458;
  --dsw-alias-brand-primary: #2563eb;
`

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// ── 真实任务清单（生产那份）──────────────────────────────────────────
const raw = readFileSync('<WORKSPACE_ROOT>/管理/哨兵系统/哨兵任务.json', 'utf8')
const doc = JSON.parse(raw.replace(/^\uFEFF/, ''))
const TASKS = Array.isArray(doc) ? doc : (doc.items || [])

// ── 侧边栏图标：双击/右击的提示（照代码里的文案）─────────────────────
const lampBad = false
const unread = 3
const tip = '哨兵系统：' + TASKS.length + ' 条任务全部正常'

const sidebarIcon = `
<div class="side">
  <div class="sidehead">① 侧边栏「哨兵」图标（双击 / 右击 → 待办事项）</div>
  <div class="sidecard">
    <span class="beacon ${lampBad ? 'bad' : 'ok'}"></span>
    <span class="sidename">哨兵</span>
    ${unread > 0 ? `<span class="unread">+${unread}</span>` : ''}
  </div>
  <div class="sidenote">
    <b>单击</b>：进「哨兵任务」页（黄灯时进「历史完成」）<br>
    <b>双击</b>：直接跳「待办事项」页<br>
    <b>右击</b>：直接跳「待办事项」页（并屏蔽浏览器自带右键菜单）<br>
    <span class="dim">⚠️ 双击会先触发两次单击 ⇒ 单击延迟 250 毫秒再执行，避免"先跳哨兵任务、再跳待办"闪一下。</span>
  </div>
</div>`

// ── 搜索框（模糊 / 精确 两个状态都画出来）────────────────────────────
function searchPanel(word, exact) {
  const hits = filterTasks(TASKS, word, { exact })
  const rows = hits.map((t) => {
    const w = matchWhere(t, word, { exact })
    return `<div class="row">
      <span class="td name">${esc(t.title || t.id)}</span>
      <span class="td">${esc(t.at || '—')}</span>
      <span class="td">${w ? `<span class="tag">${esc(w)}</span>` : ''}</span>
    </div>`
  }).join('')
  return `
  <div class="panel">
    <div class="panelhead">
      <span class="btn">＋ 新建哨兵任务</span>
      <span class="searchbox">
        <span class="inp">${esc(word)}</span>
        <span class="mode ${exact ? 'on' : ''}">${exact ? '精确' : '模糊'}</span>
        <span class="clr">×</span>
      </span>
      <span class="count">找到 ${hits.length} 条</span>
    </div>
    <div class="grid head"><span>任务</span><span>时间</span><span>命中</span></div>
    ${rows || '<div class="empty">没有任务匹配「' + esc(word) + '」</div>'}
  </div>`
}

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
:root { ${TOKENS} }
* { box-sizing:border-box }
body { margin:0; font-family:system-ui,-apple-system,"Segoe UI",sans-serif;
  color:var(--dsw-alias-body-text-color); background:#fbfbfc; }
.page { padding:20px 24px; }
h3 { font-size:15px; margin:0 0 4px; font-weight:600; }
.hint { font-size:12.5px; opacity:.7; margin:0 0 18px; line-height:1.7; }
.side { margin-bottom:22px; }
.sidehead { font-size:13px; font-weight:700; margin-bottom:8px; }
.sidecard { display:inline-flex; align-items:center; gap:8px; padding:8px 12px;
  border-radius:8px; border:1px solid var(--dsw-alias-interface-primary-border-color);
  background:#fff; }
.beacon { width:30px; height:30px; border-radius:50%; display:inline-block; }
.beacon.ok { background:rgba(13,148,88,.18); border:2px solid var(--dsw-alias-success-color); }
.beacon.bad { background:rgba(244,49,70,.16); border:2px solid var(--dsw-alias-error-color); }
.sidename { font-size:14px; }
.unread { font-size:12px; font-weight:700; padding:1px 7px; border-radius:999px;
  color:var(--dsw-alias-success-color); background:rgba(13,148,88,.14); }
.sidenote { font-size:12.5px; line-height:1.9; margin-top:10px; opacity:.85; }
.dim { opacity:.65; }
.panel { margin-bottom:20px; }
.panelhead { display:flex; align-items:center; gap:10px; margin-bottom:8px; }
.btn { font-size:13px; font-weight:600; padding:6px 12px; border-radius:8px;
  border:1px solid var(--dsw-alias-interface-primary-border-color); background:#fff; }
.searchbox { display:inline-flex; align-items:center; gap:6px;
  border:1px solid var(--dsw-alias-interface-primary-border-color); border-radius:8px;
  padding:2px 4px 2px 8px; background:rgba(127,127,127,.06); }
.inp { font-size:13px; min-width:150px; color:var(--dsw-alias-body-text-color); }
.mode { font-size:11.5px; padding:2px 8px; border-radius:6px; font-weight:400;
  border:1px solid var(--dsw-alias-interface-primary-border-color); background:transparent; }
.mode.on { font-weight:600; background:rgba(127,127,127,.18); }
.clr { font-size:12px; padding:2px 6px; color:var(--dsw-alias-interface-primary-text-color); }
.count { font-size:12px; opacity:.75; }
.grid { display:grid; grid-template-columns: minmax(0,1fr) 110px 150px; gap:8px; }
.grid.head span { font-size:11px; font-weight:700; opacity:.72; padding:8px 12px;
  background:rgba(127,127,127,.07);
  border-bottom:1px solid var(--dsw-alias-interface-primary-border-color); }
.row { display:grid; grid-template-columns: minmax(0,1fr) 110px 150px; gap:8px;
  align-items:center; border-bottom:1px solid var(--dsw-alias-interface-primary-border-color); }
.td { font-size:12.5px; padding:8px 12px; }
.td.name { font-weight:600; }
.tag { font-size:10.5px; font-weight:600; padding:1px 6px; border-radius:999px;
  color:var(--dsw-alias-brand-primary); background:rgba(37,99,235,.1);
  border:1px solid var(--dsw-alias-brand-primary); }
.empty { font-size:13px; opacity:.75; padding:12px; }
</style></head><body>
<div class="page">
  <h3>哨兵 · 任务搜索 ＋ 图标双击跳待办 · 渲染核对</h3>
  <p class="hint">真实生产数据：哨兵任务 ${TASKS.length} 条；搜索结果用**生产同一套判据**（sentinel_search.js）算。</p>
  ${sidebarIcon}
  <div class="sidehead">② 哨兵任务页 · 搜索框（紧跟在「＋ 新建哨兵任务」后面）</div>
  ${searchPanel('体检', false)}
  ${searchPanel('体检', true)}
  ${searchPanel('GBrain', false)}
</div></body></html>`

const file = join(OUT, '哨兵搜索与双击跳转_渲染核对_20261024_2255.html')
writeFileSync(file, html, 'utf8')
console.log('已生成：' + file)
console.log('真实任务 ' + TASKS.length + ' 条')
for (const [w, e] of [['体检', false], ['体检', true], ['GBrain', false]]) {
  console.log('  查询[' + w + '] ' + (e ? '精确' : '模糊') + ' -> ' + filterTasks(TASKS, w, { exact: e }).length + ' 条')
}
