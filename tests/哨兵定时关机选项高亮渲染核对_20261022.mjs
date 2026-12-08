/**
 * 哨兵 · 定时关机「选项高亮 + 分段美化」渲染核对（2026-10-22 23:30）
 *
 * boss 2026-10-22 23:15 提的三条：
 *   ① 新建哨兵任务按钮要向左对齐
 *   ② 定时关机里的选项不够清晰，不知道自己选的是哪个 → 要有颜色提示
 *   ③ 界面尽量做美化一点
 *
 * 本脚本照 client.js 里**改完后的真实结构**渲染，用真实生产数据，
 * 出两张图：浅色主题 + 深色主题（**验证主色在两套主题下都清楚**）。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵定时关机选项高亮渲染核对_20261022.mjs"
 */
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const OUT = '<WORKSPACE_ROOT>/管理/哨兵系统/报告'
mkdirSync(OUT, { recursive: true })

// ── 两套主题（照 DSH 的真实取值）──
const LIGHT = `
  --dsw-alias-bg-layer-2: #ffffff;
  --dsw-alias-interface-primary-border-color: rgba(127,127,127,.28);
  --dsw-alias-body-text-color: #1a1c20;
  --dsw-alias-success-color: #0d9458;
  --dsw-alias-error-color: #f43146;
  --dsw-alias-state-error-primary: #f43146;
  --dsw-alias-state-warning-primary: #e8a33c;
  --dsw-alias-interface-primary-text-color: #6b7280;
  --dsw-alias-interactive-bg-hover: rgba(127,127,127,.05);
  --dsw-alias-interface-secondary-background-color: rgba(127,127,127,.1);
  --dsw-alias-brand-primary: #2563eb;
`
const DARK = `
  --dsw-alias-bg-layer-2: #1a1c20;
  --dsw-alias-interface-primary-border-color: rgba(255,255,255,.16);
  --dsw-alias-body-text-color: #f9fafb;
  --dsw-alias-success-color: #2fbf7d;
  --dsw-alias-error-color: #f43146;
  --dsw-alias-state-error-primary: #f43146;
  --dsw-alias-state-warning-primary: #e8a33c;
  --dsw-alias-interface-primary-text-color: #9ca3af;
  --dsw-alias-interactive-bg-hover: rgba(255,255,255,.05);
  --dsw-alias-interface-secondary-background-color: rgba(255,255,255,.1);
  --dsw-alias-brand-primary: #7aa7ff;
`

// 真实生产数据：哨兵任务清单
const own = JSON.parse(readFileSync('<WORKSPACE_ROOT>/管理/哨兵系统/哨兵任务.json', 'utf8'))
const tasks = (own.items || []).map((t) => ({
  id: t.id, title: t.title || t.id, at: t.at || '', lastRunAt: t.lastRunAt || '',
}))

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&').replace(/</g, '<').replace(/>/g, '>')

const WD = [{ v: 1, t: '一' }, { v: 2, t: '二' }, { v: 3, t: '三' }, { v: 4, t: '四' },
  { v: 5, t: '五' }, { v: 6, t: '六' }, { v: 7, t: '日' }]
const FREQ = [{ v: 'once', t: '一次' }, { v: 'daily', t: '每天' },
  { v: 'weekly', t: '自定义（星期几）' }, { v: 'workday', t: '法定工作日' }]
const FREQ_HINT = {
  once: '只关一次，关完就不再关；要再关得重新打开。',
  daily: '每天都关一次。',
  weekly: '只在你勾选的那几个星期几关。',
  workday: '只在法定工作日关（周末和放假日不关，补班日照关）。',
}

/** 照 client.js 的 SegChoice：选中＝主色文字＋主色加粗边框＋✓对勾 */
function segChoice(options, value) {
  return `<div class="seg">${options.map((x) => {
    const on = value === x.v
    return `<span class="chip ${on ? 'on' : ''}">${on ? '<b class="tick">✓</b>' : ''}${esc(x.t)}</span>`
  }).join('')}</div>`
}

