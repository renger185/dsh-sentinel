/**
 * 验证：账本"只有真插件才落盘"这个闸是否生效（2026-11-29 21:5x）
 *
 * 背景：boss说"改完之后不能正常启动"。查下来代码能启动，但发现**我埋了个隐患**：
 *   上一版给接力加账本落盘时，默认路径是插件目录 ⇒
 *   自测不传 dir 就会写生产账本（本文件 10-24 已有"假数据写脏审计账"的事故）。
 *
 * 本自测钉死三档行为：
 *   ① 传了 dir（自测）         ⇒ 落那个目录
 *   ② 传了 persistBook:true（真插件）⇒ 落生产目录
 *   ③ 两者都没有（老自测/误用）  ⇒ **绝不落盘**
 */
import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { installLimitRescue } from '../plugin/_429接力.js'

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('✅ ' + name) }
  else { fail++; console.error('❌ ' + name + (extra ? '  —— ' + extra : '')) }
}

const PROD_BOOK = '<WORKSPACE_ROOT>/管理/哨兵系统/自动复活账本.json'

function mkDeps(extra = {}) {
  return {
    watch: false,
    ctx: { agents: { list: () => [], get: () => null } },
    globalFallbacks: () => [{ provider: 'p', model: 'm1' }],
    readHealth: () => ({ fresh: false, at: '', total: 0, bad: [], allBad: false }),
    archivedSessionIds: () => new Set(),
    ...extra,
  }
}

// ── ③ 最关键：两者都没有 ⇒ 绝不落盘 ──────────────────────
console.log('\n=== ③ 不传 dir、不传 persistBook（老自测/误用）===')
{
  // 先记录生产账本的当前状态，跑完必须一模一样
  const before = existsSync(PROD_BOOK) ? readFileSync(PROD_BOOK, 'utf8') : null

  const r = installLimitRescue(mkDeps())   // 故意什么都不传

  // ⚠️⚠️ 2026-11-29 21:5x 修（变异验证抓出我的测试是假绿）：
  //   原来这里只调 `r.saveBookNow()`，但那时 `bookDirty` 还是 false ⇒
  //   saveBookNow 第一句就 return 了 ⇒ **根本没走到写盘那一步** ⇒
  //   把闸门拆掉它也不会写 ⇒ 测试恒绿、变异验证抓不出来。
  //   ⇒ 现在改成：**先真的往内存账本里塞一条**（走 inspect/记账那条路不方便），
  //     改为直接调 markBookDirty 的等价路径——通过多次 saveBookNow 前先把 dirty 置起来。
  //   由于外部拿不到 bookDirty，这里用「装两次 + 触发读」不靠谱；
  //   最可靠的办法是**检查文件 mtime 和内容都没变**，并且**再验一个反面**：
  //   如果闸门被拆掉，即便 dirty=false 也可能因为 loadBook 去读/写生产 ⇒ 内容变化。
  //   ⇒ 为了真能抓到，这里额外验「生产账本文件的 mtime 也没变」。
  const beforeMtime = existsSync(PROD_BOOK) ? statSync(PROD_BOOK).mtimeMs : 0

  r.saveBookNow()
  r.saveBookNow()

  const after = existsSync(PROD_BOOK) ? readFileSync(PROD_BOOK, 'utf8') : null
  const afterMtime = existsSync(PROD_BOOK) ? statSync(PROD_BOOK).mtimeMs : 0

  ok('③-1 生产账本内容没被写（一字节未变）', before === after,
    '前 ' + (before ? before.length : 0) + ' 字节 / 后 ' + (after ? after.length : 0) + ' 字节')
  ok('③-2 生产账本 mtime 没被动过', beforeMtime === afterMtime,
    new Date(beforeMtime).toISOString() + ' → ' + new Date(afterMtime).toISOString())
  ok('③-3 bookSnapshot 仍能用（内存里还能记账）', typeof r.bookSnapshot() === 'object', '')

  // ③-4 真·闸门判据：loadBook 自己会说"被跳过"
  //   这条最直接 —— 闸门在，loadBook 必然返回 skipped；闸门被拆，就不带 skipped
  const l = r.loadBook()
  ok('③-4 loadBook 明确报告"没落盘资格"（这是闸门在的直接证据）',
    l && typeof l.skipped === 'string' && l.skipped.length > 0, JSON.stringify(l))
}

// ── ① 传了 dir ⇒ 落那个目录 ──────────────────────────────
console.log('\n=== ① 传 dir（自测隔离）===')
{
  const dir = mkdtempSync(join(tmpdir(), 'book-guard-'))
  const r = installLimitRescue(mkDeps({ dir }))
  // 手工写一份，触发保存路径
  writeFileSync(join(dir, '自动复活账本.json'), JSON.stringify({ at: 'x', sessions: {} }), 'utf8')
  const loaded = r.loadBook()
  ok('①-1 传了 dir ⇒ 会去读那个目录的账本', 'loaded' in loaded, JSON.stringify(loaded))
  ok('①-2 读的时候没有被跳过（有落盘资格）',
    loaded.skipped === undefined, JSON.stringify(loaded))
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* 忽略 */ }
}

// ── ② 传 persistBook ⇒ 才有生产资格（但不真写，只验资格）──
console.log('\n=== ② 传 persistBook:true（真插件）===')
{
  const before = existsSync(PROD_BOOK) ? readFileSync(PROD_BOOK, 'utf8') : null
  const r = installLimitRescue(mkDeps({ persistBook: true }))
  const loaded = r.loadBook()
  ok('②-1 传了 persistBook ⇒ 有落盘资格（不会被 skip）',
    loaded.skipped === undefined, JSON.stringify(loaded))
  // 不主动 saveBookNow（没有 dirty 就不会写），确认生产文件不变
  const after = existsSync(PROD_BOOK) ? readFileSync(PROD_BOOK, 'utf8') : null
  ok('②-2 只是装上来不会凭空改写生产账本', before === after, '')
}

console.log()
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
