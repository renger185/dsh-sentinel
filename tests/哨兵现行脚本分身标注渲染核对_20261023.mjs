/**
 * 哨兵 · 现行脚本页「分身标注」渲染核对（2026-10-23 00:15）
 *
 * boss 2026-10-22 23:50 定的（排查报告第五节）：
 *   现行脚本页里混着一堆哨兵任务的名字，看着像哨兵任务表被搬进来了。
 *   → 要**标出哪些行是哨兵任务在 Windows 侧留下的分身**，并且**不挂假关联会话**。
 *
 * 本脚本照 client.js 里**改完后的真实结构**渲染，用真实生产数据（20 条 Windows 任务），
 * 出图验证：
 *   ① 分身行有没有「哨兵分身」蓝色徽章
 *   ② 职责列下面有没有「真正的活在哨兵那边（xx:xx）」
 *   ③ 关联会话列分身行是不是显示「在哨兵那边」而不是假会话
 *   ④ 真脚本行**不能**被误标
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵现行脚本分身标注渲染核对_20261023.mjs"
 */
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'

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
  --dsw-alias-interface-secondary-background-color: rgba(127,127,127,.1);
  --dsw-alias-brand-primary: #2563eb;
`

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// ── 真实数据：Windows 任务清单（现场读）──
const tmpJson = join(tmpdir(), 'dsh-win-tasks-render-' + Date.now() + '.json')
const tmpPs = join(tmpdir(), 'dsh-win-tasks-render-' + Date.now() + '.ps1')
const ps1 = [
  '$out = @()',
  "Get-ScheduledTask | Where-Object { $_.TaskPath -eq '\\' } | ForEach-Object {",
  "  $a = ($_.Actions | ForEach-Object { $_.Execute + ' ' + $_.Arguments }) -join ' '",
  "  $i = $null",
  '  $out += [pscustomobject]@{ id=$_.TaskName; cmd=$a; enabled=$_.Settings.Enabled }',
  '}',
  '$out | ConvertTo-Json -Compress | Out-File -LiteralPath "' + tmpJson.replace(/"/g, '`"') + '" -Encoding utf8',
].join('\r\n')
writeFileSync(tmpPs, ps1, 'utf8')
execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmpPs],
  { encoding: 'utf8', maxBuffer: 8 << 20, timeout: 60000 })
let winRows = JSON.parse(readFileSync(tmpJson, 'utf8').replace(/^\uFEFF/, '').trim())
try { execFileSync('powershell', ['-NoProfile', '-Command', "Remove-Item -LiteralPath '" + tmpJson.replace(/'/g, "''") + "','" + tmpPs.replace(/'/g, "''") + "' -ErrorAction SilentlyContinue"]) } catch { /* 忽略 */ }
if (!Array.isArray(winRows)) winRows = [winRows]

// ── 真实数据：哨兵任务清单（算分身）──
const own = JSON.parse(readFileSync('<WORKSPACE_ROOT>/管理/哨兵系统/哨兵任务.json', 'utf8'))
const ownItems = own.items || []