/** 照 client.js 的 SwitchRow */
function switchRow(title, hint, on, tone) {
  return `<div class="srow">
    <div class="srow-l"><div class="srow-t">${esc(title)}</div><div class="srow-h">${esc(hint)}</div></div>
    <span class="pill" style="color:${tone.color};background:${tone.bg}">${esc(tone.text)}</span>
    <span class="sw ${on ? 'on' : ''}"><i></i></span>
  </div>`
}

function segBlock(title, inner) {
  return `<div class="segbox"><span class="segbar"></span><div class="segtitle">${esc(title)}</div>${inner}</div>`
}

function panel(st, f) {
  const on = st.enabled
  const problems = st.problems || []
  const modeText = f.mode === 'task'
    ? '已选：② 等某条哨兵任务跑完，再等下面那个分钟数，然后关机。'
    : '已选：① 到下面那个时刻就关机。'
  const freqText = '已选：' + (FREQ.find((x) => x.v === f.freq) || {}).t + ' —— ' + (FREQ_HINT[f.freq] || '')
  return `
  <div class="panel">
    <div class="ptitle">定时关机
      <span class="sub">到点自动关电脑。关机不可逆，所以默认是关的、默认先演练（只弹通知，不真关）。</span>
      <span class="close">关闭</span>
    </div>
    <div class="box">
      <div><span class="lb">定时关机</span>
        <b style="color:${on ? 'var(--dsw-alias-success-color)' : 'var(--dsw-alias-interface-primary-text-color)'}">${on ? '已打开' : '已关闭'}</b>
        <span class="lb2">模式</span><b>${st.mode === 'task' ? '任务跑完后关机' : '到点关机'}</b></div>
      <div><span class="lb">当前是</span>
        <b style="color:${st.dryRun ? 'var(--dsw-alias-state-warning-primary)' : 'var(--dsw-alias-error-color)'}">${st.dryRun ? '演练（只发通知，不关机）' : '真关机（到点直接关）'}</b></div>
      <div><span class="lb">今天</span><b>${st.todayWillRun ? '会关' : '不关'}</b>
        ${st.todayReason ? `<span class="dim">${esc(st.todayReason)}</span>` : ''}</div>
    </div>
    ${problems.length ? `<div class="bad"><b>⚠️ 有 ${problems.length} 处要注意</b>${problems.map((p) => `<div>· ${esc(p)}</div>`).join('')}</div>` : ''}

    ${segBlock('什么时候关', `
      ${segChoice([{ v: 'time', t: '① 到点关机' }, { v: 'task', t: '② 哨兵任务跑完后关机' }], f.mode)}
      <div class="pickline">${esc(modeText)}</div>
      ${f.mode === 'time' ? `
        <div class="lbl" style="margin-top:10px">关机时刻</div>
        <input type="time" value="${esc(f.at || '23:00')}" readonly>` : `
        <div class="lbl" style="margin-top:10px">绑哪条哨兵任务（它跑完后开始倒计时）</div>
        <select><option value="">— 选一条任务 —</option>
          ${tasks.slice(0, 8).map((t) => `<option ${f.taskId === t.id ? 'selected' : ''}>${esc(t.title)}（${esc(t.at || '?')}）</option>`).join('')}
        </select>
        <div class="row" style="margin-top:8px"><span class="dim">跑完后过</span><input type="number" value="${f.afterMinutes || 10}" readonly style="width:70px"><span class="dim">分钟关机</span></div>`}
    `)}

    ${segBlock('多久关一次', `
      ${segChoice(FREQ, f.freq)}
      <div class="pickline">${esc(freqText)}</div>
      ${f.freq === 'weekly' ? `<div class="row" style="margin-top:8px">${WD.map((w) => {
        const sel = (f.weekdays || []).indexOf(w.v) >= 0
        return `<span class="chip ${sel ? 'on' : ''}">${sel ? '<b class="tick">✓</b>' : ''}周${w.t}</span>`
      }).join('')}</div>` : ''}
      ${f.freq === 'weekly' && !(f.weekdays || []).length ? `<div class="warnline">⚠️ 一天都没选 = 永远不会关。</div>` : ''}
    `)}

    ${segBlock('开关', `
      ${switchRow('启用定时关机', '关掉就完全不动电脑，到点也不会关。', f.enabled === true,
        f.enabled === true ? { text: '已打开', color: 'var(--dsw-alias-success-color)', bg: 'rgba(13,148,88,.14)' }
          : { text: '已关闭', color: 'var(--dsw-alias-interface-primary-text-color)', bg: 'rgba(127,127,127,.12)' })}
      ${switchRow('演练模式（只发通知，不真关机）', '开着＝到点只弹通知，电脑不关。关掉＝到点真关，不可逆。', f.dryRun !== false,
        f.dryRun !== false ? { text: '演练中', color: 'var(--dsw-alias-state-warning-primary)', bg: 'rgba(232,163,60,.14)' }
          : { text: '真关机', color: 'var(--dsw-alias-error-color)', bg: 'rgba(244,49,70,.14)' })}
      ${switchRow('关掉这个弹窗时，顺带取消这次关机', '正有倒计时在跑时，关闭弹窗默认顺手把这次关机也取消掉。只想收界面、保留关机计划，就把它关掉。', true,
        { text: '会取消', color: 'var(--dsw-alias-success-color)', bg: 'rgba(13,148,88,.14)' })}
      ${f.dryRun === false ? `<div class="warnline">⚠️ 演练模式已关：到点会真的关掉电脑，正在跑的东西会被打断。确定再保存。</div>` : ''}
    `)}

    <div class="btnrow">
      <span class="btn primary">保存设置</span>
      <span class="btn">试跑（不改设置、不关机）</span>
      <span class="btn">发一条测试通知</span>
      <span class="btn">立刻演练一次</span>
      <span class="btn">刷新状态</span>
    </div>
    <div class="danger">
      <div class="danger-l"><b>要取消关机，点右边这颗红色按钮。</b>
        <div class="dim2">关掉这个弹窗（右上角「关闭」/ 按 ESC / 点外面）只是收起界面，不会取消已经排好的关机。</div></div>
      <span class="btn red">取消这次关机</span>
    </div>
    <div class="foot">关机流程：到点前 10 分钟弹系统通知 → 到点才真关。通知只是提醒，
      真正的反悔窗口是这个面板上的「取消这次关机」——通知被静音了也能取消。</div>
  </div>`
}

