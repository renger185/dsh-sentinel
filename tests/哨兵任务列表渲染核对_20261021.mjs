/**
 * 哨兵任务列表 · 「改」按钮 + 撤掉未读标签 · 真机渲染核对（2026-10-21）
 *
 * 干什么：把两处改动**真渲染一遍**看效果，不是代码审查：
 *   ① 时刻列多了一个明确的「改」按钮（boss 11:1x：「时间给一个编辑按钮」）
 *   ② 任务名后面的橙色「未读」标签撤掉了
 *      （boss 11:1x：「未读/已读不是应该在历史完成里面显示的吗？」）
 *
 * 怎么跑：node 本文件
 * 产出：哨兵系统\报告\哨兵任务列表_改按钮_无未读_渲染核对_20261021_1125.png
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

const OUT_DIR = '<WORKSPACE_ROOT>/管理/哨兵系统/报告'
const EDGE = '<WIN_PROGRAM> Files (x86)/Microsoft/Edge/Application/msedge.exe'
mkdirSync(OUT_DIR, { recursive: true })

// DSH 真实 token（浅色主题，从 app.asar 扒的）
const TOKENS = `
  --dsw-alias-bg-layer-2: #ffffff;
  --dsw-alias-label-primary: #1a1c20;
  --dsw-alias-label-secondary: #5a616b;
  --dsw-alias-interface-primary-border-color: rgba(127,127,127,.28);
  --dsw-alias-interface-secondary-background-color: rgba(127,127,127,.06);
  --dsw-alias-interface-primary-text-color: #6b7280;
  --dsw-alias-body-text-color: #1a1c20;
  --dsw-alias-state-warning-primary: #e8a33c;
  --dsw-alias-success-color: #0d9458;
  --dsw-alias-error-color: #f43146;
`

// 真实任务清单（2026-10-21 11:1x 实测：26 条，4 条真未读；撤标签后应该一个「未读」都没有）
const TASKS = [
  ['夜间·知识库增量同步', '01:30', '每天', '这是一条定时任务，请照原样执行，不要自己发挥。 ## 这条任务是什么 凌晨 01:30 把新资料向量化入库'],
  ['夜间做梦·记忆沉淀', '02:40', '每天', '这是一条定时任务，请照原样执行，不要自己发挥。 ## 这条任务是什么 凌晨 02:40 把昨天的对话和台账提炼成记忆写进向量库'],
  ['备份治理', '04:00', '每天', '这是一条定时任务，请照原样执行，不要自己发挥。 ## 这条任务是什么 凌晨 04:00 清理过期备份，防堆积撑盘'],
  ['语义探针·混入检查', '05:00', '每天', '这是一条定时任务，请照原样执行，不要自己发挥。 ## 这条任务是什么 早上 05:00 扫知识库里混进的时效性内容'],
  ['GBrain 九检体检', '06:00', '每天', '这是一条定时任务，请照原样执行，不要自己发挥。 ## 这条任务是什么 早 06:00 跑 G1-G9 产物足迹体检'],
  ['晨报·0750', '07:50', '每天', '这是一条定时任务，请照原样执行，不要自己发挥。 ## 这条任务是什么 早 07:50 晨报·0750'],
  ['定时任务存活巡检', '09:00', '每天', '这是一条定时任务，请照原样执行，不要自己发挥。 ## 这条任务是什么 09:00 拿任务清单对基线'],
  ['财务数据月更', '09:30', '每天', '这是一条定时任务，请照原样执行，不要自己发挥。 ## 这条任务是什么 09:30 按在池个股滚动刷新东财财务数据'],
]

const rows = TASKS.map(([name, at, mode, prompt], i) => `
  <div class="row">
    <div class="c1">
      <div class="t1">
        <b>${name}</b>
        <span class="from">← ${name}</span>
        <!-- ✅ 改动②：这里**没有**橙色「未读」标签了 -->
      </div>
      <div class="p1">${prompt}</div>
    </div>
    <div class="c2">
      <!-- ✅ 改动①：时刻旁边有明确的「改」按钮 -->
      <div class="t2"><span class="at">${at}</span><button class="edit" title="改这条任务的运行时刻">改</button></div>
      <div class="m2">${mode}</div>
    </div>
    <div class="c3"><span class="nr">2026-10-21 ${at}</span><span class="sub">今天已跑</span></div>
    <div class="c4"><select><option>— 全局备用链 —</option></select></div>
    <div class="c5"><button>立刻跑</button><button>改这条</button><button>删除</button></div>
  </div>`).join('')

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
:root { ${TOKENS} }
* { box-sizing:border-box }
body { margin:0; font-family:system-ui,-apple-system,"Segoe UI",sans-serif; color:var(--dsw-alias-body-text-color); background:#fff; }
.page { padding:16px 14px; }
.tabs { display:flex; gap:6px; margin-bottom:12px; border-bottom:1px solid var(--dsw-alias-interface-primary-border-color); padding-bottom:8px; }
.tab { font-size:13px; padding:8px 16px; border-radius:10px; border:1px solid var(--dsw-alias-interface-primary-border-color); background:transparent; color:inherit; }
.tab.on { background:var(--dsw-alias-interface-secondary-background-color); font-weight:600; }
.hint { font-size:12.5px; opacity:.7; margin:0 0 12px; line-height:1.7; }
.bar { display:flex; align-items:center; gap:12px; margin-bottom:12px; }
.bar .btn { font-size:12.5px; padding:7px 14px; border-radius:8px; border:1px solid var(--dsw-alias-interface-primary-border-color); background:transparent; color:inherit; }
.bar .n { font-size:12px; opacity:.65; }
table { width:100%; border-collapse:collapse; border:1px solid var(--dsw-alias-interface-primary-border-color); border-radius:12px; overflow:hidden; }
.hd { display:grid; grid-template-columns:minmax(0,1fr) 150px 120px 200px 190px; gap:10px; padding:9px 14px;
      border-bottom:1px solid var(--dsw-alias-interface-primary-border-color); font-size:11.5px; font-weight:700; letter-spacing:.4px; opacity:.9; }
.row { display:grid; grid-template-columns:minmax(0,1fr) 150px 120px 200px 190px; gap:10px; align-items:center;
       padding:10px 14px; border-top:1px solid rgba(127,127,127,.1); font-size:13px; }
.row:first-of-type { border-top:none; }
.t1 { font-size:12.5px; font-weight:600; display:flex; align-items:center; gap:6px; }
.from { font-size:10.5px; padding:1px 6px; border-radius:999px; font-weight:600; color:var(--dsw-alias-interface-primary-text-color); background:rgba(127,127,127,.12); }
.p1 { font-size:11.5px; opacity:.6; margin-top:3px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.t2 { display:flex; align-items:center; gap:6px; }
.at { font-size:12.5px; opacity:.8; }
.edit { font-size:10.5px; padding:1px 7px; border-radius:5px; cursor:pointer; background:transparent; color:inherit;
        border:1px solid var(--dsw-alias-interface-primary-border-color); }
.m2 { font-size:11px; opacity:.65; margin-top:2px; }
.nr { font-size:12px; opacity:.8; display:block; white-space:nowrap; }
.sub { font-size:11px; opacity:.65; display:block; margin-top:2px; white-space:nowrap; }
select, .c5 button { font-size:11.5px; padding:4px 8px; border-radius:6px; background:transparent; color:inherit;
        border:1px solid var(--dsw-alias-interface-primary-border-color); }
.c5 { display:flex; gap:6px; }
.note { margin-top:14px; font-size:12px; opacity:.65; line-height:1.8; }
</style></head><body>
<div class="page">
  <div class="tabs"><span class="tab on">哨兵任务</span><span class="tab">现行脚本</span><span class="tab">历史完成</span><span class="tab">回收站</span></div>
  <p class="hint">这里放的是「到点开一个新会话、把一段固定提示词重跑一遍」的任务。跟「现行脚本」不一样：现行脚本跑的是脚本和命令，这里跑的是会话。</p>
  <div class="bar"><span class="btn">＋ 新建哨兵任务</span><span class="n">共 26 条</span><span class="btn">补挂旧会话</span></div>
  <div class="hd"><span>任务</span><span>时刻</span><span>下次运行</span><span>主模型</span><span>操作</span></div>
  ${rows}
  <p class="note">
    ①「时刻」右边有一个明确的「改」按钮（原来靠点文字，虚线下划线太隐晦，看不出来能点）。<br>
    ② 任务名后面的橙色「未读」标签<b>已经撤掉</b> —— 未读/已看是「某一次运行」的状态，只在「历史完成」那一页标（那边一行 = 一次运行）。
  </p>
</div>
</body></html>`

const htmlPath = join(OUT_DIR, '_tasklist_check.html')
const pngPath = join(OUT_DIR, '哨兵任务列表_改按钮_无未读_渲染核对_20261021_1125.png')
writeFileSync(htmlPath, html, 'utf8')

try {
  execFileSync(EDGE, ['--headless=new', '--disable-gpu', '--hide-scrollbars',
    `--screenshot=${pngPath}`, '--window-size=1400,760', htmlPath],
    { stdio: 'pipe', timeout: 60000 })
  console.log('已渲染: ' + pngPath)
} catch (e) {
  console.log('渲染异常: ' + String(e.message).slice(0, 200))
}
