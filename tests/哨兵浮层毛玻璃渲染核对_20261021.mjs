/**
 * 哨兵浮层毛玻璃 · 真机渲染验证（2026-10-21）
 *
 * 干什么：把浮层改完之后，**用无头浏览器真渲染一遍**，看文字清不清楚。
 *        不是代码审查 —— 是截图看。
 *
 * 为什么不用真 DSH 窗口：页面端 client.js 走模块加载器（不是静态 URL），
 *   扒不出路径；而 DSH 窗口是 Electron、UIA 读不到网页内容。
 *   → 用**同一套 CSS 变量**（从 app.asar 扒的真实值）渲染一个等价浮层，
 *      背后放**有文字的密集内容**（模拟任务列表），看字糊不糊。
 *
 * 怎么跑：node 本文件（会自己起 Edge 无头截图）
 * 产出：哨兵系统\报告\哨兵浮层毛玻璃_渲染核对_20261021_1040.png
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

const OUT_DIR = '<WORKSPACE_ROOT>/管理/哨兵系统/报告'
const EDGE = '<WIN_PROGRAM> Files (x86)/Microsoft/Edge/Application/msedge.exe'
mkdirSync(OUT_DIR, { recursive: true })

// DSH 真实 token（从 app.asar 扒的，浅色主题）
const TOKENS_LIGHT = `
  --dsw-alias-bg-layer-1: #ffffff;
  --dsw-alias-bg-layer-2: #ffffff;
  --dsw-alias-bg-mask-1: #0000003d;
  --dsw-alias-label-primary: #1a1c20;
  --dsw-alias-label-secondary: #5a616b;
  --dsw-alias-interface-primary-border-color: rgba(127,127,127,.28);
  --dsw-alias-interface-secondary-background-color: rgba(127,127,127,.06);
  --dsw-alias-body-text-color: #1a1c20;
  --dsw-alias-success-color: #0d9458;
  --dsw-alias-error-color: #f43146;
  --dsw-mask-blur: blur(28px) saturate(1.7);
  --dsw-menu-backdrop-filter: blur(40px) saturate(150%);
  --dsw-elevation-prominent: 0 3px 8px 0 rgba(0,0,0,.04), 0 0 20px 0 rgba(0,0,0,.05);
`

/** 背后放一堆文字，模拟任务列表（浮层要是半透明，这些字就会透上来糊住） */
function busyBackground() {
  const rows = []
  const names = ['夜间·知识库增量同步', '夜间做梦·记忆沉淀', '备份治理', '语义探针·混入检查',
    'GBrain 九检体检', '晨报·0750', '期权数据日更', '缠论买点·主池', '缠论买点·副池',
    '公告采集', '路径校验', '数据库每日备份', '产业链节点巡检', '池位再平衡']
  names.forEach((n, i) => {
    rows.push(`<div class="row"><span>${n}</span><span>${String(i).padStart(2, '0')}:${(i * 7) % 60} 跑完 · 提示词内容很长很长很长</span></div>`)
  })
  return rows.join('')
}

/** 面板内容（跟真浮层一样：标题栏 + 若干行文字） */
function panelContent() {
  return `
    <div class="ph">
      <span class="pt">每日会话总结</span>
      <span class="ps">每天 11:30 · 每天</span>
      <span style="flex:1"></span>
      <button>会话改名</button><button>改这条</button><button>关闭</button>
    </div>
    <div class="grid">
      <div><i>下次运行：</i>2026-10-21 11:30</div>
      <div><i>上次跑：</i>2026-10-20 23:42:39</div>
      <div><i>跑过几次：</i>4</div>
      <div><i>主模型：</i>MiniMax M3.1 Flash</div>
      <div class="full"><i>执行目录：</i><WORKSPACE_ROOT>\管理</div>
      <div class="full"><i>会话名：</i>每日会话总结</div>
    </div>
    <div class="lbl">固定提示词（每次执行都跑这一段）</div>
    <pre>这是一条定时任务，请照原样执行，不要自己发挥。

## 这条任务是什么
每天 11:30 回顾前一天全部会话，出三问复盘报告（需要修改优化的 / 漏掉的 / 要沉淀成 skill 的）

## 硬要求
1. 原样执行上面那条命令：不要改命令、不要加参数、不要自己重写逻辑
2. 工作目录必须是 <WORKSPACE_ROOT>\\管理\\session-review（脚本靠它定位自己的文件）</pre>
  `
}

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
:root { ${TOKENS_LIGHT} }
* { box-sizing: border-box }
body { margin:0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--dsw-alias-body-text-color); background:#f7f8fa; }
.wrap { display:flex; height:520px; }
/* 背后：密集的任务列表（就是浮层要盖住的东西） */
.bg { flex:1; padding:16px; }
.bg h2 { font-size:15px; margin:0 0 12px }
.row { display:flex; justify-content:space-between; padding:9px 12px; border-radius:8px;
       background: var(--dsw-alias-interface-secondary-background-color);
       border:1px solid var(--dsw-alias-interface-primary-border-color); margin-bottom:6px; font-size:13px; }
