/**
 * 哨兵 · 定时关机 弹窗 + 按钮标签 渲染核对（2026-10-21 23:00）
 *
 * boss 2026-10-21 22:45 提的三件事：
 *   ① 「点击后必须以弹窗的形式展示操作界面，不要在当前界面下拉，那样不好看」
 *   ② 「必须支持取消操作，不能点开之后就无法取消」
 *   ③ 「需要在『定时关机』前面显示几点几分将会自动关机，
 *      后面要写上频率（是一次还是每天等），必须把频率写上去」
 *
 * 用真实生产数据渲染，看效果。
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵定时关机弹窗渲染核对_20261021.mjs"
 */
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const OUT = '<WORKSPACE_ROOT>/管理/哨兵系统/报告'
mkdirSync(OUT, { recursive: true })

const TOKENS = `
  --dsw-alias-bg-layer-2: #ffffff;
  --dsw-alias-bg-mask-1: rgba(20,22,26,.5);
  --dsw-mask-blur: blur(28px) saturate(1.7);
  --dsw-menu-backdrop-filter: blur(40px) saturate(150%);
  --dsw-alias-interface-primary-border-color: rgba(127,127,127,.28);
  --dsw-alias-body-text-color: #1a1c20;
  --dsw-alias-success-color: #0d9458;
  --dsw-alias-error-color: #f43146;
  --dsw-alias-state-error-primary: #f43146;
  --dsw-alias-state-warning-primary: #e8a33c;
  --dsw-alias-interface-primary-text-color: #6b7280;
  --dsw-alias-interactive-bg-hover: rgba(127,127,127,.05);
  --dsw-alias-interface-secondary-background-color: rgba(127,127,127,.1);
  --dsw-elevation-prominent: 0 18px 60px rgba(0,0,0,.35);
`

// 真实生产数据
const own = JSON.parse(readFileSync('<WORKSPACE_ROOT>/管理/哨兵系统/哨兵任务.json', 'utf8'))
const tasks = (own.items || []).map((t) => ({
  id: t.id, title: t.title || t.id, at: t.at || '', lastRunAt: t.lastRunAt || '',
}))

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const WD = [{ v: 1, t: '一' }, { v: 2, t: '二' }, { v: 3, t: '三' }, { v: 4, t: '四' },
  { v: 5, t: '五' }, { v: 6, t: '六' }, { v: 7, t: '日' }]
const FREQ = [{ v: 'once', t: '一次' }, { v: 'daily', t: '每天' },
  { v: 'weekly', t: '自定义（星期几）' }, { v: 'workday', t: '法定工作日' }]

/** 跟 client.js 里 shutdownNextText 同一套逻辑 */
function nextLabel(st) {
  if (!st.enabled) return ''
  if (st.nextLabel) return st.nextLabel
  if (st.mode === 'time' && st.at) return st.at + ' 自动关机'
  return ''
}

/** 顶部按钮条：重点是「定时关机」前面那行字 + 按钮顺序 */
function topbar(st) {
  const label = nextLabel(st)
  return `<div class="bar">
    <span class="logo">◎</span>
    <span class="h1">哨兵系统</span>
    <span class="reason">全部正常</span>
    ${label ? `<span class="nextlabel">${esc(label)}</span>` : `<span class="nextlabel dim">定时关机未设置</span>`}
    <span class="btn">定时关机</span>
    <span class="btn">自动备份</span>
    <span class="btn">备用模型（全局）</span>
    <span class="btn">刷新</span>
  </div>`
}

/** 弹窗（照 DSH 原生浮层那套：实色面板 + 毛玻璃遮罩） */
function overlay(inner) {
  return `<div class="mask">
    <div class="panel">${inner}</div>
  </div>`
}

