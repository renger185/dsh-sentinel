/**
 * 哨兵 · 「该跑没跑」误报**自愈**自测（2026-10-24 10:1x）
 *
 * 背景：巡检 09:36 把两条**正在跑**的哨兵任务判成「该跑没跑」⇒ 图标变红；
 *       两条 09:37/09:38 都跑成功了，但状态文件没人改 ⇒ 红一直挂到明天。
 * 修法：任务跑成功时，把状态里**这条**的「该跑没跑」撤掉，bad / own_missed_today 各减 1。
 *
 * 这个自测直接调 `plugin/missed_heal.js`（纯文件操作，不拉起整个插件）：
 *   · 只撤这一条的漏跑，别的问题（别的任务漏跑、Windows 侧异常）一律不动
 *   · 幂等：撤过一次再撤返回 0，不会把 bad 减成负数
 *   · 文件不存在 / 没有这条 → 返回 0，不抛错
 * 再静态核对：插件两条「跑成功」的路都真的调了自愈。
 *
 * 怎么跑：node 哨兵误报红图标自愈自测_20261024.mjs
 * 退出码 0 = 全过
 */
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统'
const PLUGIN_DIR = join(SRC, 'plugin')
const HEAL = join(PLUGIN_DIR, 'missed_heal.js')
const INDEX = join(PLUGIN_DIR, 'index.js')
const LEDGER = join(SRC, '哨兵总账_20261019_1645.py')

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (extra ? '　' + extra : '')) }
}

const { healMissedInStatusFile } = await import(pathToFileURL(HEAL).href)

console.log('· A 自愈函数（文件级）')
const dir = mkdtempSync(join(tmpdir(), 'sentinel_heal_'))
try {
  const stFile = join(dir, '哨兵状态.json')
  const writeSt = (obj) => writeFileSync(stFile, JSON.stringify(obj, null, 2), 'utf8')
  const readSt = () => JSON.parse(readFileSync(stFile, 'utf8'))
  const seed = () => writeSt({
    checked_at: '2026-10-24 09:36:23',
    bad: 3,
    own_missed_today: 2,
    own_problems: [
      { id: '产业链节点巡检', kind: '该跑没跑', reason: '今天 09:30 到点了、还没跑' },
      { id: '哨兵系统·每日巡检', kind: '该跑没跑', reason: '今天 09:05 到点了、还没跑' },
      { id: '某条被停的任务', kind: '任务被停', reason: '被停用' },
    ],
  })

  seed()
  let n = healMissedInStatusFile(stFile, '产业链节点巡检', '2026-10-24 09:37:42')
  let st = readSt()
  ok('① 撤掉这一条的漏跑（返 1）', n === 1, 'n=' + n)
  ok('② bad 从 3 → 2', st.bad === 2, 'bad=' + st.bad)
  ok('③ own_missed_today 从 2 → 1', st.own_missed_today === 1, 'missed=' + st.own_missed_today)
  ok('④ 别的任务那条漏跑**不动**',
    st.own_problems.some((p) => p.id === '哨兵系统·每日巡检'))
  ok('⑤ 非漏跑的问题（任务被停）**不动**',
    st.own_problems.some((p) => p.kind === '任务被停'))
  ok('⑥ 写下了自愈痕迹（self_healed_at / note）',
    !!st.self_healed_at && String(st.self_healed_note || '').includes('产业链节点巡检'))

  n = healMissedInStatusFile(stFile, '产业链节点巡检', '2026-10-24 09:38:00')
  st = readSt()
  ok('⑦ 幂等：再撤一次返 0、bad 不动', n === 0 && st.bad === 2, 'n=' + n + ' bad=' + st.bad)

  // 把两条都撤掉，bad 不应变负
  seed()
  healMissedInStatusFile(stFile, '产业链节点巡检', 't')
  healMissedInStatusFile(stFile, '哨兵系统·每日巡检', 't')
  st = readSt()
  ok('⑧ 两条都撤掉 → bad=1（只剩"任务被停"那条）', st.bad === 1, 'bad=' + st.bad)
  ok('⑨ own_missed_today 归 0（不会变负）', st.own_missed_today === 0, 'missed=' + st.own_missed_today)

  n = healMissedInStatusFile(stFile, '不存在的任务', 't')
  ok('⑩ 没有这条 → 返 0', n === 0, 'n=' + n)

  rmSync(stFile)
  n = healMissedInStatusFile(stFile, '产业链节点巡检', 't')
  ok('⑪ 状态文件不存在 → 返 0、不抛错', n === 0, 'n=' + n)
} finally {
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
}

console.log('· B 插件接线（静态）')
const index = readFileSync(INDEX, 'utf8')
ok('⑫ 插件 import 了自愈模块', /from '\.\/missed_heal\.js'/.test(index))
ok('⑬ 两条「跑成功」的路都调了自愈',
  (index.match(/healMissedStatus\(t\.id\)/g) || []).length >= 2,
  '实际 ' + (index.match(/healMissedStatus\(t\.id\)/g) || []).length + ' 处')

console.log('· C 判据侧（静态，细节由 Python 自测覆盖）')
const ledger = readFileSync(LEDGER, 'utf8')
ok('⑭ 判据里排除了「正在跑」', /if r\.get\("running"\) is True:/.test(ledger))
ok('⑮ 判据里加了 30 分钟宽限（boss 10-24 口径）', /MISSED_GRACE_MIN = 30/.test(ledger)
  && /now_min - at_min < MISSED_GRACE_MIN/.test(ledger))
ok('⑯ 采集器带出 running 字段', /"running": bool\(t\.get\("running"\)\)/.test(ledger))

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
