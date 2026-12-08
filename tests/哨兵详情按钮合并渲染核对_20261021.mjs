/**
 * 哨兵 · 任务详情浮层 · 合并按钮后的渲染核对（2026-10-21 15:35）
 *
 * boss 15:2x 截图指：「这里应该合并，为一个按钮是编辑。」
 *   原来两个按钮：「会话改名」+「改这条」→ 并排看着挤、也不知道谁管谁。
 *   现在**合并成一个「编辑」**，会话名归到编辑态里管。
 *
 * 这个脚本渲染**两个状态**（只看态 / 编辑态），对照看合并没有漏功能。
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

const OUT_DIR = '<WORKSPACE_ROOT>/管理/哨兵系统/报告'
const EDGE = '<WIN_PROGRAM> Files (x86)/Microsoft/Edge/Application/msedge.exe'
mkdirSync(OUT_DIR, { recursive: true })

const TOKENS = `
  --dsw-alias-bg-layer-2: #ffffff;
  --dsw-alias-label-primary: #1a1c20;
  --dsw-alias-interface-primary-border-color: rgba(127,127,127,.28);
  --dsw-alias-body-text-color: #1a1c20;
  --dsw-alias-success-color: #0d9458;
  --dsw-alias-error-color: #f43146;
  --dsw-alias-state-warning-primary: #e8a33c;
  --dsw-elevation-prominent: 0 3px 8px 0 rgba(0,0,0,.04), 0 0 20px 0 rgba(0,0,0,.05);
`

const BTN = `font-size:12px;padding:4px 11px;border-radius:8px;cursor:pointer;background:transparent;
  color:inherit;border:1px solid rgba(127,127,127,.4);`

/** 只看态：标题栏只有一个「编辑」+「关闭」 */
const viewState = `
  <div class="ph">
    <b>备份治理</b>
    <span class="dim">每天 04:00 · 每天</span>
    <span style="flex:1"></span>
    <button class="btn strong">编辑</button>
    <button class="btn">关闭</button>
  </div>
  <div class="grid">
    <div><i>下次运行：</i>2026-10-22 04:00</div>
    <div><i>上次跑：</i>2026-10-21 04:01:42</div>
    <div><i>跑过几次：</i>1</div>
    <div><i>主模型：</i>（用全局备用链）</div>
    <div class="full"><i>会话名：</i>备份治理</div>
    <div class="full"><i>执行目录：</i><WORKSPACE_ROOT>\\研究\\核心资产\\研究数据库\\scripts</div>
    <div class="full"><i>对应脚本：</i>备份治理</div>
  </div>
  <div class="lbl">固定提示词（每次执行都跑这一段）</div>
  <pre>这是一条定时任务，请照原样执行，不要自己发挥。

## 这条任务是什么
凌晨 04:00 清理过期备份，防堆积撑盘</pre>
  <div class="sec">
    <div class="lbl2">跑过几次（点「看这次」打开那次的对话）</div>
    <div class="runrow"><span>✓</span><span>2026-10-21 04:01:42</span><span style="flex:1"></span><button class="btn">看这次</button></div>
  </div>
`

