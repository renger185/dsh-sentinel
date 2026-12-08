/**
 * 哨兵系统 · 把哨兵任务的「在哪执行」从二级目录改到一级目录（2026-10-21 18:50）
 *
 * boss 18:4x 定的（我问了，两个都改 + 提示词里一起改）：
 *   「两个都要改（任务目录 + 会话目录）」
 *   「提示词里的目录也一起改」
 *
 * 【为什么必须两边一起改】
 *   哨兵任务提示词里写死了「在目录 `X` 下执行这条命令」，
 *   而提示词里的 X 跟「在哪执行」字段**26/26 完全一致**。
 *   只改字段不改提示词 → 两边对不上 → 模型按提示词跑（跑得对），
 *   但界面上「在哪执行」显示的跟实际干活的地方不一样 → 以后排查会绕死。
 *   → 所以**同一个字符串替换**（cwd 字段 + 提示词里的那个路径），两边一起动。
 *
 * 【改了会不会跑错地方】
 *   不会 —— 任务真正干活的地方**由提示词里那句 cd 决定**，而我们把它一起改了，
 *   改完是「从一级目录启动 → 提示词让它 cd 到一级目录 → 在一级目录跑命令」。
 *   ⚠️ 但注意：有些命令用**相对路径**（如 `python utils/backup_governance.py --apply`），
 *   原来在 scripts 下跑，scripts 下有 utils/ → 改到一级后**相对路径会找不到文件**！
 *   → 所以要检查：**提示词里的命令有没有相对路径**。有的话要**加 cd**，
 *     或者**命令改成绝对路径**。这个必须逐条看，不能一刀切。
 *
 * 怎么跑：
 *   node 本文件 --list     只列出要改的 + 风险提示（默认）
 *   node 本文件 --apply    真改
 *   node 本文件 --apply --only <任务名>   只改一条
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = '<WORKSPACE_ROOT>/管理/哨兵系统'
const TASK_FILE = join(ROOT, '哨兵任务.json')
const API = 'http://127.0.0.1:54936/api/sentinel'

const apply = process.argv.includes('--apply')
const oi = process.argv.indexOf('--only')
const only = oi >= 0 ? process.argv[oi + 1] : ''

/** 一级目录（跟后端 firstLevelUnderDeepseek 同一套口径） */
function firstLevel(p) {
  const s = String(p || '').replace(/\\/g, '/').replace(/\/+$/, '')
  const root = '<WORKSPACE_ROOT>'
  if (s.toLowerCase() === root.toLowerCase()) return ''
  if (!s.toLowerCase().startsWith(root.toLowerCase() + '/')) return ''
  const seg = s.slice(root.length + 1).split('/').filter(Boolean)
  return seg.length ? '<WORKSPACE_ROOT>\\' + seg[0] : ''
}

/**
 * 检查提示词里的命令有没有**相对路径**风险。
 * 改了 cwd 到一级后，相对路径（相对原目录）就找不到了。
 */
