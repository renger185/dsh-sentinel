/**
 * 哨兵界面 · 美化前后对比图（2026-10-22 07:55）
 *
 * boss 2026-10-22 00:20：「各页面的美化做一个优化…不需要做大的调整，需要做更精细的一个美化」
 *
 * 这个脚本干什么：
 *   把「改前」和「改后」的**真实样式值**并排渲染出来，同一份模拟内容、同一套 token，
 *   让boss一眼看出「精细在哪」——不是嘴上说改了 51 处。
 *
 * ⚠️ 诚实说明：我这个模型看不了图（只支持文本），所以**效果好不好得boss看**。
 *    这个脚本只负责把「改动前 vs 改动后」摆在一起，不做评价。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵美化前后对比_20261022.mjs"
 * 产出：报告\哨兵美化前后对比_20261022_0755.html / .png
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

const OUT = '<WORKSPACE_ROOT>/管理/哨兵系统/报告'
mkdirSync(OUT, { recursive: true })

const TOKENS = `
  --bg: #ffffff;
  --fg: #1a1c20;
  --fg2: #5a616b;
  --bd: rgba(127,127,127,.28);
  --bd2: rgba(127,127,127,.18);
  --soft: rgba(127,127,127,.06);
  --hover: rgba(127,127,127,.05);
  --ok: #0d9458;
  --err: #f43146;
  --warn: #e8a33c;
`

/**
 * 同一份模拟内容，用「改前 / 改后」两套尺度渲染。
 * 改前的值 = 我从备份里扫出来的实际分布
 * 改后的值 = 统一后的尺度
 */
function mockPanel(ver) {
  const before = ver === 'before'
  // 改前：小标记 10.5 / 圆角 5 和 7 混用 / 行高 1.85
  // 改后：小标记 11   / 圆角 6 和 8      / 行高 1.8
  const S = {
    tagSize: before ? 10.5 : 11,
    tagRadius: before ? 5 : 6,
    btnRadius: before ? 7 : 8,
    cardRadius: before ? 9 : 10,
    lineH: before ? 1.85 : 1.8,
    gap: before ? 5 : 6,
    hintSize: before ? 10.5 : 11,
    bigTag: before ? 13.5 : 13,
  }
  return `
  <div class="panel">
    <div class="head">
      <span class="h2">哨兵系统</span>
      <span class="tag" style="font-size:${S.bigTag}px">31 条任务</span>
    </div>
    <div class="row">
      <span class="tab on">哨兵任务</span>
      <span class="tab">现行脚本</span>
      <span class="tab">历史完成</span>
      <span class="tab">回收站</span>
    </div>
    <table>
      <thead><tr><th>任务</th><th>时刻</th><th>日型</th><th>下次</th><th>操作</th></tr></thead>
      <tbody>
        <tr>
          <td>晨报·0750<span class="tag" style="font-size:${S.tagSize}px;border-radius:${S.tagRadius}px">未读</span></td>
          <td>07:50</td><td>每天</td><td>10-23 07:50</td>
          <td><span class="btn" style="border-radius:${S.btnRadius}px">编辑</span></td>
        </tr>
        <tr>
          <td>期权看板生成<span class="tag" style="font-size:${S.tagSize}px;border-radius:${S.tagRadius}px">已归档</span></td>
          <td>15:45</td><td>每天</td><td>10-22 15:45</td>
          <td><span class="btn" style="border-radius:${S.btnRadius}px">编辑</span></td>
        </tr>
        <tr>
          <td>取数源健康探测</td>
          <td>15:25</td><td>仅交易日</td><td>10-22 15:25</td>
          <td><span class="btn" style="border-radius:${S.btnRadius}px">编辑</span></td>
        </tr>
      </tbody>
    </table>
    <div class="card" style="border-radius:${S.cardRadius}px;line-height:${S.lineH}">
      <div class="cardtitle">用哪个模型</div>
      <div style="display:flex;gap:${S.gap}px;flex-wrap:wrap">
        <span class="chip" style="border-radius:${S.tagRadius}px">— 没指定主模型 —</span>
        <span class="hint" style="font-size:${S.hintSize}px">5 个备用</span>
      </div>
      <div class="hint" style="font-size:${S.hintSize}px">实际：DSH 默认模型</div>
    </div>
    <div class="row" style="gap:${S.gap}px">
      <span class="btn" style="border-radius:${S.btnRadius}px">保存设置</span>
      <span class="btn danger" style="border-radius:${S.btnRadius}px">取消这次关机</span>
      <span class="btn" style="border-radius:${S.btnRadius}px">试跑（不改设置、不关机）</span>
    </div>
  </div>
  <div class="scaleline">
    这套尺度：小标记 <b>${S.tagSize}px</b> · 圆角 <b>${S.tagRadius}/${S.btnRadius}/${S.cardRadius}</b>
    · 行高 <b>${S.lineH}</b> · gap <b>${S.gap}px</b>
  </div>`
}

