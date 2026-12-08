/**
 * 哨兵 · 「自检去重**按天**」自测（2026-10-25 13:5x）
 *
 * 修的是什么 bug（2026-10-25 13:4x boss重启后验收时查出来的）：
 *   原来去重**只比内容指纹、不比日期**。
 *   自检内容是**固定样例** ⇒ 指纹**永远相同** ⇒ 台账里那条记录一直在
 *   ⇒ **从今天起，boss以后每一天点「试一下」都收不到任何消息**
 *   ⇒ 通道真坏了也没法验（假绿：以为通道在，其实验不出来）。
 *   口径要求的是「**当天**只推一次」⇒ 现在改成只认当天推过的，跨天放过。
 *
 * 验什么：
 *   ① 今天推过一次 ⇒ 今天再推被挡；
 *   ② 昨天推过一次 ⇒ **今天还能再推**（这是修好的关键）；
 *   ③ 真告警**永远不受去重影响**（内容不同 ⇒ 指纹不同 ⇒ 照推）；
 *   ④ 不传日期参数时 = 老行为（不分天）；
 *   ⑤ 台账里的旧记录**不删**（审计账要留着）。
 *
 * 跑法：node tests\哨兵自检去重分天自测_20261025.mjs
 * ⚠️ 全程**不真推企微**（只验判据函数，不调 alertExhausted 的推送）。
 */
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { contentFingerprint, findFingerprint, buildAlertText } from '../plugin/rescue_alert.js'

let pass = 0
function ok(name, cond, detail) {
  if (!cond) {
    console.error('❌ ' + name + (detail ? '  ← ' + detail : ''))
    process.exit(1)
  }
  pass += 1
  console.log('✅ ' + name)
}

const dir = mkdtempSync(join(tmpdir(), '哨兵分天去重_'))
const ledger = join(dir, '推送台账.jsonl')

// 自检固定样例（跟 index.js 里那份一字不差）
const selfContent = buildAlertText({
  title: '【自检】哨兵待接管告警通道',
  sessionId: 'selftest-000000',
  models: ['样例厂商 A / 样例模型 A', '样例厂商 B / 样例模型 B'],
  lastError: '这是自检用的样例错误，不是真故障。',
  kind: '自检',
})
const selfFp = contentFingerprint(selfContent)

// 真告警样例（内容不同 ⇒ 指纹不同）
const realContent = buildAlertText({
  title: '真会话', sessionId: 'abc123',
  models: ['厂商1 / 模型1'], lastError: 'e', kind: '会话接力', total: 5,
})
const realFp = contentFingerprint(realContent)

console.log('== ① 台账是空的 ⇒ 没推过 ==')
ok('空台账查不到自检指纹', findFingerprint(ledger, selfFp, '2026-10-25').seen === false)
ok('空台账查不到真告警指纹', findFingerprint(ledger, realFp, '2026-10-25').seen === false)

console.log('\n== ② 写入「昨天推过」⇒ 今天还能再推（这是修好的关键）==')
writeFileSync(ledger, JSON.stringify({
  at: '2026-10-24 23:00:00', fp: selfFp, kind: '自检',
  title: '【自检】哨兵待接管告警通道', models: [],
}) + '\n', 'utf8')
ok('按「今天」查 ⇒ 查不到（昨天的不算）',
  findFingerprint(ledger, selfFp, '2026-10-25').seen === false,
  JSON.stringify(findFingerprint(ledger, selfFp, '2026-10-25')))
ok('按「昨天」查 ⇒ 查得到', findFingerprint(ledger, selfFp, '2026-10-24').seen === true)

console.log('\n== ③ 写入「今天推过」⇒ 今天再推被挡 ==')
writeFileSync(ledger, JSON.stringify({
  at: '2026-10-25 00:51:13', fp: selfFp, kind: '自检',
  title: '【自检】哨兵待接管告警通道', models: [],
}) + '\n', 'utf8')
const todayHit = findFingerprint(ledger, selfFp, '2026-10-25')
ok('按「今天」查 ⇒ 查得到', todayHit.seen === true)
ok('返回的时刻是今天那次', String(todayHit.at).indexOf('2026-10-25') === 0, todayHit.at)
ok('按「明天」查 ⇒ 查不到（明天是新的一天）',
  findFingerprint(ledger, selfFp, '2026-10-26').seen === false)

console.log('\n== ④ 不传日期参数 ⇒ 老行为（不分天，命中任何一天）==')
ok('不传日期 ⇒ 查到（老行为保留）', findFingerprint(ledger, selfFp).seen === true)

console.log('\n== ⑤ 真告警不受去重影响 ==')
ok('真告警指纹跟自检不同', realFp !== selfFp, realFp + ' vs ' + selfFp)
ok('真告警指纹在台账里查不到 ⇒ 照推',
  findFingerprint(ledger, realFp, '2026-10-25').seen === false)

console.log('\n== ⑥ 台账里的旧记录不删（审计账要留）==')
ok('台账文件还在', existsSync(ledger))
ok('台账内容没被清空', readFileSync(ledger, 'utf8').trim().length > 0)

console.log('\n== ⑦ 真告警正文跟自检正文不是一回事 ==')
ok('真告警标题写「需要人工接管」', realContent.includes('需要人工接管'))
ok('自检标题写「不是真故障」', selfContent.includes('不是真故障'))
ok('自检标题**不**写「需要人工接管」', !selfContent.includes('需要人工接管'))

rmSync(dir, { recursive: true, force: true })
console.log('\n=== 全部通过：' + pass + ' 条 ===')