.row span:last-child { color:#5a616b; font-size:12px }
/* ── 浮层（改完之后的写法）── */
.overlay { position:fixed; inset:0; z-index:1000;
  background: var(--dsw-alias-bg-mask-1, rgba(0,0,0,.45));
  backdrop-filter: var(--dsw-mask-blur, blur(28px) saturate(1.7));
  -webkit-backdrop-filter: var(--dsw-mask-blur, blur(28px) saturate(1.7));
  display:flex; align-items:center; justify-content:center; padding:24px; }
.panel { width:100%; max-width:860px; max-height:86vh; overflow-y:auto;
  background: var(--dsw-alias-bg-layer-2, #ffffff);
  backdrop-filter: var(--dsw-menu-backdrop-filter, blur(40px) saturate(150%));
  -webkit-backdrop-filter: var(--dsw-menu-backdrop-filter, blur(40px) saturate(150%));
  border:1px solid var(--dsw-alias-interface-primary-border-color, rgba(127,127,127,.16));
  border-radius:14px; padding:18px;
  box-shadow: var(--dsw-elevation-prominent, 0 18px 60px rgba(0,0,0,.35)); }
.ph { display:flex; align-items:center; gap:10px; margin-bottom:10px; }
.pt { font-size:13.5px; font-weight:600; }
.ps { font-size:12px; opacity:.7; }
button { font-size:12px; padding:4px 10px; border-radius:6px; cursor:pointer;
  border:1px solid var(--dsw-alias-interface-primary-border-color); background:transparent; color:inherit; }
.grid { display:grid; grid-template-columns:repeat(2,1fr); gap:8px 18px; margin-bottom:12px; font-size:12.5px; }
.grid .full { grid-column:1/-1; }
.grid i { opacity:.65; font-style:normal; }
.lbl { font-size:12.5px; opacity:.75; margin-bottom:4px; }
pre { font-size:12px; line-height:1.7; white-space:pre-wrap; word-break:break-word; margin:0; padding:10px 12px;
  border-radius:8px; max-height:200px; overflow:auto;
  border:1px solid var(--dsw-alias-interface-primary-border-color);
  font-family: ui-monospace, Consolas, monospace; }
</style></head><body>
<div class="wrap">
  <div class="bg">
    <h2>哨兵任务（25 条）</h2>
    ${busyBackground()}
  </div>
</div>
<div class="overlay">
  <div class="panel">${panelContent()}</div>
</div>
</body></html>`

const htmlPath = join(OUT_DIR, '_frosted_check.html')
const pngPath = join(OUT_DIR, '哨兵浮层毛玻璃_渲染核对_20261021_1040.png')
writeFileSync(htmlPath, html, 'utf8')

try {
  execFileSync(EDGE, [
    '--headless=new', '--disable-gpu', '--hide-scrollbars',
    `--screenshot=${pngPath}`, '--window-size=1400,520',
    htmlPath,
  ], { stdio: 'pipe', timeout: 60000 })
  console.log('已渲染: ' + pngPath)
} catch (e) {
  console.log('渲染报错（Edge 的 stderr 是噪音，不一定失败）：' + String(e.message).slice(0, 200))
  console.log('存在截图？' + (await import('node:fs')).existsSync(pngPath))
}