function panel(st, form) {
  const f = form || {}
  const problems = st.problems || []
  const on = st.enabled
  return `
  <div class="ptitle">
    <span class="pt">定时关机</span>
    <span class="psub">到点自动关电脑。关机不可逆，所以默认是关的、默认先演练（只弹通知，不真关）。</span>
    <span class="btn sm">关闭</span>
  </div>
  <div class="box">
    <div><span class="lb">定时关机</span>
      <b style="color:${on ? 'var(--dsw-alias-success-color)' : 'var(--dsw-alias-interface-primary-text-color)'}">${on ? '已打开' : '已关闭'}</b>
      <span class="lb2">模式</span><b>${st.mode === 'task' ? '任务跑完后关机' : '到点关机'}</b></div>
    <div><span class="lb">当前是</span>
      <b style="color:${st.dryRun ? 'var(--dsw-alias-state-warning-primary)' : 'var(--dsw-alias-error-color)'}">${st.dryRun ? '演练（只发通知，不关机）' : '真关机（到点直接关）'}</b></div>
    <div><span class="lb">今天</span><b>${st.todayWillRun ? '会关' : '不关'}</b>
      ${st.todayReason ? `<span class="dim">${esc(st.todayReason)}</span>` : ''}</div>
    ${st.remainMinutes ? `<div><span class="lb">还有</span><b>${st.remainMinutes} 分钟</b>
      <span class="dim">${esc(st.lastResult || '')}</span></div>` : ''}
    ${st.lastResult ? `<div><span class="lb">上次结果</span><span>${esc(st.lastResult)}</span></div>` : ''}
  </div>
  ${problems.length ? `<div class="bad"><b>⚠️ 有 ${problems.length} 处要注意</b>${problems.map((p) => `<div>· ${esc(p)}</div>`).join('')}</div>` : ''}
  <div class="box">
    <div class="lbl">什么时候关</div>
    <div class="row">
      <span class="btn ${f.mode === 'time' ? 'on' : ''}">① 到点关机</span>
      <span class="btn ${f.mode === 'task' ? 'on' : ''}">② 哨兵任务跑完后关机</span>
    </div>
    ${f.mode === 'time' ? `
    <div class="lbl" style="margin-top:12px">关机时刻</div>
    <div class="row"><input type="time" value="${esc(f.at || '23:00')}" readonly></div>` : `
    <div class="lbl" style="margin-top:12px">绑哪条哨兵任务（它跑完后开始倒计时）</div>
    <div class="row">
      <select>
        <option value="">— 选一条任务 —</option>
        ${tasks.slice(0, 8).map((t) => `<option ${f.taskId === t.id ? 'selected' : ''}>${esc(t.title)}（${esc(t.at || '?')}）${t.lastRunAt ? ' · 上次 ' + esc(t.lastRunAt) : ''}</option>`).join('')}
      </select>
      <span class="dim">跑完后过</span><input type="number" value="${f.afterMinutes || 10}" readonly style="width:70px"><span class="dim">分钟关机</span>
    </div>`}
    <div class="lbl" style="margin-top:12px">多久关一次</div>
    <div class="row">${FREQ.map((x) => `<span class="btn ${f.freq === x.v ? 'on' : ''}">${x.t}</span>`).join('')}</div>
    ${f.freq === 'weekly' ? `<div class="row" style="margin-top:8px">${WD.map((w) => {
      const onw = (f.weekdays || []).indexOf(w.v) >= 0
      return `<span class="btn ${onw ? 'on' : ''}" style="padding:5px 12px">周${w.t}</span>`
    }).join('')}</div>` : ''}
    ${f.freq === 'workday' ? `<div class="hint2">法定工作日 = 周一到周五上班，含周末调休补班的日子；法定节假日放假的日子不关。</div>` : ''}
    ${f.freq === 'once' ? `<div class="hint2">只执行一次，执行完就不会再关；要再关得重新打开。</div>` : ''}
    <div class="row" style="margin-top:14px">
      <label><input type="checkbox" ${f.enabled ? 'checked' : ''}>启用定时关机</label>
      <label><input type="checkbox" ${f.dryRun !== false ? 'checked' : ''}>演练模式（只发通知，不真关机）</label>
      <label><input type="checkbox" checked>关掉这个弹窗时，顺带取消这次关机</label>
    </div>
  </div>
  <div class="row">
    <span class="btn">保存设置</span>
    <span class="btn danger">${st.phase === 'countdown' ? '取消这次关机（还剩 ' + (st.remainMinutes || 0) + ' 分钟）' : '取消这次关机'}</span>
    <span class="btn">发一条测试通知</span>
    <span class="btn">立刻演练一次</span>
    <span class="btn">刷新状态</span>
  </div>
  <div class="explain">
    <b>要取消关机，点上面那颗红色的「取消这次关机」——</b>
    关掉这个弹窗（右上角「关闭」/ 按 ESC / 点外面）只是收起界面，
    <b>不会取消已经排好的关机</b>。
    <div class="hint2" style="margin-top:6px;opacity:.8">
      关机流程：到点前 10 分钟弹系统通知 → 到点才真关。通知只是提醒，
      真正的反悔窗口是这个面板上的「取消这次关机」——通知被静音了也能取消。
    </div>
  </div>`
}

