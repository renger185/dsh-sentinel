/**
 * 「操作」列挪到「主模型」列前面（2026-10-21 20:50）
 *
 * boss 20:48：「哨兵任务界面操作列放在主模型列前面」
 *
 * 原顺序：任务 → 运行状态 → 时间 → 下次运行 → **主模型 → 操作**
 * 新顺序：任务 → 运行状态 → 时间 → 下次运行 → **操作 → 主模型**
 *
 * 要改三处：
 *   ① 表头（两个 span 换位 + 文字不变）
 *   ② 数据行（主模型那块 h('span', null, ...) 与操作那块 h('span', {display:'flex',gap:6}, ...) 换位）
 *   ③ 网格列宽（180px 主模型 / 176px 操作 → 176px 操作 / 180px 主模型）
 */
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'

const FILE = '<WORKSPACE_ROOT>/管理/哨兵系统/plugin/client.js'
const p2 = (n) => String(n).padStart(2, '0')
const d = new Date()
const tag = d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate())
  + '_' + p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds())
copyFileSync(FILE, join('<WORKSPACE_ROOT>/管理/哨兵系统/plugin/_archive', 'client_操作列换位前_' + tag + '.js'))

let src = readFileSync(FILE, 'utf8')
const before = src.length

// ── ① 表头：把「主模型」「操作」两个 span 换成「操作」「主模型」 ──
const headOld = `            h('span', { style: TABLE.head }, '下次运行'),
            h('span', { style: TABLE.head }, '主模型'),
            h('span', { style: TABLE.head }, '操作'),`
const headNew = `            h('span', { style: TABLE.head }, '下次运行'),
            // ⚠️ 2026-10-21 20:4x boss：「哨兵任务界面操作列放在主模型列前面」
            h('span', { style: TABLE.head }, '操作'),
            h('span', { style: TABLE.head }, '主模型'),`
if (!src.includes(headOld)) { console.log('❌ 表头没匹配上，停下'); process.exit(1) }
src = src.replace(headOld, headNew)
console.log('① 表头已换位')

// ── ② 数据行：主模型块 与 操作块 换位 ──
const modelStartMark = `              // 主模型：留空 = 用全局备用链（限流了自动换下一个）
              h('span', null,`
const modelStart = src.indexOf(modelStartMark)
if (modelStart < 0) { console.log('❌ 找不到主模型块'); process.exit(1) }
// 主模型块结束：它后面紧跟操作块的起点
const opStartMark = `              h('span', { style: { display: 'flex', gap: 6 } },
                h('button', {
                  disabled: busy !== '',
                  onClick: async () => {
                    const ok = await send({ op: 'runNow', id: t.id }, 'run:' + t.id);`
const opStart = src.indexOf(opStartMark, modelStart)
if (opStart < 0) { console.log('❌ 找不到操作块'); process.exit(1) }

const modelBlock = src.slice(modelStart, opStart)          // 主模型整块（含尾随换行）
// 操作块结束：`            )),` （行尾，两个右括号 + 逗号）
const opEndMark = `            )),`
const opEnd = src.indexOf(opEndMark, opStart)
if (opEnd < 0) { console.log('❌ 找不到操作块结尾'); process.exit(1) }
const opBlock = src.slice(opStart, opEnd + opEndMark.length) + '\n'

// 拼装：操作块放前面，主模型块放后面
src = src.slice(0, modelStart) + opBlock + modelBlock + src.slice(opEnd + opEndMark.length + 1)
console.log('② 数据行已换位（操作 → 主模型）')

// ── ③ 网格列宽：180 176 → 176 180 ──
src = src.replace(
  "gridTemplateColumns: 'minmax(0,1fr) 96px 150px 110px 180px 176px'",
  "gridTemplateColumns: 'minmax(0,1fr) 96px 150px 110px 176px 180px'")
console.log('③ 列宽已对调：任务(自适应) / 状态96 / 时间150 / 下次110 / 操作176 / 模型180')

writeFileSync(FILE, src, 'utf8')
console.log('')
console.log('已写回，长度 ' + before + ' → ' + src.length)