function scriptNames(text) {
  const out = new Set()
  for (const seg of String(text || '').split(/[\s"'`<>;,|]+/)) {
    const s = seg.trim().replace(/^["']|["']$/g, '').replace(/\\/g, '/').split('/').pop().toLowerCase()
    if (s.length >= 5 && /\.(bat|cmd|py|ps1)$/.test(s)) { out.add(s); out.add(s.replace(/\.(bat|cmd|py|ps1)$/, '')) }
  }
  return out
}
function detectTwin(row) {
  const winCmd = String(row.cmd || '').replace(/\s+/g, ' ').trim().toLowerCase()
  if (!winCmd) return null
  const winFiles = new Set()
  for (const m of winCmd.match(/[^"\s]+\.(?:bat|cmd|py|ps1)/g) || []) {
    const b = m.split(/[\\/]/).pop().toLowerCase()
    if (b.length >= 5) winFiles.add(b)
  }
  for (const wf of Array.from(winFiles)) {
    if (!/\.(bat|cmd)$/.test(wf)) continue
    const abs = winCmd.match(new RegExp('[^"\\s]*' + wf.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))?.[0] || ''
    const clean = abs.replace(/^["']|["']$/g, '')
    if (!clean || !clean.includes(':')) continue
    try {
      const txt = readFileSync(clean, 'utf8')
      for (const m of txt.match(/[\w一-鿿\-. ]+\.(?:py|bat|cmd|ps1)/g) || []) {
        const b = m.trim().split(/[\\/]/).pop().toLowerCase()
        if (b.length >= 5) winFiles.add(b)
      }
    } catch { /* 读不到就算了 */ }
  }
  for (const t of ownItems) {
    const blocks = String(t.prompt || '').match(/```[a-z]*\r?\n([\s\S]*?)```/g) || []
    for (const blk of blocks) {
      const inner = blk.replace(/```[a-z]*\r?\n?/g, '').replace(/```/g, '').trim()
      for (const line of inner.split(/[\r\n]+/)) {
        const cleaned = String(line).trim().replace(/^["'`]+|["'`]+$/g, '')
        for (const cand of cleaned.match(/[\w一-鿿\-.]+\.(?:bat|cmd|py|ps1)/gi) || []) {
          const base = cand.split(/[\\/]/).pop().toLowerCase()
          if (base.length < 5) continue
          const noExt = base.replace(/\.(bat|cmd|py|ps1)$/, '')
          let hit = winFiles.has(base)
          if (!hit) { for (const wf of winFiles) { if (wf.replace(/\.(bat|cmd|py|ps1)$/, '') === noExt) { hit = true; break } } }
          if (hit) return { twinOf: t.id, twinAt: t.at }
        }
      }
    }
  }
  return null
}

const ROLE = {
  '夜间·知识库增量同步': '凌晨 01:30 把新资料向量化入库',
  'GBrain 六检体检': '早 06:00 跑 G1-G9 产物足迹体检，异常推企微（由哨兵每日 06:00 开会话跑；2026-10-22 试过搬 Windows 省模型，撞规矩已回滚）',
  '今日项目进度清单': '—',
  '定时任务存活巡检': '09:00 拿任务清单对基线，发现谁被删/被停',
  '产业链节点巡检': '09:30 检查产业链节点数据是否正常',
  '产业链研究排期': '09:40 生成产业链研究计划',
  '数据库护栏巡检': '20:50 查数据库有没有违规写入、字段跑偏',
  'GBrain 夜间做梦记忆沉淀': '—',
}

const KIND = { Daily: '每天', Weekly: '每周', Time: '定时', Logon: '登录时', Boot: '开机时', Monthly: '每月' }

function row(w) {
  const twin = detectTwin(w)
  const enabled = w.enabled === true
  const stateText = enabled ? '待运行' : '已停用'
  const stateColor = enabled ? 'var(--dsw-alias-interface-primary-text-color)' : 'var(--dsw-alias-state-warning-primary)'
  return `<div class="row">
    <span class="td chk"><input type="checkbox"></span>
    <span class="td name">
      <span class="mono">${esc(w.id)}</span>
      ${twin ? `<span class="twin">哨兵分身</span>` : ''}
    </span>
    <span class="td role">
      ${esc(ROLE[w.id] || '—')}
      ${twin ? `<div class="twinline">真正的活在哨兵那边（${esc(twin.twinAt || '—')}）</div>` : ''}
    </span>
    <span class="td">${esc(KIND.Daily)}</span>
    <span class="td">${enabled ? '10-23 07:00' : '<input type="time" value="01:30" readonly>'}</span>
    <span class="td"><span class="pill" style="color:${stateColor};background:rgba(127,127,127,.12)">${stateText}</span></span>
    <span class="td dim">10-23 01:30</span>
    <span class="td dim">${twin ? '在哨兵那边' : '无'}</span>
    <span class="td"><span class="sw ${enabled ? 'on' : ''}"><i></i></span></span>
  </div>`
}

const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
:root { ${TOKENS} }
* { box-sizing:border-box }
body { margin:0; font-family:system-ui,-apple-system,"Segoe UI",sans-serif;
  color:var(--dsw-alias-body-text-color); background:#fbfbfc; }
.page { padding:20px 24px; }
h3 { font-size:15px; margin:0 0 6px; font-weight:600; }
.hint { font-size:12.5px; opacity:.68; margin:0 0 16px; line-height:1.7; }
.title { font-size:15px; font-weight:700; margin-bottom:3px; }
.sub { font-size:12px; opacity:.65; line-height:1.65; }
.rule { border:none; border-top:1px solid var(--dsw-alias-interface-primary-border-color); margin:11px 0 12px; }
.grid { display:grid; grid-template-columns: 34px minmax(0,300px) minmax(0,340px) 70px 88px 84px 118px 150px 200px 26px; gap:8px; }
.head span { font-size:11px; font-weight:700; letter-spacing:.8px; opacity:.72; padding:11px 16px;
  background:var(--dsw-alias-interface-secondary-background-color);
  border-bottom:1px solid var(--dsw-alias-interface-primary-border-color); }
.td { font-size:12.5px; padding:9px 10px; min-width:0; overflow-wrap:anywhere; line-height:1.5;
  border-left:1px solid var(--dsw-alias-interface-primary-border-color); }
.row { display:grid; grid-template-columns: 34px minmax(0,300px) minmax(0,340px) 70px 88px 84px 118px 150px 200px 26px;
  gap:8px; align-items:center; border-bottom:1px solid var(--dsw-alias-interface-primary-border-color); }
.row:last-child { border-bottom:none; }
.mono { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12.5px; }
/* 分身徽章（boss 23:50 要的） */
.twin { margin-left:6px; font-size:10.5px; font-weight:600; padding:1px 7px; border-radius:999px;
  white-space:nowrap; color:var(--dsw-alias-brand-primary);
  border:1px solid var(--dsw-alias-brand-primary); background:rgba(37,99,235,.08); }
.twinline { font-size:11px; margin-top:2px; color:var(--dsw-alias-brand-primary); }
.pill { display:inline-block; font-size:11px; font-weight:600; padding:2px 9px; border-radius:999px; }
.dim { opacity:.75; font-size:12px; }
.chk { padding:9px 4px; }
.sw { position:relative; display:inline-flex; align-items:center; width:38px; height:21px; border-radius:11px;
  background:var(--dsw-alias-interface-primary-border-color); }
.sw.on { background:var(--dsw-alias-success-color); }
.sw i { position:absolute; top:3px; left:3px; width:15px; height:15px; border-radius:50%; background:#fff;
  box-shadow:0 1px 2.5px rgba(0,0,0,.28); }
.sw.on i { left:20px; }
</style></head><body>
<div class="page">
  <h3>哨兵 · 现行脚本页「分身标注」渲染核对</h3>
  <p class="hint">真实生产数据：Windows 根目录任务 ${winRows.length} 条。<br>
  蓝色「哨兵分身」徽章 ＝ 这行是哨兵任务在 Windows 侧留下的分身（已停用，不会双跑）；
  职责列下面那行小蓝字 ＝ 真正的活在哨兵那边；关联会话列 ＝ 分身行不再挂假会话。</p>
  <div class="title">现行脚本</div>
  <div class="sub">只管 Windows 计划任务：看当下跑着什么脚本、状态对不对、上次跑成没成、下次几点跑。</div>
  <hr class="rule">
  <div class="grid head"><span></span><span>任务</span><span>职责</span><span>频率</span><span>时刻</span>
    <span>状态</span><span>下次运行</span><span>关联会话</span><span>操作</span><span></span></div>
  ${winRows.map(row).join('')}
</div></body></html>`

const file = join(OUT, '哨兵现行脚本_分身标注_渲染核对_20261023_0015.html')
writeFileSync(file, html, 'utf8')
const twins = winRows.filter((w) => detectTwin(w))
console.log('已生成：' + file)
console.log('Windows 任务 ' + winRows.length + ' 条 ／ 其中分身 ' + twins.length + ' 条')
for (const t of twins) console.log('   ' + t.id + '  ← ' + detectTwin(t).twinOf)
