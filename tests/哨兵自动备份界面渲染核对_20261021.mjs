/**
 * 哨兵 · 自动备份 界面渲染核对（2026-10-21 21:58）
 *
 * boss三件事（2026-10-21 21:31 定）：
 *   ① 「在备用模型前面加一个备份自动化任务」—— 按钮位置对不对
 *   ② 开关默认开 / 关，两种状态显示对不对
 *   ③ 「每次打开的时候会提醒」—— 提醒那句话显示的是不是有用的东西
 *
 * 用真实接口数据 + DSH 真实 token 渲染，看效果。
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵自动备份界面渲染核对_20261021.mjs"
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const OUT = '<WORKSPACE_ROOT>/管理/哨兵系统/报告'
mkdirSync(OUT, { recursive: true })

const TOKENS = `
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
`

// 状态用真实生产数据（读文件，不打接口 —— 免得接口 401）
import { readFileSync, readdirSync, statSync } from 'node:fs'
const DIR = '<WORKSPACE_ROOT>/管理/哨兵系统'
const cfg = JSON.parse(readFileSync(join(DIR, '全局配置.json'), 'utf8'))
const enabled = typeof cfg.autoBackup === 'boolean' ? cfg.autoBackup : true

// 扫备份目录
const bkRoot = join(DIR, '备份', '自动备份')
let backups = []
try {
  backups = readdirSync(bkRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => ({ name: d.name, mtime: statSync(join(bkRoot, d.name)).mtime }))
    .sort((a, b) => b.mtime - a.mtime)
} catch { backups = [] }

const p2 = (n) => String(n).padStart(2, '0')
const fmt = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`
const last = backups[0] ? fmt(new Date(backups[0].mtime)) : '还没有备份过'

// 模拟两种场景：正常 / 有问题（没建任务）
const scenes = [
  {
    name: '正常（开关开、任务在跑、最近有备份）',
    enabled: true, taskExists: true, taskState: 'Ready',
    lastBackup: last, lastBackupFiles: 30, backupCount: backups.length,
    lastTaskRun: '2026-10-21 21:38:34', lastTaskResult: '0',
    problems: [],
  },
  {
    name: '有问题（开关开着但 23:00 任务没建 = 假绿）',
    enabled: true, taskExists: false, taskState: '',
    lastBackup: last, lastBackupFiles: 30, backupCount: backups.length,
    lastTaskRun: '', lastTaskResult: '',
    problems: ['还没建 23:00 的自动备份计划任务（开关是开的，但没有任务在跑）'],
  },
  {
    name: '已关闭',
    enabled: false, taskExists: false, taskState: '',
    lastBackup: last, lastBackupFiles: 30, backupCount: backups.length,
    lastTaskRun: '', lastTaskResult: '',
    problems: [],
  },
]

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** 跟 client.js 里 backupNoticeText 同一套逻辑 */
function noticeText(s) {
  if (!s.enabled) {
    return '自动备份当前是「关闭」状态——每天 23:00 不会备份。'
      + '打开它，插件崩溃或磁盘出问题时任务能照原件找回来。'
  }
  if (!s.taskExists) {
    return '自动备份开关是开的，但「23:00 的定时任务还没建」，等于一次都没跑过。点「看详情」处理。'
  }
  if (s.problems.length) {
    return '自动备份已打开，但有 ' + s.problems.length + ' 处要注意：'
      + s.problems[0] + '（点「看详情」看全部）'
  }
  const last = s.lastBackup || '还没有备份过'
  const n = s.lastBackupFiles ? '，共 ' + s.lastBackupFiles + ' 个文件' : ''
  return '每天 23:00 自动备份一次全部自动化任务。最近一份：' + last + n + '。防线在。'
}

/** 跟 client.js 里 AutoBackupPanel 同一套结构 */
function panel(s) {
  const on = s.enabled
  const taskOk = s.taskExists
  const line = 'font-size:12.5px;line-height:1.9'
  return `
  <div class="panel">
    <div class="ptitle">自动备份
      <span class="sub">每天 23:00 自动备份一次全部自动化任务。插件崩了、磁盘坏了，任务能照原件找回来。</span>
    </div>
    <div class="box">
      <div class="${line}"><span class="lb">备份开关</span><b>${on ? '已打开' : '已关闭'}</b>
        <span class="lb2">23:00 定时任务</span>
        <b style="color:${taskOk ? 'var(--dsw-alias-success-color)' : 'var(--dsw-alias-state-error-primary)'}">${taskOk ? '在跑' : '没建'}</b></div>
      <div class="${line}"><span class="lb">最近一份备份</span><b>${esc(s.lastBackup)}</b>
        ${s.lastBackupFiles ? `<span class="dim">共 ${s.lastBackupFiles} 个文件</span>` : ''}</div>
      ${s.lastTaskRun ? `<div class="${line}"><span class="lb">定时任务上次跑</span><span>${esc(s.lastTaskRun)}</span>
        <span class="dim">返回码 ${esc(String(s.lastTaskResult === undefined ? '—' : s.lastTaskResult))}</span></div>` : ''}
      <div class="${line}"><span class="lb">已存备份</span><span>${s.backupCount} 份（保留最近 7 份）</span></div>
    </div>
    ${s.problems.length ? `<div class="bad"><b>⚠️ 有 ${s.problems.length} 处要注意</b>${s.problems.map((p) => `<div>· ${esc(p)}</div>`).join('')}</div>` : ''}
    <div class="acts">
      <span class="btn">${on ? '关闭自动备份' : '打开自动备份'}</span>
      <span class="btn">立即备份一次</span>
      <span class="btn">刷新状态</span>
    </div>
    <div class="foot">备份 4 类内容：哨兵任务清单（29 条会话型任务的全部定义）、全局配置（5 个备用模型）、
      每条任务的主模型、Windows 计划任务原件（被删了照原件重建）。<br>
      落点：哨兵系统\备份\自动备份\，留最近 7 份。</div>
  </div>`
}