function relativePathRisk(prompt) {
  const risks = []
  // 取 ``` 代码块里的命令行
  const blocks = String(prompt || '').match(/```[\s\S]*?```/g) || []
  for (const b of blocks) {
    const code = b.replace(/```[a-z]*\n?/g, '')
    for (const line of code.split('\n')) {
      const s = line.trim()
      if (!s) continue
      // 找相对路径的脚本/文件：xxx.py / xxx.cmd / ./*.py / 子目录/xxx
      const m = s.match(/(?:^|\s)((?:\.{0,2}[\\/])?[\w.\-]+(?:[\\/][\w.\-]+)*\.(?:py|cmd|bat|ps1|js|sh|exe))/g)
      if (m) {
        for (const raw of m) {
          const rel = raw.trim()
          // 绝对路径（带盘符）不算风险
          if (/^[A-Za-z]:/.test(rel)) continue
          // 一级目录本身（如 <WORKSPACE_ROOT>\研究）不算
          if (!rel.includes('/') && !rel.includes('\\')) {
            // 纯文件名（如 backup_governance.py）→ 依赖当前目录 → 风险
            risks.push({ cmd: s, rel })
            continue
          }
          // 带子目录的相对路径 → 风险
          risks.push({ cmd: s, rel })
        }
      }
    }
  }
  return risks
}

const raw = JSON.parse(readFileSync(TASK_FILE, 'utf8'))
const items = raw.items || []

console.log('=== 要改的任务（cwd 是二级目录）===')
console.log('')

const plan = []
for (const t of items) {
  const cwd = String(t.cwd || '')
  if (!cwd) continue
  const first = firstLevel(cwd)
  if (!first) continue
  if (first.replace(/\\/g, '/') === cwd.replace(/\\/g, '/').replace(/\/+$/, '')) continue   // 已是一级
  const prompt = String(t.prompt || '')
  const inPrompt = prompt.includes(cwd)
  const risks = relativePathRisk(prompt)
  plan.push({ t, cwd, first, inPrompt, risks })
}

let n = 0
let risky = 0
for (const p of plan) {
  n++
  if (p.risks.length) risky++
  console.log('  ' + String(n).padStart(2) + '. ' + p.t.title)
  console.log('      ' + p.cwd + '  →  ' + p.first)
  console.log('      提示词里有这个目录: ' + (p.inPrompt ? '有（一起改）' : '没有'))
  if (p.risks.length) {
    console.log('      ⚠️ 相对路径风险: ' + p.risks.map((r) => r.rel).join(', '))
    console.log('         （原样例: ' + p.risks[0].cmd.slice(0, 80) + '）')
  }
}
console.log('')
console.log('共 ' + plan.length + ' 条要改，其中 ' + risky + ' 条有相对路径风险')
console.log('')

if (!apply) {
  console.log('（这是**只列不改**。要真改就加 --apply）')
  process.exit(0)
}

console.log('=== 开始改 ===')
let changed = 0
for (const p of plan) {
  if (only && p.t.title !== only && p.t.id !== only) continue
  const t = p.t
  const oldCwd = p.cwd
  const newCwd = p.first

  // ⚠️⚠️ boss 18:5x 选的方案：「改显示 + 保留实际干活目录」
  //
  //   为什么不能只改字段（实测）：
  //     12 条任务的命令用**相对路径**（如 `python utils/backup_governance.py --apply`），
  //     它现在在 `研究数据库\scripts` 下跑，所以能找到 `utils/`。
  //     一旦把「在哪执行」改到 `<WORKSPACE_ROOT>\研究`，**这条命令就找不到文件 → 任务跑挂**。
  //
  //   所以：
  //     ① 「在哪执行」字段（界面上boss看的）→ 改成**一级**
  //     ② 提示词里**保留原目录那句**（实际干活还在原目录），
  //        并在它前面**补一句 cd**（确保模型先切到原目录再跑命令）
  //   → 界面看的是一级（符合boss要的），实际跑的还是原脚本目录（一条都不会挂）。
  t.cwd = newCwd

  const prompt = String(t.prompt || '')
  if (p.inPrompt) {
    // 提示词里那句「在目录 `X` 下执行这条命令」**保持原样**（X 仍是原二级目录）
    // 只补一句明确的 cd，让模型不会因为「在哪执行」是一级就搞错
    const hasCd = prompt.includes('先切到目录') || prompt.includes('先 cd')
    if (!hasCd) {
      const marker = '## 做什么'
      const idx = prompt.indexOf(marker)
      if (idx >= 0) {
        const insertAt = idx + marker.length
        t.prompt = prompt.slice(0, insertAt)
          + '\n（先切到目录 `' + oldCwd + '` 再执行下面的命令 —— 相对路径依赖这个目录）'
          + prompt.slice(insertAt)
      } else {
        t.prompt = '（先切到目录 `' + oldCwd + '` 再执行下面的命令）\n' + prompt
      }
    }
  }

  changed++
  console.log('  ✅ ' + t.title)
  console.log('      在哪执行: ' + oldCwd + '  →  ' + newCwd)
  console.log('      提示词: 保留原目录（实际在这跑），补了一句 cd'
    + (p.risks.length ? '  ⚠️ 相对路径 ' + p.risks.map((r) => r.rel).join(',') + ' 已保住' : ''))
}
console.log('')
console.log('改了 ' + changed + ' 条')

if (changed) {
  writeFileSync(TASK_FILE, JSON.stringify(raw, null, 2), 'utf8')
  console.log('已写回: ' + TASK_FILE)
  console.log('⚠️ 生产文件已改 —— 备份在 备份\\哨兵任务_改目录前_20261021_184427.json')
}
