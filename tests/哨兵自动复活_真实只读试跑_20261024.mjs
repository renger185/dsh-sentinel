/**
 * 哨兵 · 「会话自动复活」真实数据只读试跑（2026-10-24 14:55）
 *
 * 干什么：拿**真实会话日志**跑一遍巡检判据，**只判不做**——
 *   · 不发消息、不换模型、不写生产日志；
 *   · 只打印「扫了几个、判出谁该救、判的对不对」。
 *
 * 跑法：node tests\哨兵自动复活_真实只读试跑_20261024.mjs
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { installLimitRescue } from '../plugin/_429接力.js'

const ROOT = join(process.env.USERPROFILE || '', '.dsh', 'sessions')
const CFG = join(process.cwd(), '全局配置.json')
const CUT = Date.now() - 48 * 3600 * 1000

function listRecentSessions() {
  const out = []
  for (const ws of readdirSync(ROOT)) {
    const wsd = join(ROOT, ws)
    let names = []
    try { names = readdirSync(wsd) } catch { continue }
    for (const name of names) {
      const f = join(wsd, name, 'session.v4.jsonl.zstd')
      if (!existsSync(f)) continue
      let m = 0
      try { m = statSync(f).mtimeMs } catch { continue }
      if (m < CUT) continue
      out.push({ id: name, mtime: m, title: '' })
    }
  }
  return out
}

function fallbacks() {
  try {
    const j = JSON.parse(readFileSync(CFG, 'utf8'))
    return (j.fallbacks || []).map((x) => ({
      id: x.id, provider: x.provider, model: x.model,
      label: x.label || ((x.provider || '') + ' / ' + (x.model || '')),
    }))
  } catch { return [] }
}

const sessions = listRecentSessions()
const agents = sessions.map((s) => ({ id: s.id, status: 'idle', session: { title: s.title } }))

const fakeCtx = {
  agents: { list: () => agents, get: () => null },
  sessionProjections: { stateOf: () => null },
  get: () => null,
}

const rescue = installLimitRescue({
  ctx: fakeCtx,
  globalFallbacks: fallbacks,
  watch: false,
  dryRun: true,
})

console.log('=== 只读试跑 ===')
console.log('近 48 小时会话：' + sessions.length + ' 个；备用链：' + fallbacks().length + ' 个')

const r = await rescue.sweep()
const rep = rescue.report()

// 先看「每类收尾各多少个」——证明尾巴真的读对了，不是一律判成"正常"
const all = rescue.inspectAll()
const hist = {}
for (const it of all) {
  const k = (it.openTurn ? '半路断掉' : (it.kind || '读不到')) + (it.inner ? '/' + it.inner : '')
  hist[k] = (hist[k] || 0) + 1
}
console.log('\n各会话最后一轮怎么收的尾：')
for (const [k, v] of Object.entries(hist).sort((a, b) => b[1] - a[1])) {
  console.log('  ' + k + '：' + v + ' 个')
}

console.log('\n扫了 ' + rep.watch.scanned + ' 个会话（其中定时任务会话按守卫筛过）')
const taskAll = all.filter((x) => String(x.id).indexOf('sentinel-task-') === 0).length
console.log('定时任务会话：' + taskAll + ' 个（派发链已重跑成功 / 正在跑的，被守卫挡掉）')
console.log('判出该救：' + rep.watch.candidates.length + ' 个')
for (const c of rep.watch.candidates) {
  console.log('  · ' + c.id.slice(0, 34) + ' ｜ ' + c.why + ' ｜ 已停 ' + c.minutes + ' 分钟 ｜ 第 ' + c.attempt + ' 次')
  console.log('    下一步会：换 → ' + (rep.watch.recent.find((x) => x.sid === c.id) || {}).to + ' ｜ 发「继续进行下一步」')
}

const skipped = rep.watch.recent.filter((x) => x.act === 'no-pick' || x.act === 'skip-all-bad')
if (skipped.length) {
  console.log('\n没换的原因：')
  for (const s of skipped) console.log('  · ' + s.sid.slice(0, 34) + ' ｜ ' + (s.why || s.act))
}

console.log('\n体检表：' + JSON.stringify(rep.watch.health))
console.log('结论：判据跑通=' + (r.ok === true) + '；真动作数=' + (r.acted || 0) + '（只读试跑必须为 0）')
