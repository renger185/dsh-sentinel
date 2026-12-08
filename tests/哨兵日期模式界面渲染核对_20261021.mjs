/**
 * 哨兵 · 日期模式重构 界面渲染核对（2026-10-21 23:25）
 *
 * boss 2026-10-21 22:40 / 22:45 提的：
 *   ① 「只做一次不应该放在日期模式下面吗？就是每天上面这里用选择呀」← 维度错位
 *   ② 「下半的『哪些日子跑』，应该是『日期模式自定义』吧？」
 *   ③ 「自定义星期几」
 *   ④ 「农历」（boss 22:59：主要判断生日）
 *   ⑤ 「这些都需要在下方点击时出现说明」
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵日期模式界面渲染核对_20261021.mjs"
 */
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const OUT = '<WORKSPACE_ROOT>/管理/哨兵系统/报告'
mkdirSync(OUT, { recursive: true })

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// 跟 client.js 里 DAY_MODE_HINT 同一套
const HINT = {
  daily: '每天都跑。上面选的时刻就是每天的跑点。',
  once: '只跑一次。到上面的时刻跑一次，跑完就不再排下一次了（任务仍留在清单里，标成「已跑完」）。'
    + '适合「临时做一次」的事，比如一次性补跑、临时核对。',
  trade: '只在 A 股交易日跑（周一至周五，且交易所不开市的那天不跑）。'
    + '判据用研究侧那份交易日历，行情那边重算一次这里就跟着变。',
  holiday: '只在法定工作日跑（周一至周五上班，含周末调休补班日；法定节假日放假的日子不跑）。'
    + '放假安排**要联网拉**（官方每年放一次安排），一年算一次存本地，平时只读本地不联网。'
    + '过了 12 月 30 号会提示你更新一次——明年元旦前别忘了。',
  weekly: '按你勾的星期几跑。适合「每周一三五」这种固定节奏。'
    + '（跟上面的「每天几点」是两回事：那管几点、这管周几。）',
  lunar: '按农历几月几号跑。适合生日、纪念日这类——每年公历日期不一样，但农历是固定的。'
    + '农历换算是**本地算的，不用联网**（断网也能算，覆盖到 2100 年），'
    + '所以这一档没有「数据过期」的问题。',
}

const MODES = [
  { id: 'daily', name: '每天' },
  { id: 'once', name: '只做 1 次' },
  { id: 'trade', name: 'A 股交易日' },
  { id: 'holiday', name: '法定节假日' },
  { id: 'weekly', name: '自定义（星期几）' },
  { id: 'lunar', name: '农历（生日）' },
]

const LUNAR_M = { 1: '正月', 2: '二月', 3: '三月', 4: '四月', 5: '五月', 6: '六月', 7: '七月', 8: '八月', 9: '九月', 10: '十月', 11: '冬月', 12: '腊月' }
const LUNAR_D = { 1: '初一', 15: '十五', 30: '三十' }
const WD = ['一', '二', '三', '四', '五', '六', '日']

function form(mode, opts) {
  const o = opts || {}
  const weekly = o.weekdays || []
  const lm = o.lunarMonth || 1
  const ld = o.lunarDay || 1
  return `
  <div class="box">
    <div class="lbl">什么时候跑（触发方式）</div>
    <div class="row">
      <span class="k on">每天几点</span><span class="k">时间段（区间）</span><span class="k">间隔重复</span>
    </div>
    <div class="grid">
      <label class="inl"><div style="margin-bottom:4px">任务名</div><input value="示例任务" readonly></label>
      <label class="inl"><div style="margin-bottom:4px">每天几点跑</div><input type="time" value="09:00" readonly></label>
    </div>
  </div>
  <div class="box">
    <div class="lbl">哪些日子跑（日期模式）</div>
    ${MODES.map((m) => `<div class="mode ${m.id === mode ? 'on' : ''}">
      <span class="radio ${m.id === mode ? 'on' : ''}"></span>
      <span class="mname">${m.name}</span>
    </div>`).join('')}
    <div class="hintbox">${esc(HINT[mode] || '')}</div>
    ${mode === 'once' ? `<div class="note">这条只会在上面的时刻跑<b>一次</b>。跑完之后它不会再排下一次，但仍留在任务清单里（标成「已跑完」），不会消失。
      ${o.onceDate ? `<div style="margin-top:4px;opacity:.7">已经跑过了：${o.onceDate}（改上面的时刻会清掉这个记录，让它能再跑一次）</div>` : ''}
    </div>` : ''}
    ${mode === 'weekly' ? `<div class="sub">
      <div class="lbl">哪几天跑（至少选一天）</div>
      <div class="row">${[1,2,3,4,5,6,7].map((w) => `<span class="k ${weekly.includes(w) ? 'on' : ''}">周${WD[w-1]}</span>`).join('')}</div>
      ${weekly.length ? '' : '<div class="warn">⚠️ 一天都没选 = 永远不会跑（存的时候会被拦下）</div>'}
    </div>` : ''}
    ${mode === 'lunar' ? `<div class="sub">
      <div class="lbl">农历几月几号（生日、纪念日这类：每年公历日期不一样，但农历固定）</div>
      <div class="row">
        <span class="sel">${LUNAR_M[lm]}</span><span class="sel">${LUNAR_D[ld] || ld + '日'}</span>
        <span class="dim">→ ${LUNAR_M[lm]}${LUNAR_D[ld] || ld + '日'}（每年一次）</span>
      </div>
      <div class="hint2">农历换算是<b>本地算的，不用联网</b>（断网也能算，覆盖到 2100 年）。所以这一档<b>没有"数据过期"的问题</b>——要联网更新的只有「法定节假日」。</div>
    </div>` : ''}
    ${mode === 'holiday' ? `<div class="daybox">
      法定节假日清单：2026 年　休息 33 天、补班 6 天（清单一年算一次，平时只读本地不联网）
      <div class="hint2">⚠️ 放假安排要联网拉（官方每年放一次安排，不联网拿不到明年的）。过了 12 月 30 号会提示你更新——明年元旦前一定要更新一次。</div>
      <div class="row" style="margin-top:6px"><span class="btn sm">重新算一次（联网）</span></div>
    </div>` : ''}
  </div>`
}