/** 哨兵任务页的标题栏（验证「新建哨兵任务」左对齐） */
function ownTasksHeader() {
  return `<div class="ownhead">
    <div class="ownhead-t">哨兵任务</div>
    <div class="ownhead-s">「到点开一个新会话、把一段固定提示词重跑一遍」的任务。跟「现行脚本」不一样：现行脚本跑的是脚本和命令，这里跑的是会话。</div>
    <hr>
    <div class="owntools"><span class="count">共 ${tasks.length} 条</span><span class="btn primary">＋ 新建哨兵任务</span></div>
  </div>`
}

const scenes = [
  {
    name: '默认状态（关闭 + 演练 + 一次）',
    st: { enabled: false, dryRun: true, mode: 'time', todayWillRun: false,
      todayReason: '定时关机当前是关闭状态，不会自动关机', problems: ['定时关机当前是关闭状态，不会自动关机'] },
    form: { enabled: false, dryRun: true, mode: 'time', at: '23:00', freq: 'once', weekdays: [], taskId: '', afterMinutes: 10 },
  },
  {
    name: '模式一 · 到点关机 · 每天 · 23:30',
    st: { enabled: true, dryRun: true, mode: 'time', todayWillRun: true,
      todayReason: '每天都关', problems: [] },
    form: { enabled: true, dryRun: true, mode: 'time', at: '23:30', freq: 'daily', weekdays: [], taskId: '', afterMinutes: 10 },
  },
  {
    name: '模式二 · 绑哨兵任务 · 自定义周一三五',
    st: { enabled: true, dryRun: true, mode: 'task', todayWillRun: true,
      todayReason: '今天是法定工作日', problems: [] },
    form: { enabled: true, dryRun: true, mode: 'task', at: '23:00', freq: 'weekly', weekdays: [1, 3, 5], taskId: '数据库每日备份', afterMinutes: 10 },
  },
  {
    name: '真关机模式（红色警示）',
    st: { enabled: true, dryRun: false, mode: 'time', todayWillRun: true,
      todayReason: '今天是周三（在选中的日子里）', problems: ['当前是「真关机」模式：到点会直接关掉电脑。'] },
    form: { enabled: true, dryRun: false, mode: 'time', at: '22:30', freq: 'weekly', weekdays: [1, 3, 5], taskId: '', afterMinutes: 10 },
  },
]

