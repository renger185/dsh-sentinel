/**
 * 哨兵 · 「备用用尽 → 叫人接管」自测（2026-10-24 19:50）
 *
 * 验什么（boss 19:2x 的口径）：
 *   ① 告警正文**不含**本机路径 / 密钥 / 内网地址（推出去的东西要干净）；
 *   ② 正文讲人话：说清「已试完哪些、要人做什么」；
 *   ③ 告警**内容**自查不过 ⇒ 不推（宁可boss在面板上看到）；
 *   ④ 源码级：两条路（会话接力 / 定时任务）都接上了「叫人」；
 *   ⑤ 面板 report() 里能看到「等人工接管」的会话。
 *
 * 跑法：node tests\哨兵待接管告警自测_20261024.mjs
 * ⚠️ 全程**不真的推企微**（enabled:false），只验内容与接线。
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildAlertText, checkSanitized,
  contentFingerprint, findFingerprint, appendPushLedger,
} from '../plugin/rescue_alert.js'
import { installLimitRescue } from '../plugin/_429接力.js'

let pass = 0
function ok(name, cond, detail) {
  if (!cond) {
    console.error('❌ ' + name + (detail ? '  ← ' + detail : ''))
    process.exit(1)
  }
  pass += 1
  console.log('✅ ' + name)
}

console.log('== ① 正文内容自查 ==')
const text = buildAlertText({
  title: '期权监控、界面与数据优化',
  sessionId: 'session-d654fb4e-0708-4a6c-a8e3-453169dcd9a2',
  models: ['Raccoon (商汤) / DeepSeek-V4.1-Flash-1017', 'Loomy / GLM-5.3-Flash'],
  lastError: 'minimax: HTTP 429 — rate limit exceeded',
  kind: '会话接力',
  total: 5,
})
ok('正文过了内容自查', checkSanitized(text).ok === true, checkSanitized(text).hit)
ok('正文不含本机路径', !text.includes('<WORKSPACE_ROOT>') && !text.includes('C:\\Users'))
ok('正文不含 webhook/token 字样',
  !/webhook|token|secret|api_key/i.test(text))
ok('正文不含内网地址', !/192\.168\.|127\.0\.0\.1|172\.1[6-9]\./.test(text))
ok('正文说了「已暂停、不再自己换」', text.includes('已暂停'))
ok('正文列出了试过的模型', text.includes('DeepSeek-V4.1-Flash-1017') && text.includes('GLM-5.3-Flash'))
ok('正文给了人要做的三步', text.includes('1.') && text.includes('2.') && text.includes('3.'))
ok('正文只给会话尾号（不暴露完整 id）', text.includes('dcd9a2') && !text.includes('session-d654fb4e'))
// ⚠️ 2026-10-24 21:58：正文**不许写死「5 个都试过」**（实际可能只试了 1～2 个）
ok('正文不写死「5 个备用模型挨个试过一遍」',
  !text.includes('5 个备用模型挨个试过一遍'), text.split('\n').find((l) => l.includes('已经做的')))
ok('正文按**实际试了几个**说话（这里 2 个）', text.includes('已经挨个试过 2 个备用模型'),
  text.split('\n').find((l) => l.includes('已经做的')))
ok('正文带上「备用链上一共几个」（这里 5 个）', text.includes('备用链上一共 5 个'))
// 一个都没试过时，正文要说真话
const noneText = buildAlertText({
  title: 'x', sessionId: 's1', models: [],
  lastError: 'e', kind: '会话接力', total: 5,
})
ok('一个都没试过时，正文说「一个备用模型都没换成」',
  noneText.includes('一个备用模型都没换成'),
  noneText.split('\n').find((l) => l.includes('已经做的')))

// 自检标题必须跟真告警**分开**（20:11 自检推的那条写「需要人工接管」⇒ boss会误以为真出事）
const selfText = buildAlertText({
  title: '【自检】哨兵待接管告警通道',
  sessionId: 'selftest-000000',
  models: ['样例厂商 A / 样例模型 A'],
  lastError: '这是自检用的样例错误，不是真故障。',
  kind: '自检',
})
ok('自检标题明说「不是真故障」', selfText.includes('不是真故障'))
ok('自检标题**不**写「需要人工接管」', !selfText.includes('需要人工接管'))
ok('自检正文过了内容自查', checkSanitized(selfText).ok === true)

console.log('\n== ② 内容脏了 ⇒ 不推 ==')
ok('含本机路径 ⇒ 拦下', checkSanitized('看这个 <WORKSPACE_ROOT>\\管理\\x').ok === false)
ok('含 token 字样 ⇒ 拦下', checkSanitized('token=abc').ok === false)
ok('含 access_token ⇒ 拦下', checkSanitized('access_token=abc').ok === false)
ok('含 Bearer 密钥 ⇒ 拦下', checkSanitized('Authorization: Bearer <REDACTED>').ok === false)
ok('含 api_key ⇒ 拦下', checkSanitized('api_key=abc123').ok === false)
// ⚠️ 2026-11-22：脱敏闸改成「带上下文的正则」后，**正常报错不能被误拦**
//   （原来按裸子串拦 token ⇒ 「主模型 token 用完了」这种话也被拦 ⇒ 真实推送发不出去）。
ok('「主模型 token 用完了」这种正常报错不该被拦',
  checkSanitized('失败原因：主模型 token 用完了（429 限流）').ok === true)
ok('「invalid api_key」这种正常报错不该被拦',
  checkSanitized('接口返回 invalid api_key').ok === true)
ok('含内网 IP ⇒ 拦下', checkSanitized('192.168.1.5').ok === false)
ok('含 10.x 内网 ⇒ 拦下', checkSanitized('走 10.1.2.3 这条路').ok === false)
ok('含 localhost 链接 ⇒ 拦下', checkSanitized('见 http://localhost:45123/x').ok === false)
ok('干净内容 ⇒ 放行', checkSanitized('一切正常').ok === true)
ok('「10.5 次」这种正常数字**不该**误拦（19:5x 实测踩过粗匹配）',
  checkSanitized('已经试了 10.5 次还是不行').ok === true)
ok('「Windows 10.1」这种版本号不该误拦',
  checkSanitized('系统是 Windows 10.1').ok === true)

console.log('\n== ③ 源码级接线 ==')
const idx = readFileSync(new URL('../plugin/index.js', import.meta.url), 'utf8')
const relay = readFileSync(new URL('../plugin/_429接力.js', import.meta.url), 'utf8')
const alertSrc = readFileSync(new URL('../plugin/rescue_alert.js', import.meta.url), 'utf8')
ok('定时任务链：备用用尽会带「需要人工」标记', idx.includes('sentinelNeedHuman = true'))
ok('定时任务链：失败时会调「叫人」', idx.includes('alertTaskNeedHuman(t, e)'))
ok('会话接力：换够次数会调「叫人」', relay.includes('await alertHuman(sessionId, b,'))
ok('巡检轨：挑不出模型也会叫', relay.includes("await alertHuman(c.id, b, '巡检接力')"))
ok('同一会话只叫一次（不刷屏）', relay.includes('if (b.alerted) return'))
console.log('\n== ④ 面板能看到「等人工接管」==')
const ctx = {
  agents: { list: () => [], get: () => null },
  sessionProjections: { stateOf: () => null },
  get: () => null,
}
const r = installLimitRescue({ ctx, globalFallbacks: () => [], watch: false, dryRun: true })
const rep = r.report()
ok('面板有 needHuman 段', Array.isArray(rep.needHuman))
ok('没有待接管时是空数组', rep.needHuman.length === 0)

console.log('\n== ⑤ 闸门：自测不许真推企微（19:25 误推 3 条的教训）==')
// ⚠️ 2026-11-30：11-23 加了「体检全坏就不撞死模型（skip-all-bad）」分支后，
//   自测若读生产体检文件（可能 fallback 全坏且新鲜）会提前走 skip-all-bad，
//   永远到不了 alert-skipped 断言 ⇒ 总闸假红。
//   给下面三组注入一份临时「备用健康」体检文件（只影响测试，不碰生产）。
const { writeFileSync: writeHealthFile } = await import('node:fs')
const healthTmpDir = mkdtempSync(join(tmpdir(), '哨兵体检自测_'))
const healthFile = join(healthTmpDir, '模型健康状态.json')
writeHealthFile(healthFile, JSON.stringify({
  checked_at: new Date().toISOString().replace('T', ' ').slice(0, 19),
  ok: true, fallback_total: 2, fallback_bad: 0, items: [],
}), 'utf8')
// 造一个「备用全用尽」的假会话，验证**不会**真推
const fakeAgent = { id: 'sentinel-task-1700000000000-aaaaaa', status: 'idle', session: { title: '假会话' } }
const fakeCtx = {
  agents: { list: () => [fakeAgent], get: () => null },
  sessionProjections: { stateOf: () => null },
  get: () => null,
}
const r2 = installLimitRescue({
  ctx: fakeCtx,
  globalFallbacks: () => [
    { id: 'p1::m1', provider: 'p1', model: 'm1', label: '假备用一' },
    { id: 'p2::m2', provider: 'p2', model: 'm2', label: '假备用二' },
  ],
  watch: false,
  dryRun: true,
  healthFile,
  // ⚠️ 故意**不传** alert:true ⇒ 闸门应当关着
})
const before = r2.report().items.length
for (let i = 0; i < 8; i++) {
  await r2.onError(fakeAgent, new Error('429 Too Many Requests: rate limit exceeded'))
}
const rep2 = r2.report()
const acts = (rep2.watch && rep2.watch.recent ? rep2.watch.recent : []).map((x) => x.act)
ok('没开 alert 闸门 ⇒ 不推（告警段没有 pushed 记录）',
  !acts.includes('alert-pushed'), JSON.stringify(acts))
ok('没开闸门时留了「只留痕」的记录',
  acts.includes('alert-skipped'), JSON.stringify(acts))
ok('没开闸门时不会标成「已叫过人」（留给真闸门时叫）',
  rep2.items[0] && rep2.items[0].alerted !== true)

console.log('\n== ⑤之二 ⚠️ 只给一个开关 ⇒ 推不出去（20:23/20:31 误推的教训）==')
// ⚠️ 这一条最关键：自测只传 alert:true（没传 allowRealAlert）⇒ **绝不许真推**
const r2b = installLimitRescue({
  ctx: fakeCtx,
  globalFallbacks: () => [
    { id: 'p1::m1', provider: 'p1', model: 'm1', label: '假备用一' },
    { id: 'p2::m2', provider: 'p2', model: 'm2', label: '假备用二' },
  ],
  watch: false,
  dryRun: true,
  healthFile,
  alert: true,          // ⚠️ 只给这一个 —— 上一版这就能真推 ⇒ 误推过
  // 没有 allowRealAlert、没有 alertFn
})
for (let i = 0; i < 8; i++) {
  await r2b.onError(fakeAgent, new Error('429 Too Many Requests: rate limit exceeded'))
}
const acts2b = (r2b.report().watch.recent || []).map((x) => x.act)
ok('只给 alert:true（没有 allowRealAlert）⇒ 不推',
  !acts2b.includes('alert-pushed'), JSON.stringify(acts2b))
ok('只给 alert:true ⇒ 走「只留痕」',
  acts2b.includes('alert-skipped'), JSON.stringify(acts2b))

console.log('\n== ⑤之三 注入假推送（自测用法）：只叫一次 ==')
let called = 0
let lastPayload = null
const r3 = installLimitRescue({
  ctx: fakeCtx,
  globalFallbacks: () => [
    { id: 'p1::m1', provider: 'p1', model: 'm1', label: '假备用一' },
    { id: 'p2::m2', provider: 'p2', model: 'm2', label: '假备用二' },
  ],
  watch: false,
  dryRun: true,
  healthFile,
  // ⚠️ 注入假推送函数 ⇒ 记录调用次数，但**不真推企微**
  alertFn: async (deps2, payload) => {
    called += 1
    lastPayload = payload
    return { ok: true, pushed: true, reason: '（自测注入的假推送）', file: '' }
  },
})
for (let i = 0; i < 10; i++) {
  await r3.onError(fakeAgent, new Error('429 Too Many Requests: rate limit exceeded'))
}
ok('开了闸门 ⇒ 叫过人了', called >= 1, 'called=' + called)
ok('同一个会话**只叫一次**（不刷屏）', called === 1, 'called=' + called)
ok('告警内容带上了会话标题', !!(lastPayload && lastPayload.title), JSON.stringify(lastPayload))
ok('告警内容带上了「来源」', !!(lastPayload && lastPayload.kind))
// ⚠️ 2026-10-24 21:58 修的真 bug：`b.used` 是 Set，原用 Array.isArray 判断 ⇒ 恒为空。
ok('「已试完」不空（Set 取值修好了）',
  !!(lastPayload && Array.isArray(lastPayload.models) && lastPayload.models.length > 0),
  JSON.stringify(lastPayload && lastPayload.models))
ok('告警带上了「备用链一共几个」', !!(lastPayload && lastPayload.total > 0),
  JSON.stringify(lastPayload && lastPayload.total))

console.log('\n== ⑤之四 正文里的数字必须等于实际试过的个数 ==')
// ⚠️ 2026-10-24 22:26：boss 21:57 问出来的真问题 —— 文案不许撒谎。
for (const n of [1, 2, 5]) {
  const ms = Array.from({ length: n }, (_, i) => '厂商' + (i + 1) + ' / 模型' + (i + 1))
  const tt = buildAlertText({
    title: 'x', sessionId: 's1', models: ms, total: 5,
    lastError: 'e', kind: '会话接力',
  })
  const line = tt.split('\n').find((l) => l.includes('已经做的')) || ''
  const mm = line.match(/已经挨个试过 (\d+) 个/)
  ok('实际试了 ' + n + ' 个 ⇒ 正文说 ' + n + ' 个',
    !!mm && Number(mm[1]) === n, line)
}
const noneT = buildAlertText({
  title: 'x', sessionId: 's1', models: [], total: 5,
  lastError: 'e', kind: '会话接力',
})
ok('一个都没试成 ⇒ 正文说「一个备用模型都没换成」',
  noneT.includes('一个备用模型都没换成'),
  (noneT.split('\n').find((l) => l.includes('已经做的')) || ''))

console.log('\n== ⑥ 源码级：闸门在两端都焊死 ==')
ok('会话接力：真推送要两个开关',
  relay.includes('deps.alert === true') && relay.includes('deps.allowRealAlert === true'))
ok('会话接力：留了注入点（自测不真推）', relay.includes('deps.alertFn'))
ok('定时任务：总闸默认 false', idx.includes('let taskAlertEnabled = false'))
ok('定时任务：真插件在 apply() 里打开总闸', idx.includes('taskAlertEnabled = true'))
ok('定时任务：没开闸门就只留痕', idx.includes('告警闸门没开 ⇒ 只留痕，不推企微'))
ok('真插件开了真推送的两个开关',
  idx.includes('allowRealAlert: true'))

// ⚠️ 2026-10-24 23:5x（boss拍板 A1 第 1 处）：一小时计数换成指纹判重。
//   旧断言（ALERT_SELFTEST_COOLDOWN_MS）已作废 ⇒ 改成断新的做法。
ok('自检接口：**不再**用内存里的一小时计数（重启会归零 ⇒ 会再刷屏）',
  !idx.includes('ALERT_SELFTEST_COOLDOWN_MS'))
ok('自检接口：传了台账路径（指纹落盘 ⇒ 重启不丢）', idx.includes('推送台账.jsonl'))
ok('去重判据在**内容自己身上**（kind=自检）⇒ 调用方误传也不会伤到真告警',
  alertSrc.includes("isSelfTest = String((payload && payload.kind) || '') === '自检'"))
ok('真告警那条路也传了台账（所有告警都留痕）',
  idx.includes('ledgerFile: join(dir, \'报告\', \'待接管\', \'推送台账.jsonl\')'))
ok('会话接力那条路也传了台账',
  relay.includes('ledgerFile: join(ALERT_DIR'))

console.log('\n== ⑦ 指纹判重（boss拍板 A1 第 1/3 处）==')
ok('同一份内容 ⇒ 同一个指纹',
  contentFingerprint('abc') === contentFingerprint('abc'))
ok('内容差一个字 ⇒ 指纹不同',
  contentFingerprint('abc') !== contentFingerprint('abd'))
ok('结尾多一个空行 ⇒ 指纹不变（去空白后比）',
  contentFingerprint('abc\n') === contentFingerprint('abc  '))
ok('指纹是 16 位十六进制',
  /^[0-9a-f]{16}$/.test(contentFingerprint('abc')))
ok('自检文案的指纹是稳定的（两次算一样）',
  contentFingerprint(selfText) === contentFingerprint(selfText))
ok('真告警文案的指纹跟自检不同（真告警不会被去重误伤）',
  contentFingerprint(text) !== contentFingerprint(selfText))
ok('**去重只对自检生效**（真告警一律照推）',
  alertSrc.includes('if (isSelfTest && ledgerFile)'))
ok('去重判据不靠调用方传开关（调用方误传也伤不到真告警）',
  !/deps\s*&&\s*deps\.dedupeBy/.test(alertSrc) && !/deps\.dedupeBy\s*===/.test(alertSrc))

console.log('\n== ⑧ 推送台账（boss拍板 A1 第 3 处）==')
{
  const tmpDir = mkdtempSync(join(tmpdir(), '哨兵台账自测_'))
  const ledger = join(tmpDir, '推送台账.jsonl')
  const fp = contentFingerprint('内容A')
  ok('台账一开始是空的（没推过 ⇒ 没推过）',
    findFingerprint(ledger, fp).seen === false)
  appendPushLedger(ledger, { at: '2026-10-24 23:59:00', fp, kind: '自检', title: 'x', models: [] })
  ok('写进台账之后 ⇒ 查得到推过了',
    findFingerprint(ledger, fp).seen === true)
  ok('台账里记下了推送时刻',
    findFingerprint(ledger, fp).at === '2026-10-24 23:59:00')
  ok('另一个指纹查不到（没推过）',
    findFingerprint(ledger, contentFingerprint('内容B')).seen === false)
  // 关键：台账是**文件**⇒ 重新读一遍还在 ⇒ 模拟重启后依然记得
  const again = findFingerprint(ledger, fp)
  ok('**重启后仍记得**（台账落盘 ⇒ 不靠内存计数）', again.seen === true)
  // 台账里不该存正文（正文在报告文件里）
  const raw = readFileSync(ledger, 'utf8')
  ok('台账只记指纹不记正文（省事又不泄内容）', !raw.includes('内容A'))
  rmSync(tmpDir, { recursive: true, force: true })
}
rmSync(healthTmpDir, { recursive: true, force: true })

console.log('\n=== 全部通过：' + pass + ' 条 ===')