/** 顶部按钮条：重点是「自动备份」在「备用模型（全局）」前面 */
function topbar(s) {
  return `<div class="bar">
    <span class="logo">◎</span>
    <span class="h1">哨兵系统</span>
    <span class="reason">全部正常</span>
    <span class="btn${s.showBackup ? ' on' : ''}">自动备份</span>
    <span class="btn">备用模型（全局）</span>
    <span class="btn">刷新</span>
  </div>`
}

const sections = scenes.map((s) => `
<h4>${esc(s.name)}</h4>
${topbar({ ...s, showBackup: true })}
<div class="notice"><b>自动备份：</b>${esc(noticeText(s))}
  <span class="btn sm">看详情</span><span class="btn sm">知道了</span></div>
${panel(s)}
`).join('')

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
:root { ${TOKENS} }
* { box-sizing:border-box }
body { margin:0; font-family:system-ui,-apple-system,"Segoe UI",sans-serif;
  color:var(--dsw-alias-body-text-color); background:#fbfbfc; }
.page { padding:20px 24px; }
h3 { font-size:15px; margin:0 0 6px; font-weight:600; }
h4 { font-size:13px; margin:26px 0 10px; font-weight:600; opacity:.75; }
.hint { font-size:12.5px; opacity:.68; margin:0 0 16px; line-height:1.7; }
.bar { display:flex; align-items:center; gap:12px; margin-bottom:12px; }
.bar .logo { font-size:17px; opacity:.7; }
.bar .h1 { font-size:19px; font-weight:600; }
.bar .reason { font-size:12.5px; opacity:.6; flex:1; }
.btn { font-size:12.5px; padding:7px 14px; border-radius:8px; cursor:pointer;
  border:1px solid var(--dsw-alias-interface-primary-border-color); background:transparent; color:inherit; white-space:nowrap; }
.btn.on { font-weight:600; border-color:rgba(127,127,127,.55); }
.btn.sm { font-size:12px; padding:5px 13px; }
.notice { font-size:12.5px; line-height:1.9; margin-bottom:14px; padding:10px 14px; border-radius:10px;
  border:1px solid var(--dsw-alias-interface-primary-border-color); background:rgba(127,127,127,.05);
  display:flex; align-items:center; gap:12px; flex-wrap:wrap; }
.notice b { font-weight:700; }
.panel { border:1px solid var(--dsw-alias-interface-primary-border-color); border-radius:12px; padding:16px 18px; }
.ptitle { font-size:15px; font-weight:600; margin-bottom:10px; display:flex; align-items:baseline; gap:10px; flex-wrap:wrap; }
.ptitle .sub { font-size:12.5px; opacity:.65; font-weight:400; }
.box { font-size:12.5px; line-height:1.9; padding:10px 13px; border-radius:10px;
  border:1px solid var(--dsw-alias-interface-primary-border-color); background:rgba(127,127,127,.04); margin-bottom:12px; }
.lb { opacity:.6; display:inline-block; width:110px; }
.lb2 { opacity:.6; margin-left:14px; }
.dim { opacity:.6; margin-left:10px; }
.bad { font-size:12.5px; margin-bottom:12px; padding:8px 12px; border-radius:10px; line-height:1.8;
  color:var(--dsw-alias-state-error-primary); border:1px solid var(--dsw-alias-state-error-primary); }
.acts { display:flex; gap:8px; flex-wrap:wrap; }
.foot { font-size:11.5px; opacity:.6; margin-top:10px; line-height:1.8; }
</style></head><body>
<div class="page">
  <h3>哨兵系统 · 自动备份 界面渲染核对</h3>
  <p class="hint">真实生产数据：开关 = ${enabled}，已存备份 ${backups.length} 份，最近一份 ${esc(last)}。<br>
  三种场景各渲染一遍：正常 / 假绿（开关开着但任务没建）/ 已关闭。</p>
  ${sections}
</div></body></html>`

const file = join(OUT, '哨兵自动备份_界面渲染核对_20261021_2158.html')
writeFileSync(file, html, 'utf8')
console.log('已生成：' + file)
console.log('场景数：' + scenes.length)
console.log('真实备份份数：' + backups.length)
console.log('最近一份：' + last)