function htmlFor(tokens, title, dark) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
:root { ${tokens} }
* { box-sizing:border-box }
body { margin:0; font-family:system-ui,-apple-system,"Segoe UI",sans-serif;
  color:var(--dsw-alias-body-text-color); background:${dark ? '#111318' : '#fbfbfc'}; }
.page { padding:20px 24px; }
h3 { font-size:15px; margin:0 0 6px; font-weight:600; }
h4 { font-size:13px; margin:26px 0 10px; font-weight:600; opacity:.75; }
.dim2 { opacity:.72; margin-top:2px; font-size:12px; }
.badge { display:inline-block; font-size:11px; padding:1px 8px; border-radius:999px; margin-left:8px;
  background:rgba(37,99,235,.14); color:var(--dsw-alias-brand-primary); font-weight:600; }

.panel { border:1px solid var(--dsw-alias-interface-primary-border-color); border-radius:12px;
  padding:16px 18px; margin-bottom:14px; }
.ptitle { font-size:15px; font-weight:600; margin-bottom:12px; display:flex; align-items:baseline; gap:10px; flex-wrap:wrap;
  padding-bottom:10px; border-bottom:1px solid var(--dsw-alias-interface-primary-border-color); }
.ptitle .sub { font-size:12.5px; opacity:.65; font-weight:400; flex:1; }
.ptitle .close { font-size:12.5px; padding:5px 12px; border-radius:8px;
  border:1px solid var(--dsw-alias-interface-primary-border-color); }
.box { font-size:12.5px; line-height:1.9; padding:10px 13px; border-radius:10px;
  border:1px solid var(--dsw-alias-interface-primary-border-color);
  background:var(--dsw-alias-interface-secondary-background-color); margin-bottom:12px; }