/** 编辑态：表单 + 「会话名」这一项（合并进来的） */
const editState = `
  <div class="ph">
    <b>改这条任务：</b>备份治理
    <span style="flex:1"></span>
    <button class="btn">取消</button>
  </div>
  <div class="form">
    <label>任务名</label><input value="备份治理">
    <label>运行时刻</label><input value="04:00">
    <label>提示词</label><textarea rows="4">这是一条定时任务，请照原样执行，不要自己发挥。

## 这条任务是什么
凌晨 04:00 清理过期备份，防堆积撑盘</textarea>
    <label>执行目录</label><input value="<WORKSPACE_ROOT>\\研究\\核心资产\\研究数据库\\scripts">
  </div>
  <div class="sec">
    <div class="secH">会话名</div>
    <div class="secT">这条任务跑出来的会话，名字由 DSH 从提示词开头自动截，跟任务名对不上。<br>改成跟任务名一致（备份治理）：</div>
    <button class="btn">改会话名</button>
  </div>
`

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
:root { ${TOKENS} }
* { box-sizing:border-box }
body { margin:0; font-family:system-ui,-apple-system,"Segoe UI",sans-serif; color:var(--dsw-alias-body-text-color); background:#fbfbfc; }
.wrap { padding:22px 20px; }
h3 { font-size:13px; font-weight:600; margin:0 0 10px; opacity:.75; }
.overlay { position:relative; border-radius:12px; border:1px solid var(--dsw-alias-interface-primary-border-color);
  background:var(--dsw-alias-bg-layer-2); box-shadow:var(--dsw-elevation-prominent); padding:18px; margin-bottom:26px; }
.ph { display:flex; align-items:center; gap:10px; margin-bottom:12px; }
.ph b { font-size:13.5px; }
.dim { font-size:12px; opacity:.7; }
.btn { ${BTN} }
.btn.strong { font-weight:600; }
.grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(230px,1fr)); gap:8px 18px; margin-bottom:12px; font-size:12.5px; }
.grid .full { grid-column:1/-1; }
.grid i { opacity:.65; font-style:normal; }
.lbl { font-size:12.5px; opacity:.75; margin-bottom:4px; }
pre { font-size:12px; line-height:1.7; white-space:pre-wrap; margin:0; padding:10px 12px; border-radius:8px;
  border:1px solid rgba(127,127,127,.2); font-family:ui-monospace,Consolas,monospace; background:rgba(127,127,127,.04); }
.sec { margin-top:14px; padding-top:12px; border-top:1px solid rgba(127,127,127,.16); }
.secH { font-size:12.5px; font-weight:600; margin-bottom:6px; }
.secT { font-size:11.5px; opacity:.7; line-height:1.7; margin-bottom:8px; }
.lbl2 { font-size:12.5px; opacity:.75; margin-bottom:6px; }
.runrow { display:flex; align-items:center; gap:10px; font-size:12px; padding:5px 8px; border-radius:7px; }
.form { display:grid; grid-template-columns:90px 1fr; gap:8px 12px; align-items:start; font-size:12.5px; }
.form label { opacity:.65; padding-top:6px; }
.form input, .form textarea { font-size:12.5px; padding:6px 8px; border-radius:7px; width:100%;
  border:1px solid rgba(127,127,127,.4); background:transparent; color:inherit; font-family:inherit; }
.note { font-size:12px; opacity:.6; line-height:1.9; }
</style></head><body>
<div class="wrap">
  <h3>① 只看态（标题栏：<b>编辑</b> + 关闭 —— 原来有两个按钮，已合并）</h3>
  <div class="overlay">${viewState}</div>

  <h3>② 编辑态（会话名归到这里，跟任务设置一起编辑）</h3>
  <div class="overlay">${editState}</div>

  <p class="note">
    ① 标题栏原来两个按钮：「会话改名」+「改这条」→ 并排看着挤、也不知道谁管谁 → <b>合并成一个「编辑」</b>。<br>
    ② 「会话名」本来就是这条任务的一部分（任务名 ↔ 会话名要一致）→ 归到<b>编辑态</b>里管，<b>一件事一个入口</b>。<br>
    ③ 改名功能<b>没删</b>，只是换了个位置（在编辑态里，编辑表单下面）。
  </p>
</div>
</body></html>`

const htmlPath = join(OUT_DIR, '_detail_merge.html')
const pngPath = join(OUT_DIR, '哨兵详情_按钮合并_渲染核对_20261021_1535.png')
writeFileSync(htmlPath, html, 'utf8')
try {
  execFileSync(EDGE, ['--headless=new', '--disable-gpu', '--hide-scrollbars',
    `--screenshot=${pngPath}`, '--window-size=1100,1180', htmlPath],
    { stdio: 'pipe', timeout: 60000 })
  console.log('已渲染: ' + pngPath)
} catch (e) {
  console.log('渲染异常: ' + String(e.message).slice(0, 200))
}
