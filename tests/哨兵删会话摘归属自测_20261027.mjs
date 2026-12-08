/**
 * 哨兵 · 「删会话要摘归属」自测（2026-10-27 18:2x）
 *
 * boss 2026-10-27 17:5x 原话：
 *   「为什么我们在哨兵任务里面删除了历史会话，它现在又回到了左边的窗口工作区的会话栏？
 *     这个问题之前我们在处理资料库的时候修好了，为什么在哨兵任务里面又出现了」
 *
 * 病根（跟资料库 2026-10-26 那次是**同一个**）：
 *   DSH 里 `unarchiveSession` 的语义是「**取消归档＝放回原来的位置**」，
 *   工作区的归属一直没动 ⇒ 删完它就回到原来那个工作区的左栏（点开是空的）。
 *   资料库那次修好了（先 detach 摘归属、再 unarchive），
 *   但**修复只落在资料库那一个插件文件里** ⇒ 哨兵这个删除接口照犯。
 *
 * 本自测是**契约锁**（mechanism-retirement-protocol 第五步）：
 *   以后谁把「先摘归属」这一步改没了，本自测当场 FAIL。
 *
 * 跑法：node tests\哨兵删会话摘归属自测_20261027.mjs
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

let pass = 0
function ok(name, cond, detail) {
  if (!cond) {
    console.error('❌ ' + name + (detail ? '  ← ' + detail : ''))
    process.exit(1)
  }
  pass += 1
  console.log('✅ ' + name)
}

const idx = readFileSync(new URL('../plugin/index.js', import.meta.url), 'utf8')
const lib = readFileSync(new URL('../../资料库/plugin/index.js', import.meta.url), 'utf8')

console.log('== ① 哨兵删除接口：先摘归属、再取消归档（顺序不能反）==')
const start = idx.indexOf("path: '/api/sentinel/own-run-delete'")
ok('找得到 own-run-delete 端点', start > 0)
const next = idx.indexOf("path: '/api/sentinel/", start + 10)
const block = idx.slice(start, next > 0 ? next : start + 20000)

const iDetach = block.indexOf('detachSessionFromWorkspaces(')
const iUnarch = block.indexOf('unarchiveSession(')
ok('删除流程里有「摘工作区归属」这一步', iDetach >= 0)
ok('删除流程里有「取消归档」这一步', iUnarch >= 0)
ok('**摘归属在取消归档之前**（反了就白修）', iDetach >= 0 && iUnarch >= 0 && iDetach < iUnarch,
  'detach@' + iDetach + ' unarchive@' + iUnarch)

console.log('\n== ② 资料库那四个病根，哨兵这边也得齐 ==')
ok('清投影缓存（不清 → 跑到「未分组」变空壳）', block.includes('clearSessionProjcache('))
ok('发移除广播（不发 → 客户端名单还挂着，像「又回来了」）', block.includes('notifySessionRemoved('))
ok('有「幽灵会话清理」端点（清残留）', idx.includes("path: '/api/sentinel/own-ghost-cleanup'"))
ok('幽灵清理默认只查不改（dryRun）', idx.includes('const dryRun = payload.dryRun !== false'))
ok('幽灵判据含「最近 30 分钟还在动的不清」', idx.includes('sessionRecentlyActive(sid, 30 * 60 * 1000)'))

console.log('\n== ③ 摘归属那一步真的调了 DSH 的服务层 ==')
const iFn = idx.indexOf('async function detachSessionFromWorkspaces(')
ok('有 detachSessionFromWorkspaces 这个函数', iFn >= 0)
const fnBlock = idx.slice(iFn, iFn + 2000)
ok('它调了 ws.detachSession（走 DSH 服务层，不手改 workspace.json）', fnBlock.includes('ws.detachSession(id)'))
ok('它先看归属再摘（ws.record.sessionIds）', fnBlock.includes('ws.record.sessionIds'))

console.log('\n== ④ 资料库那处修好的，不能被改没了 ==')
ok('资料库仍然保留 detachFromLedger', lib.includes('async function detachFromLedger('))
const liDetach = lib.indexOf('await ws.detachSession(id)')
const liUnarch = lib.indexOf('await reg.unarchiveSession(id)')
ok('资料库也是「先 detach 再 unarchive」', liDetach >= 0 && liUnarch >= 0 && liDetach < liUnarch)

console.log('\n== ⑤ 现场残留（只读统计，报出来让人知道还剩多少）==')
const wsFile = join(homedir(), '.dsh', 'storages', 'workspace.json')
const sessRoot = join(homedir(), '.dsh', 'sessions')
function sessionFileExists(id) {
  try {
    for (const ws of readdirSync(sessRoot, { withFileTypes: true })) {
      if (!ws.isDirectory()) continue
      const d = join(sessRoot, ws.name, id)
      if (existsSync(join(d, 'session.v4.jsonl.zstd'))) return true
    }
  } catch { /* 扫不到就当没有 */ }
  return false
}
let ghosts = 0
let ghostsSentinel = 0
try {
  const ws = JSON.parse(readFileSync(wsFile, 'utf8'))
  const tbl = (ws.tables && ws.tables.workspaces) || {}
  for (const w of Object.values(tbl)) {
    for (const sid of (w.sessionIds || [])) {
      if (sessionFileExists(String(sid))) continue
      ghosts += 1
      if (String(sid).indexOf('sentinel-task-') === 0) ghostsSentinel += 1
    }
  }
} catch (e) {
  console.log('（读账本失败，跳过统计：' + e.message + '）')
}
console.log('   账本里挂着、但磁盘上文件已不在的会话：' + ghosts + ' 条（其中哨兵任务会话 ' + ghostsSentinel + ' 条）')
console.log('   ⇒ 这就是「删了又回到左栏」的残留；清它走 /api/sentinel/own-ghost-cleanup（需 DSH 重启后才有）')

console.log('\n=== 全部通过：' + pass + ' 条 ===')