const scenes = [
  {
    name: '默认状态（还没设置过）',
    st: {
      enabled: false, dryRun: true, mode: 'time', at: '', freq: 'once',
      todayWillRun: false, todayReason: '', remainMinutes: 0, lastResult: '',
      nextLabel: '', phase: 'idle',
      problems: ['定时关机当前是关闭状态，不会自动关机'],
    },
    form: { enabled: false, dryRun: true, mode: 'time', at: '23:00', freq: 'once', weekdays: [], taskId: '', afterMinutes: 10 },
  },
  {
    name: '设置成功：每天 23:00 关机（按钮前面要显示「23:00 每天自动关机」）',
    st: {
      enabled: true, dryRun: true, mode: 'time', at: '23:00', freq: 'daily',
      todayWillRun: true, todayReason: '每天都关', remainMinutes: 47,
      lastResult: '已排好：今天 23:00 关机（演练模式，不真关）',
      nextLabel: '23:00 每天自动关机', phase: 'armed',
      problems: [],
    },
    form: { enabled: true, dryRun: true, mode: 'time', at: '23:00', freq: 'daily', weekdays: [], taskId: '', afterMinutes: 10 },
  },
  {
    name: '频率是「一次」和「自定义星期几」时，按钮上也要写清频率',
    st: {
      enabled: true, dryRun: false, mode: 'time', at: '22:30', freq: 'weekly',
      todayWillRun: true, todayReason: '今天是周三（在选中的日子里）', remainMinutes: 120,
      lastResult: '', nextLabel: '22:30 周一、周三、周五自动关机', phase: 'armed',
      problems: ['当前是「真关机」模式：到点会直接关掉电脑。第一次建议先在演练模式跑一遍，确认通知能弹出来。'],
    },
    form: { enabled: true, dryRun: false, mode: 'time', at: '22:30', freq: 'weekly', weekdays: [1, 3, 5], taskId: '', afterMinutes: 10 },
  },
  {
    name: '倒计时中：取消按钮要显眼',
    st: {
      enabled: true, dryRun: true, mode: 'task', at: '', freq: 'workday',
      todayWillRun: true, todayReason: '今天是法定工作日（33 天休息日、6 天补班）', remainMinutes: 8,
      lastResult: '「数据库每日备份」已跑完，还有 8 分钟关机',
      nextLabel: '「数据库每日备份」跑完后 10 分钟关机（法定工作日）', phase: 'countdown',
      problems: [],
    },
    form: { enabled: true, dryRun: true, mode: 'task', at: '23:00', freq: 'workday', weekdays: [], taskId: '数据库每日备份', afterMinutes: 10 },
  },
]

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
:root { ${TOKENS} }
* { box-sizing:border-box }
body { margin:0; font-family:system-ui,-apple-system,"Segoe UI",sans-serif;
  color:var(--dsw-alias-body-text-color); background:#f3f4f6; }
.page { padding:20px 24px; }
h3 { font-size:15px; margin:0 0 6px; font-weight:600; }
h4 { font-size:13px; margin:26px 0 10px; font-weight:600; opacity:.75; }
.hint { font-size:12.5px; opacity:.68; margin:0 0 16px; line-height:1.7; }
.bar { display:flex; align-items:center; gap:12px; margin-bottom:12px; }
.bar .logo { font-size:17px; opacity:.7; }
.bar .h1 { font-size:19px; font-weight:600; }
.bar .reason { font-size:12.5px; opacity:.6; flex:1; }
.nextlabel { font-size:12.5px; opacity:.72; white-space:nowrap; }
.nextlabel.dim { opacity:.5; }
.btn { font-size:12.5px; padding:7px 14px; border-radius:8px; cursor:pointer; display:inline-block;
  border:1px solid var(--dsw-alias-interface-primary-border-color); background:transparent; color:inherit; white-space:nowrap; }
.btn.on { font-weight:600; border-color:rgba(127,127,127,.65); }
.btn.sm { font-size:12px; padding:5px 12px; }
.btn.danger { font-weight:600; color:var(--dsw-alias-error-color); border-color:var(--dsw-alias-error-color); }
/* 弹窗：遮罩毛玻璃 + 面板实色（照 DSH 原生那套） */
.mask { position:fixed; inset:0; background:var(--dsw-alias-bg-mask-1);
  backdrop-filter:var(--dsw-mask-blur); -webkit-backdrop-filter:var(--dsw-mask-blur);
  display:flex; align-items:center; justify-content:center; padding:24px; }
.panel { width:100%; max-width:720px; max-height:86vh; overflow-y:auto;
  background:var(--dsw-alias-bg-layer-2); backdrop-filter:var(--dsw-menu-backdrop-filter);
  -webkit-backdrop-filter:var(--dsw-menu-backdrop-filter);
  border:1px solid var(--dsw-alias-interface-primary-border-color); border-radius:14px; padding:18px 20px;
  box-shadow:var(--dsw-elevation-prominent); }
.ptitle { display:flex; align-items:center; gap:10px; margin-bottom:12px; padding-bottom:10px; flex-wrap:wrap;
  border-bottom:1px solid var(--dsw-alias-interface-primary-border-color); }
.pt { font-size:15px; font-weight:600; }
.psub { font-size:12.5px; opacity:.65; flex:1; }
.box { font-size:12.5px; line-height:1.9; padding:10px 13px; border-radius:10px;
  border:1px solid var(--dsw-alias-interface-primary-border-color); background:rgba(127,127,127,.04); margin-bottom:12px; }
.lb { opacity:.6; display:inline-block; width:110px; }
.lb2 { opacity:.6; margin-left:14px; }
.dim { opacity:.6; margin-left:8px; }
.lbl { font-weight:600; margin-bottom:6px; }
.hint2 { font-size:12px; opacity:.65; margin-top:6px; }
.row { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
.bad { font-size:12.5px; margin-bottom:12px; padding:8px 12px; border-radius:10px; line-height:1.8;
  color:var(--dsw-alias-state-error-primary); border:1px solid var(--dsw-alias-state-error-primary); }
.explain { font-size:12.5px; margin-top:12px; padding:9px 12px; border-radius:9px; line-height:1.85;
  border:1px solid var(--dsw-alias-interface-primary-border-color); background:rgba(127,127,127,.06); }
input[type=time], input[type=number], select { font-size:12.5px; padding:6px 9px; border-radius:8px;
  border:1px solid var(--dsw-alias-interface-primary-border-color); background:transparent; color:inherit; }
label { display:flex; align-items:center; gap:7px; font-size:12.5px; cursor:pointer; }
</style></head><body>
<div class="page">
  <h3>哨兵系统 · 定时关机（弹窗形式）渲染核对</h3>
  <p class="hint">真实生产数据：哨兵任务 ${tasks.length} 条。<br>
  四个场景：默认 / 每天 23:00 / 自定义星期几 / 倒计时中。</p>
  ${scenes.map((s) => `<h4>${esc(s.name)}</h4>${topbar(s.st)}${overlay(panel(s.st, s.form))}`).join('')}
</div></body></html>`

const file = join(OUT, '哨兵定时关机_弹窗渲染核对_20261021_2300.html')
writeFileSync(file, html, 'utf8')
console.log('已生成：' + file)
console.log('场景数：' + scenes.length)

// ⚠️ 弹窗是 position:fixed，会盖住整页 —— 四个场景叠在一起截图只能看见最后一个。
//    ⇒ 每个场景**单独出一个 HTML**，各自截一张图。
scenes.forEach((s, i) => {
  const one = html
    .replace(/\$\{scenes\.map[\s\S]*?\.join\(''\)\}/, '')
    .replace('<div class="page">', '<div class="page">')
  const single = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${
    html.match(/<style>([\s\S]*?)<\/style>/)[1]
  }</style></head><body>
<div class="page">
  <h3>场景 ${i + 1}：${esc(s.name)}</h3>
  <p class="hint">上面是插件主界面（按钮那一行），下面是点击「定时关机」后弹出的窗口。</p>
  ${topbar(s.st)}${overlay(panel(s.st, s.form))}
</div></body></html>`
  const f = join(OUT, `哨兵定时关机_弹窗场景${i + 1}_20261021_2300.html`)
  writeFileSync(f, single, 'utf8')
  console.log('  场景 ' + (i + 1) + ' → ' + f)
})