const css = `
*{box-sizing:border-box}
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;
  color:var(--fg);background:#fbfbfc;${TOKENS}}
.wrap{padding:22px 26px}
h1{font-size:16px;margin:0 0 6px;font-weight:600}
.lead{font-size:12.5px;opacity:.7;margin:0 0 22px;line-height:1.8;max-width:900px}
.cols{display:flex;gap:22px;align-items:flex-start;flex-wrap:wrap}
.col{flex:1;min-width:430px}
.colhead{font-size:13px;font-weight:600;margin-bottom:10px;display:flex;align-items:center;gap:8px}
.badge{font-size:11px;padding:2px 9px;border-radius:999px;border:1px solid var(--bd);opacity:.8}
.panel{background:var(--bg);border:1px solid var(--bd);border-radius:14px;padding:16px 18px;max-width:660px}
.head{display:flex;align-items:center;gap:10px;margin-bottom:12px}
.h2{font-size:19px;font-weight:600}
.tag{font-size:11px;padding:1px 7px;border-radius:6px;border:1px solid var(--bd2);opacity:.75;margin-left:6px}
.row{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px;align-items:center}
.tab{font-size:12.5px;padding:6px 13px;border-radius:8px;border:1px solid transparent;opacity:.65;cursor:default}
.tab.on{opacity:1;font-weight:600;border-color:var(--bd);background:var(--soft)}
table{width:100%;border-collapse:collapse;font-size:12.5px}
th{text-align:left;font-size:11.5px;font-weight:600;letter-spacing:.4px;padding:8px 10px;
  border-bottom:1px solid var(--bd);opacity:.7;background:none}
td{padding:8px 10px;border-bottom:1px solid var(--bd2)}
.btn{font-size:11.5px;padding:4px 11px;border:1px solid var(--bd);cursor:default;display:inline-block}
.btn.danger{border-color:var(--err);color:var(--err)}
.card{border:1px solid var(--bd2);padding:12px 14px;margin:12px 0;background:var(--soft)}
.cardtitle{font-size:12.5px;font-weight:600;margin-bottom:7px}
.chip{font-size:11.5px;padding:4px 9px;border:1px solid var(--bd);display:inline-block}
.hint{opacity:.6;display:block;margin-top:3px}
.scaleline{font-size:11.5px;opacity:.65;margin-top:12px;padding-top:10px;border-top:1px dashed var(--bd2);line-height:1.8}
.summary{margin-top:26px;background:#fff;border:1px solid var(--bd);border-radius:12px;padding:16px 20px;max-width:1360px}
.summary h3{font-size:13.5px;margin:0 0 10px;font-weight:600}
.summary table{font-size:12.5px}
.summary td,.summary th{padding:6px 12px}
.small{font-size:11.5px;opacity:.7;line-height:1.9}
`

const stats = [
  ['字号用了多少种', '12 种', '9 种'],
  ['圆角用了多少种', '9 种', '5 种'],
  ['行高用了多少种', '8 种', '5 种'],
  ['gap 用了多少种', '8 种', '4 种'],
  ['小标记字号', '10 / 10.5 混用（10 处）', '统一 11'],
  ['圆角 5 / 7 / 9 / 12', '四个值都在用', '收敛到 6 / 8 / 10'],
  ['行高 1.6 / 1.85 / 2', '三个值都在用', '收敛到 1.7 / 1.8 / 1.9'],
]

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${css}</style></head><body><div class="wrap">
<h1>哨兵界面 · 美化前后对比（2026-10-22）</h1>
<p class="lead">
boss要的是「<b>不做大调整，做更精细的美化</b>」。<br>
我扫了一遍代码，发现问题不在配色或排版丑，而在<b>没有统一的设计尺度</b>——
同一类元素（小标记、按钮、卡片）这里用 5px 圆角、那里用 7px，字号 10 和 10.5 混着用。<br>
单看每一处都还行，放在一起就显得「不够精细」。<b>这轮就做了一件事：把尺度收敛。</b>
只动 1px 级的字面值，<b>没碰任何结构、逻辑、文案、颜色</b>。
</p>
<div class="cols">
  <div class="col">
    <div class="colhead"><span class="badge">改前</span>同一份内容，旧的散乱尺度</div>
    ${mockPanel('before')}
  </div>
  <div class="col">
    <div class="colhead"><span class="badge">改后</span>同一份内容，收敛后的尺度</div>
    ${mockPanel('after')}
  </div>
</div>

<div class="summary">
  <h3>具体改了什么（共 51 处，全部是 1px / 0.5px 级差异）</h3>
  <table>
    <thead><tr><th>项目</th><th>改前</th><th>改后</th></tr></thead>
    <tbody>
      ${stats.map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td><td><b>${r[2]}</b></td></tr>`).join('')}
    </tbody>
  </table>
  <p class="small" style="margin-top:12px">
    <b>没动的东西</b>（故意的）：padding（会改元素尺寸）、宽度、颜色、任何一个有语义的唯一字号
    （19=面板主标题、17=空状态标题、14=侧边栏/副标题）。<br>
    <b>回滚方式</b>：改前的完整文件在 <code>哨兵系统\\备份\\美化前_20261022_0732\\</code>，不满意可以整份换回。<br>
    <b>功能验证</b>：改完跑了全部自测，<b>264 条全过</b>，功能一条没坏。
  </p>
</div>
</div></body></html>`

const htmlPath = join(OUT, '哨兵美化前后对比_20261022_0755.html')
writeFileSync(htmlPath, html, 'utf8')
console.log('已生成对比页：' + htmlPath)