const scenes = [
  { name: '「只做 1 次」下沉到下半（boss 22:45 指出维度错位）', mode: 'once', opts: {} },
  { name: '「自定义（星期几）」', mode: 'weekly', opts: { weekdays: [1, 3, 5] } },
  { name: '「农历（生日）」——boss 22:59 澄清主要判断生日', mode: 'lunar', opts: { lunarMonth: 8, lunarDay: 15 } },
  { name: '「法定节假日」——带 12/30 更新提醒说明', mode: 'holiday', opts: {} },
]

const css = `
*{box-sizing:border-box}
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;color:#1a1c20;background:#fbfbfc}
.page{padding:20px 24px}
h3{font-size:15px;margin:0 0 6px;font-weight:600}
h4{font-size:13px;margin:24px 0 10px;font-weight:600;opacity:.75}
.hint{font-size:12.5px;opacity:.68;margin:0 0 16px;line-height:1.7}
.box{background:#fff;border:1px solid rgba(127,127,127,.24);border-radius:10px;padding:14px 16px;max-width:820px;margin-bottom:12px}
.lbl{font-size:12.5px;opacity:.75;margin-bottom:6px}
.row{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:8px}
.k{font-size:12.5px;padding:6px 14px;border-radius:999px;border:1px solid transparent;background:transparent}
.k.on{font-weight:600;border-color:rgba(127,127,127,.55);background:rgba(127,127,127,.12)}
.grid{display:grid;grid-template-columns:1fr 140px;gap:10px 14px;margin-bottom:8px}
.inl{font-size:12.5px;opacity:.75}
input{font-size:12.5px;padding:6px 9px;border-radius:8px;border:1px solid rgba(127,127,127,.4);background:transparent;color:inherit}
.mode{display:flex;align-items:center;gap:8px;padding:6px 10px;margin-bottom:5px;border-radius:8px;
  border:1px solid rgba(127,127,127,.2);font-size:13px}
.mode.on{border-color:rgba(127,127,127,.5);background:rgba(127,127,127,.05)}
.radio{width:13px;height:13px;border-radius:50%;border:1.5px solid rgba(127,127,127,.45);display:inline-block}
.radio.on{border-width:4px;border-color:#3b82f6}
.mname{}
.hintbox{font-size:12px;opacity:.78;line-height:1.85;padding:8px 11px;border-radius:8px;margin:8px 0;
  border:1px solid rgba(127,127,127,.18);background:rgba(127,127,127,.04)}
.note{font-size:12px;line-height:1.9;padding:8px 11px;border-radius:8px;margin:8px 0;border:1px solid rgba(127,127,127,.18)}
.sub{margin-top:8px}
.sel{font-size:12.5px;padding:6px 12px;border-radius:8px;border:1px solid rgba(127,127,127,.4)}
.dim{font-size:12px;opacity:.7}
.hint2{font-size:11.5px;opacity:.7;margin-top:6px;line-height:1.8}
.warn{font-size:11.5px;color:#f43146;margin-top:6px}
.daybox{font-size:12.5px;line-height:1.9;padding:9px 12px;border-radius:8px;margin-top:8px;
  border:1px solid #f43146;color:#f43146}
.btn.sm{font-size:11.5px;padding:4px 10px;border-radius:7px;border:1px solid rgba(127,127,127,.4);display:inline-block}
`

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${css}</style></head><body><div class="page">
<h3>哨兵任务 · 日期模式重构（boss 2026-10-21 22:40 / 22:45 / 22:59）</h3>
<p class="hint">上半「什么时候跑（触发方式）」只剩三档（每天几点 / 时间段 / 间隔重复）；
下半「哪些日子跑（日期模式）」六档，<b>每档下面都有说明</b>。<br>
「只做 1 次」从上半<b>下沉</b>到下半（boss指出那是维度错位：「每天几点」和「每天」本来就是同一件事说了两遍）。</p>
${scenes.map((s) => `<h4>${esc(s.name)}</h4>${form(s.mode, s.opts)}`).join('')}
</div></body></html>`

const file = join(OUT, '哨兵任务_日期模式重构_渲染核对_20261021_2325.html')
writeFileSync(file, html, 'utf8')
console.log('已生成：' + file)
console.log('场景数：' + scenes.length)