.lb { opacity:.6; display:inline-block; width:110px; }
.lb2 { opacity:.6; margin-left:14px; }
.dim { opacity:.6; margin-left:8px; }
.lbl { font-weight:600; margin-bottom:6px; }
.hint2 { font-size:12px; opacity:.65; margin-top:6px; }
.warnline { font-size:12px; color:var(--dsw-alias-state-error-primary); margin-top:6px; }
.row { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
.bad { font-size:12.5px; margin-bottom:12px; padding:8px 12px; border-radius:10px; line-height:1.8;
  color:var(--dsw-alias-state-error-primary); border:1px solid var(--dsw-alias-state-error-primary); }

/* ── 分段块（boss要的「一段一块」）── */
.segbox { position:relative; padding:13px 15px 15px 17px; margin-bottom:13px; border-radius:11px;
  border:1px solid var(--dsw-alias-interface-primary-border-color);
  background:var(--dsw-alias-interface-secondary-background-color); }
.segbar { position:absolute; left:0; top:11px; bottom:11px; width:3px; border-radius:0 3px 3px 0;
  background:var(--dsw-alias-brand-primary); }
.segtitle { font-size:12px; font-weight:700; letter-spacing:.5px; opacity:.7; margin-bottom:9px; }

/* ── 选项按钮：选中＝主色＋✓（boss要的「颜色提示」）── */
.seg { display:flex; gap:8px; flex-wrap:wrap; margin-bottom:10px; }
.chip { font-size:12.5px; padding:7px 14px; border-radius:9px; cursor:pointer; display:inline-flex;
  align-items:center; gap:6px; color:var(--dsw-alias-body-text-color);
  border:1px solid var(--dsw-alias-interface-primary-border-color); background:transparent; }
.chip.on { font-weight:600; color:var(--dsw-alias-brand-primary);
  border:1.5px solid var(--dsw-alias-brand-primary); }
.tick { font-size:11px; font-weight:700; line-height:1; }
.pickline { font-size:12px; line-height:1.7; color:var(--dsw-alias-brand-primary); margin-top:7px; }

/* ── 开关行 ── */
.srow { display:flex; align-items:center; gap:12px; padding:10px 13px; border-radius:10px;
  border:1px solid var(--dsw-alias-interface-primary-border-color);
  background:var(--dsw-alias-interface-secondary-background-color); margin-bottom:9px; }
.srow-l { flex:1; min-width:0; }
.srow-t { font-size:13px; font-weight:600; }
.srow-h { font-size:11.5px; opacity:.68; margin-top:2px; line-height:1.6; }
.pill { font-size:11.5px; font-weight:600; white-space:nowrap; padding:3px 10px; border-radius:999px; }
.sw { position:relative; display:inline-flex; align-items:center; width:38px; height:21px; border-radius:11px;
  background:var(--dsw-alias-interface-primary-border-color); flex-shrink:0; }
.sw.on { background:var(--dsw-alias-success-color); }
.sw i { position:absolute; top:3px; left:3px; width:15px; height:15px; border-radius:50%;
  background:#fff; box-shadow:0 1px 2.5px rgba(0,0,0,.28); }
.sw.on i { left:20px; }

/* ── 按钮分组 ── */
.btnrow { display:flex; gap:10px; flex-wrap:wrap; align-items:center; margin-top:14px; }
.btn { font-size:12.5px; padding:7px 16px; border-radius:8px; cursor:pointer; display:inline-block;
  border:1px solid var(--dsw-alias-interface-primary-border-color); background:transparent;
  color:var(--dsw-alias-body-text-color); white-space:nowrap; }
.btn.primary { font-weight:700; font-size:13px; padding:9px 20px; border-radius:9px;
  border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-brand-primary); }
.btn.red { font-weight:700; color:var(--dsw-alias-error-color); border-color:var(--dsw-alias-error-color); }
.danger { margin-top:12px; padding:11px 13px; border-radius:10px; display:flex; align-items:center; gap:12px;
  flex-wrap:wrap; border:1px solid var(--dsw-alias-error-color); background:rgba(244,49,70,.06); }
.danger-l { flex:1; min-width:0; font-size:12.5px; line-height:1.7; }
.danger-l b { color:var(--dsw-alias-error-color); }
.foot { font-size:11.5px; opacity:.6; margin-top:10px; line-height:1.8; padding:9px 12px; border-radius:10px;
  border:1px solid var(--dsw-alias-interface-primary-border-color);
  background:var(--dsw-alias-interface-secondary-background-color); }

/* ── 哨兵任务页标题栏（验证左对齐）── */
.ownhead { border:1px solid var(--dsw-alias-interface-primary-border-color); border-radius:10px;
  padding:14px 16px; margin-bottom:14px; }
.ownhead-t { font-size:15px; font-weight:700; }
.ownhead-s { font-size:12px; opacity:.65; margin-top:3px; line-height:1.65; }
.ownhead hr { border:none; border-top:1px solid var(--dsw-alias-interface-primary-border-color); margin:11px 0 10px; }
.owntools { display:flex; align-items:center; gap:10px; }
.count { font-size:12px; opacity:.65; }
</style></head><body>
<div class="page">
  <h3>${esc(title)}</h3>
  <h4>哨兵任务页 · 标题栏（「＋ 新建哨兵任务」左对齐）</h4>
  ${ownTasksHeader()}
  ${scenes.map((s) => `<h4>${esc(s.name)}</h4>${panel(s.st, s.form)}`).join('')}
</div></body></html>`
}

const fileLight = join(OUT, '哨兵定时关机_选项高亮_浅色_20261022_2330.html')
const fileDark = join(OUT, '哨兵定时关机_选项高亮_深色_20261022_2330.html')
writeFileSync(fileLight, htmlFor(LIGHT, '哨兵 · 定时关机 选项高亮（浅色主题）', false), 'utf8')
writeFileSync(fileDark, htmlFor(DARK, '哨兵 · 定时关机 选项高亮（深色主题）', true), 'utf8')
console.log('已生成：')
console.log('  ' + fileLight)
console.log('  ' + fileDark)
console.log('场景数：' + scenes.length + ' ／ 真实任务数：' + tasks.length)
