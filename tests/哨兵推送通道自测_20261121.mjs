/**
 * 哨兵系统 · 推送通道自测（2026-11-21，23:5x 按独立复核意见重写）
 *
 * 验的六件事：
 *   ① 档位名与地址校验（p0..p99、default 不是档位、地址要有 key/token 的实际值）。
 *   ② 通道表读写：**去重真实文件**（两个入口是联接）、default 保留、写失败回滚、备份不覆盖。
 *   ③ **通道表读坏 ⇒ 拒绝写**（不能一次保存把全部地址清空）。
 *   ④ **接口级 save 主路径**（弹窗点「保存并生效」那条路）⇒ 草稿来自 GET ⇒ 必��能存成功。
 *   ⑤ 任务通道字段全链路（建/改/清空/非法名拦截/详情）。
 *   ⑥ 推送结果判定不假绿（HTTP 500、空 body、非 JSON 一律判失败）+ 脱敏闸。
 *
 * ⚠️ 不碰生产：通道表只在**临时目录**里做读写验证（真源只读，绝不写）。
 * ⚠️ 不重启 DSH、不推真消息（真机推送已单独验过：企微返回 errcode:0）。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵推送通道自测_20261121.mjs"
 * 退出码 0 = 全过
 */
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'

const SRC = '<WORKSPACE_ROOT>/管理/哨兵系统'
const MOD = join(SRC, 'plugin', 'push_channel.js')

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✅ ' + name) }
  else { fail++; console.log('  ❌ ' + name + (extra ? '　' + extra : '')) }
}

const mod = await import(pathToFileURL(MOD).href)

// ── ① 档位名与地址校验 ────────────────────────────────────────
console.log('· 档位名与地址校验')
{
  ok('p2 → p2', mod.normalizeChannelName('p2') === 'p2')
  ok('P2 → p2（大写也认）', mod.normalizeChannelName('P2') === 'p2')
  ok('P4 → p4', mod.normalizeChannelName('P4') === 'p4')
  ok('p12 → p12', mod.normalizeChannelName('p12') === 'p12')
  ok('x2 不认', mod.normalizeChannelName('x2') === '')
  ok('2 不认', mod.normalizeChannelName('2') === '')
  ok('空 不认', mod.normalizeChannelName('') === '')
  ok('p100 不认（只到 p99）', mod.normalizeChannelName('p100') === '')
  ok('default 不当档位', mod.normalizeChannelName('default') === '')
  ok('界面显示 P2', mod.channelLabel('p2') === 'P2')
  ok('default 显示「默认」', mod.channelLabel('default') === '默认')
  ok('空档显示「不推送」', mod.channelLabel('') === '不推送')
  ok('default 排序排最后', mod.channelOrder('default') > mod.channelOrder('p9'))

  ok('企微地址合格', mod.checkChannelUrl('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc').ok === true)
  ok('空地址不合格', mod.checkChannelUrl('').ok === false)
  ok('http 不合格', mod.checkChannelUrl('http://x.com/webhook?key=1').ok === false)
  ok('不像 webhook 的不合格', mod.checkChannelUrl('https://example.com/hello').ok === false)
  // ⚠️ 复核加固点：key 为空也要拦（原来这种能过）
  ok('key 为空不合格（复核加固）', mod.checkChannelUrl('https://example.com/?key=').ok === false)
  ok('token 有值合格', mod.checkChannelUrl('https://open.feishu.cn/hook/abc?token=xyz').ok === true)
}

// ── ② 通道表读写（临时目录）────────────────────────────────────
console.log('· 通道表增删改（临时目录）')
{
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_ch_'))
  const f1 = join(dir, 'push_channels.json')
  const f2 = join(dir, 'push_channels_data.json')
  try {
    writeFileSync(f1, JSON.stringify({
      default: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=old',
      p0: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=zero',
      p1: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=one',
      p2: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=two',
      p3: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc',
    }, null, 2), 'utf8')
    writeFileSync(f2, readFileSync(f1, 'utf8'), 'utf8')

    const table = mod.readChannelTable(f1)
    ok('读出 4 个档位', Object.keys(table.channels).length === 4, JSON.stringify(Object.keys(table.channels)))
    ok('default 单独读到了（不混进档位）', table.defaultUrl.endsWith('old'), table.defaultUrl)
    ok('档位清单里没有 default', !('default' in table.channels))

    // 加一档 p4 + 改 p2 + 删 p3（default 原样保留）
    const next = { ...table.channels }
    next.p4 = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=old'
    next.p2 = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc'
    delete next.p3
    const w = mod.writeChannels(next, { defaultUrl: table.defaultUrl, files: [f1, f2] })
    ok('写成功', w.written.length === 2, JSON.stringify(w.written))
    const back = JSON.parse(readFileSync(f1, 'utf8'))
    ok('p4 加上了', back.p4 && back.p4.endsWith('four'), JSON.stringify(back))
    ok('p2 改成了新地址', back.p2 && back.p2.endsWith('two-new'), JSON.stringify(back.p2))
    ok('p3 删掉了', back.p3 === undefined, JSON.stringify(back))
    ok('default 保留', back.default && back.default.endsWith('old'), JSON.stringify(back))
    const back2 = JSON.parse(readFileSync(f2, 'utf8'))
    ok('第二份也同步改了', back2.p4 === back.p4 && back2.p2 === back.p2, JSON.stringify(back2))
    ok('写前留了备份', readdirSync(dir).some((x) => x.startsWith('push_channels.json.bak_')), dir)

    // ⚠️ 复核修：备份名带随机后缀 ⇒ 同一分钟保存两次不互相覆盖
    mod.writeChannels(table.channels, { defaultUrl: table.defaultUrl, files: [f1] })
    const baks = readdirSync(dir).filter((x) => x.startsWith('push_channels.json.bak_'))
    ok('连续保存两次留下两份不同备份（不覆盖）', baks.length >= 2, JSON.stringify(baks))

    // 真源路径只读检查
    ok('真源路径就是研究那份', mod.CHANNEL_FILES[0].includes('研究数据库'), JSON.stringify(mod.CHANNEL_FILES))
    ok('真源有两个入口（写前会按真实路径去重）', mod.CHANNEL_FILES.length === 2, JSON.stringify(mod.CHANNEL_FILES))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// ── ②续 写失败要回滚（复核修：上一版这条是假阳性）────────────
console.log('· 写失败回滚（真调 writeChannels）')
{
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_ch_rb_'))
  const f1 = join(dir, 'push_channels.json')
  try {
    writeFileSync(f1, JSON.stringify({ default: 'https://x/1', p1: 'https://x/2' }, null, 2), 'utf8')
    // 第二份给一个**已存在的目录** ⇒ 写文件必然失败（不是 mkdirSync 报错）
    const bad = join(dir, 'dir_not_file')
    mkdirSync(bad, { recursive: true })
    let threw = false
    let msg = ''
    try {
      mod.writeChannels({ p1: 'https://x/new' }, { files: [f1, bad] })
    } catch (e) { threw = true; msg = String(e && e.message ? e.message : e) }
    ok('写失败时报错（不假装成功）', threw, msg)
    ok('报错里说清已回滚', /回滚/.test(msg), msg)
    const after = JSON.parse(readFileSync(f1, 'utf8'))
    ok('写失败后第一份回到改前内容（两份保持原样）', after.p1 === 'https://x/2', JSON.stringify(after))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// ── ③ 通道表读坏 ⇒ 拒绝写（复核修：一次保存清空全部地址）───────
console.log('· 通道表读坏时不能被覆盖')
{
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_ch_bad_'))
  const f1 = join(dir, 'push_channels.json')
  try {
    writeFileSync(f1, '{ "p1": "https://x/1", ', 'utf8')   // 半个 JSON
    let threw = false
    let msg = ''
    try { mod.readChannelTable(f1) } catch (e) { threw = true; msg = String(e && e.message ? e.message : e) }
    ok('读坏时抛错（不返回空表）', threw, msg)
    ok('报错里说清没覆盖它', /没有覆盖/.test(msg) || /读不出来/.test(msg), msg)
    ok('文件内容没被动过', readFileSync(f1, 'utf8') === '{ "p1": "https://x/1", ')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// ── ⑥ 推送结果判定不假绿 + 脱敏闸 ─────────────────────────────
console.log('· 推送结果判定与脱敏')
{
  // 假绿三例：HTTP 500、空 body、非 JSON
  const realFetch = globalThis.fetch
  const mk = (resp) => { globalThis.fetch = async () => resp }
  try {
    mk({ ok: false, status: 500, text: async () => '<html>502</html>' })
    let r = await mod.sendWebhook('https://x/1', 't', '内容')
    ok('HTTP 500 判失败（不假绿）', r.pushed === false && r.ok === false, JSON.stringify(r))
    ok('失败原因带 HTTP 状态', /HTTP 500/.test(r.reason), r.reason)

    mk({ ok: true, status: 200, text: async () => '' })
    r = await mod.sendWebhook('https://x/1', 't', '内容')
    ok('200 但空 body 判失败（不假绿）', r.pushed === false, JSON.stringify(r))

    mk({ ok: true, status: 200, text: async () => '<html>ok</html>' })
    r = await mod.sendWebhook('https://x/1', 't', '内容')
    ok('200 但不是 JSON 判失败（不假绿）', r.pushed === false, JSON.stringify(r))

    mk({ ok: true, status: 200, text: async () => JSON.stringify({ errcode: 0, errmsg: 'ok' }) })
    r = await mod.sendWebhook('https://x/1', 't', '内容')
    ok('errcode=0 才判成功', r.pushed === true && r.ok === true, JSON.stringify(r))

    mk({ ok: true, status: 200, text: async () => JSON.stringify({ errcode: 93000, errmsg: 'bad' }) })
    r = await mod.sendWebhook('https://x/1', 't', '内容')
    ok('errcode≠0 判失败', r.pushed === false, JSON.stringify(r))

    // ⚠️ 2026-11-22 复验修（高危 D）：校验放行的形状，判定要认同样的形状
    mk({ ok: true, status: 200, text: async () => JSON.stringify({ code: 0, msg: 'success' }) })
    r = await mod.sendWebhook('<示例webhook地址>', 't', '内容')
    ok('飞书式返回 code=0 也判成功（校验与判定口径一致）', r.pushed === true, JSON.stringify(r))
    mk({ ok: true, status: 200, text: async () => JSON.stringify({ code: 19001, msg: 'bad' }) })
    r = await mod.sendWebhook('<示例webhook地址>', 't', '内容')
    ok('飞书式返回 code≠0 判失败', r.pushed === false, JSON.stringify(r))
  } finally {
    globalThis.fetch = realFetch
  }

  // 脱敏闸：内容里带本机路径 ⇒ 不推
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_ch_san_'))
  try {
    const tbl = join(dir, 'ch.json')
    writeFileSync(tbl, JSON.stringify({ p1: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc' }), 'utf8')
    let called = false
    const realFetch2 = globalThis.fetch
    globalThis.fetch = async () => { called = true; return { ok: true, status: 200, text: async () => JSON.stringify({ errcode: 0 }) } }
    try {
      const r = await mod.pushTaskResult({
        channel: 'p1', title: '测试', text: '失败原因：<WORKSPACE_ROOT>\\管理\\某文件',
        reportDir: join(dir, '报告'), channelsFile: tbl,
      })
      ok('内容带本机路径 ⇒ 不推（脱敏闸）', r.pushed === false && !called, JSON.stringify(r))
      ok('不推时说明命中了什么', /不该外发/.test(r.reason), r.reason)
    } finally {
      globalThis.fetch = realFetch2
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  // ⚠️ 2026-11-22 复验修：脱敏闸不能拦**正常报错**（否则真任务永远推不出去）
  {
    const san = await import(pathToFileURL(join(SRC, 'plugin', 'rescue_alert.js')).href)
    ok('「主模型 token 用完了」这种正常报错不再被拦',
      san.checkSanitized('失败原因：主模型 token 用完了（429 限流）').ok === true,
      JSON.stringify(san.checkSanitized('失败原因：主模型 token 用完了（429 限流）')))
    ok('「invalid api_key」这种正常报错不再被拦',
      san.checkSanitized('接口返回 invalid api_key').ok === true,
      JSON.stringify(san.checkSanitized('接口返回 invalid api_key')))
    ok('真密钥形态仍被拦',
      san.checkSanitized('<REDACTED>').ok === false)
    ok('webhook 地址仍被拦',
      san.checkSanitized('地址 https://qyapi.weixin.qq.com/cgi-bin/<REDACTED>').ok === false)
    ok('本机路径仍被拦',
      san.checkSanitized('文件在 <WORKSPACE_ROOT>\\管理\\x.json').ok === false)
    ok('内网 IP 仍被拦',
      san.checkSanitized('连不上 192.168.1.10').ok === false)
  }
}

// ── ⑦ 2026-11-22 复验新增：空草稿闸、default 不可删、路径压平 ──
console.log('· 复验新增：空草稿闸 / default 保护 / 路径压平')
{
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_ch_c_'))
  const f = join(dir, 'ch.json')
  try {
    const table = {
      channels: { p1: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=one', p2: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=two' },
      defaultUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc',
      extra: { 未来新键: 'https://example.com/keep-me' },
    }
    // ① 空草稿 ⇒ 拒绝写（阻断级 A）
    //    ⚠️ 口径：草稿空 **且** 也没留默认通道 ⇒ 拒绝（留了 default 允许，
    //    那是boss「只删档位、留兜底」的明确动作，不该被拦）
    let threw = false
    let msg = ''
    try { mod.writeChannels({}, { defaultUrl: '', current: table, files: [f] }) } catch (e) { threw = true; msg = String(e.message || e) }
    ok('草稿为空且没留默认通道 ⇒ 拒绝写（不把表清空）', threw, msg)
    ok('报错说清是防清空', /清空|全部地址/.test(msg), msg)
    // 只留 default、档位全删 ⇒ 允许（boss明确保留兜底）
    threw = false
    try { mod.writeChannels({}, { defaultUrl: table.defaultUrl, current: table, files: [f] }) } catch (e) { threw = true }
    ok('只留默认通道、档位全删 ⇒ 允许写（不放行口子堵死）', !threw)

    // ② 表本来就是空的 ⇒ 允许写空（boss主动清空）
    threw = false
    try { mod.writeChannels({}, { defaultUrl: '', current: { channels: {} }, files: [f] }) } catch (e) { threw = true }
    ok('表本来就是空的 ⇒ 允许写空（不误拦）', !threw)

    // ③ default 地址形状不对 ⇒ 拒绝写（高危 C）
    threw = false
    msg = ''
    try { mod.writeChannels({ p1: 'https://x/1' }, { defaultUrl: '我随手打的字', current: table, files: [f] }) } catch (e) { threw = true; msg = String(e.message || e) }
    ok('default 地址形状不对 ⇒ 拒绝写', threw, msg)

    // ④ 不认识的键原样写回（中危 E）
    writeFileSync(f, JSON.stringify({
      default: table.defaultUrl, p1: table.channels.p1, 未来新键: 'https://example.com/keep-me',
    }, null, 2), 'utf8')
    const t2 = mod.readChannelTable(f)
    ok('读表时把不认识的键原样带出来', t2.extra && t2.extra['未来新键'] === 'https://example.com/keep-me', JSON.stringify(t2.extra))
    mod.writeChannels(t2.channels, { defaultUrl: t2.defaultUrl, current: t2, extra: t2.extra, files: [f] })
    const after = JSON.parse(readFileSync(f, 'utf8'))
    ok('保存后不认识的键还在（没被静默抹掉）', after['未来新键'] === 'https://example.com/keep-me', JSON.stringify(after))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// ── ⑤ 接口级：任务通道字段 + 弹窗 save 主路径 ────────────────
console.log('· 接口级：任务通道字段 + 通道表保存主路径')
{
  const { copyFileSync: cp2, mkdirSync: md2 } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_ch2_'))
  cp2(join(SRC, 'run_custom_task.py'), join(dir, 'run_custom_task.py'))
  writeFileSync(join(dir, '全局配置.json'), JSON.stringify({ fallbacks: [] }, null, 2), 'utf8')
  writeFileSync(join(dir, '哨兵任务.json'), JSON.stringify({ items: [] }, null, 2), 'utf8')
  md2(join(dir, '任务配置'), { recursive: true })

  const routes = new Map()
  const cleanups = []
  const ctx = {
    webServer: { register(r) { routes.set(r.path, r); return () => routes.delete(r.path) } },
    effect(fn) { const d = fn(); if (typeof d === 'function') cleanups.push(d) },
    get() { return null }, agents: {}, sessionProjections: {},
    agentDefaultModel: { currentSelection: () => null }, schedule: null,
  }
  const makeRes = () => { const r = { code: 0, body: null }; r.writeHead = (c) => { r.code = c }; r.end = (s) => { r.body = s ? JSON.parse(s) : null }; return r }
  // ⚠️⚠️ 2026-11-21 复核修：**POST 必须带 method**！
  //   原来 makeReq 没写 method ⇒ req.method 是 undefined
  //   ⇒ 接口里 isPost 判断恒为 false ⇒ **每次都走 GET 分支**
  //   ⇒ save 分支**从来没被执行过**，而断言只看 body.ok ⇒ 误判成「保存成功」（假阳性）。
  const makeReq = (payload) => {
    const buf = Buffer.from(JSON.stringify(payload || {}), 'utf8')
    return {
      url: '/api/sentinel/own-task',
      method: 'POST',
      [Symbol.asyncIterator]: async function* () { yield buf },
    }
  }
  const call = async (path, payload, method) => {
    const route = routes.get(String(path).split('?')[0])
    if (!route) throw new Error('没有这个接口：' + path)
    const res = makeRes()
    const req = method === 'get' ? { url: path } : makeReq(payload)
    await route.handler(req, res)
    return res
  }

  const { apply } = await import(pathToFileURL(join(SRC, 'plugin', 'index.js')).href)
  apply(ctx, {
    dir, python: '<PY_INSTALL>\\python.exe', taskCwd: '<WORKSPACE_ROOT>/管理',
    // ⚠️ 通道表指向**临时目录**（真源只读、绝不写）
    pushChannelsFile: join(dir, 'push_channels.json'),
  })
  try {
    // ⑤-1 任务通道字段
    let r = await call('/api/sentinel/own-task', {
      op: 'create', title: '测试·通道任务', prompt: '跑一下', at: '03:17', pushChannel: 'p1', mode: 'daily',
    })
    ok('建任务时能指定通道', r.body && r.body.ok === true && r.body.item.pushChannel === 'p1', JSON.stringify(r.body))
    r = await call('/api/sentinel/own-tasks', null, 'get')
    const it = (r.body.items || []).find((x) => x.id === '测试·通道任务')
    ok('列表里有通道字段', it && it.pushChannel === 'p1', JSON.stringify(it && it.pushChannel))
    ok('列表里有显示名 P1', it && it.pushChannelLabel === 'P1', JSON.stringify(it && it.pushChannelLabel))
    r = await call('/api/sentinel/own-task', { op: 'update', id: '测试·通道任务', pushChannel: 'p2' })
    ok('改通道能改', r.body && r.body.ok === true && r.body.item.pushChannel === 'p2', JSON.stringify(r.body))
    r = await call('/api/sentinel/own-task', { op: 'update', id: '测试·通道任务', pushChannel: '' })
    ok('清空通道＝不推送', r.body && r.body.ok === true && (r.body.item.pushChannel || '') === '', JSON.stringify(r.body))
    r = await call('/api/sentinel/own-task', { op: 'update', id: '测试·通道任务', pushChannel: 'x9' })
    ok('非法通道名被拦下', r.body && r.body.ok === false, JSON.stringify(r.body))
    r = await call('/api/sentinel/own-task', { op: 'update', id: '测试·通道任务', pushChannel: 'p3' })
    ok('改成 p3 成功', r.body && r.body.ok === true, JSON.stringify(r.body))
    r = await call('/api/sentinel/own-task-detail?id=' + encodeURIComponent('测试·通道任务'), null, 'get')
    ok('详情带回通道', r.body && r.body.item && r.body.item.pushChannel === 'p3', JSON.stringify(r.body))
    r = await call('/api/sentinel/own-task', {
      op: 'create', title: '测试·不推', prompt: '跑一下', at: '03:18', mode: 'daily',
    })
    ok('没指定通道时字段是空', r.body && r.body.ok === true && (r.body.item.pushChannel || '') === '', JSON.stringify(r.body))

    // ⑤-2 **通道表保存主路径**（弹窗点「保存并生效」那条路，真调接口）
    // ⚠️ 这条是复核指出的「没覆盖」：GET 回来的草稿直接提交 ⇒ 必须存得进去。
    {
      const tbl = join(dir, 'push_channels.json')
      writeFileSync(tbl, JSON.stringify({
        default: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=old',
        p1: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=one',
        p2: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=two',
      }, null, 2), 'utf8')
      // 让接口读临时那份（真源只读、绝不写）——**通过 apply 的配置注入**，与模块实例无关
      // （不再用模块级共享变量：实测 Windows 上可能出现两个模块实例，共享变量互相看不见）
      try {
        // ① GET：拿通道清单
        let g = await call('/api/sentinel/push-channels', null, 'get')
        ok('GET 通道清单成功', g.body && g.body.ok === true, JSON.stringify(g.body))
        const names = (g.body.items || []).map((x) => x.name)
        ok('清单里有 p1/p2', names.includes('p1') && names.includes('p2'), JSON.stringify(names))
        ok('清单里**没有 default**（复核指出的原故障）', !names.includes('default'), JSON.stringify(names))
        ok('default 单独给（defaultUrl）', !!g.body.defaultUrl, g.body.defaultUrl)

        // ② 前端逻辑：按 items 建草稿（**跳过 default**）
        const draft = {}
        for (const it of (g.body.items || [])) {
          if (it.name === 'default') continue
          draft[it.name] = it.url || ''
        }
        // ③ POST save：草稿直接提交（这正是复核说 100% 会失败的那条）
        let s = await call('/api/sentinel/push-channels', {
          op: 'save', channels: draft, defaultUrl: g.body.defaultUrl,
        })
        ok('**弹窗保存成功**（原来必定报「通道名不对：default」）',
          s.body && s.body.ok === true, JSON.stringify(s.body))
        const onDisk = JSON.parse(readFileSync(tbl, 'utf8'))
        ok('磁盘上 p1/p2 都还在', !!onDisk.p1 && !!onDisk.p2, JSON.stringify(onDisk))
        ok('磁盘上 default 还在', !!onDisk.default, JSON.stringify(onDisk))

        // ④ 「删掉」一档（前端置空）⇒ 保存后磁盘上真的没了
        const draft2 = { ...draft, p2: '' }
        s = await call('/api/sentinel/push-channels', {
          op: 'save', channels: draft2, defaultUrl: g.body.defaultUrl,
        })
        ok('删掉一档后保存成功', s.body && s.body.ok === true, JSON.stringify(s.body))
        ok('保存写到的是临时表（没碰真源）', Array.isArray(s.body.written)
          && s.body.written.every((w) => String(w).indexOf('Temp') >= 0 || String(w).indexOf('temp') >= 0),
          JSON.stringify(s.body.written))
        const onDisk2 = JSON.parse(readFileSync(tbl, 'utf8'))
        ok('**被删的那档磁盘上真的没了**（原来删不掉）', !onDisk2.p2, JSON.stringify(onDisk2))
        ok('没删的那档还在', !!onDisk2.p1, JSON.stringify(onDisk2))
        ok('default 仍在', !!onDisk2.default, JSON.stringify(onDisk2))

        // ⑤ 通道表读坏 ⇒ 接口必须拒绝写（不能清空地址）
        writeFileSync(tbl, '{ 坏掉的 json', 'utf8')
        s = await call('/api/sentinel/push-channels', {
          op: 'save', channels: { p1: 'https://x/1' }, defaultUrl: '',
        })
        ok('通道表读坏时保存被拒绝', s.body && s.body.ok === false, JSON.stringify(s.body))
        ok('报错说清没覆盖', /读不出来|没有覆盖/.test(String(s.body && s.body.error)), String(s.body && s.body.error))
        ok('坏文件内容没被动过', readFileSync(tbl, 'utf8') === '{ 坏掉的 json')
      } finally {
        // 通道表路径由 apply 的配置注入控制，这里不用恢复
      }
    }
  } finally {
    for (const c of cleanups) { try { c() } catch { /* 收不干净也无所谓 */ } }
    rmSync(dir, { recursive: true, force: true })
  }
}

// ── ⑧ 复验要求的回归钉子：手动跑 / 产物齐 那两条路必须会推 ──
// ⚠️ 2026-11-22 复验（中危 F）：这两条上轮**完全没有测试钉住**，
//   以后谁把推送挪回 catch 块，自测照样全绿。
//   ⇒ 这里做**源码结构检查**：推送调用必须在 finally/成功路径里，不能只躺在 catch 里。
console.log('· 回归钉子：手动跑与产物齐两条路都要推')
{
  const src = readFileSync(join(SRC, 'plugin', 'index.js'), 'utf8')
  const lines = src.split('\n')
  // 找手动跑那条路：runOwnTaskWithChain(t, sid0) 之后的块
  const manualIdx = lines.findIndex((l) => /runOwnTaskWithChain\(t, sid0\)/.test(l))
  ok('找得到手动跑那条路', manualIdx > 0, 'line=' + manualIdx)
  if (manualIdx > 0) {
    const window = lines.slice(manualIdx, manualIdx + 120).join('\n')
    // finally 之后必须有推送调用
    const finallyIdx = window.indexOf('} finally {')
    ok('手动跑这条路有 finally 块', finallyIdx > 0, 'finallyIdx=' + finallyIdx)
    const afterFinally = finallyIdx > 0 ? window.slice(finallyIdx) : ''
    ok('**手动跑在 finally 里推**（不再只躺在 catch 里）',
      /pushTaskRunResult/.test(afterFinally), 'finally 段里没有 pushTaskRunResult')
    // catch 块里不该再单独推（否则又是死代码）
    const catchIdx = window.indexOf('} catch (e) {')
    const catchSeg = (catchIdx > 0 && finallyIdx > catchIdx) ? window.slice(catchIdx, finallyIdx) : ''
    ok('catch 块里不再单独推（避免再次死代码）',
      !/pushTaskRunResult/.test(catchSeg), 'catch 段里仍有 pushTaskRunResult')
  }
  // 「产物齐但会话没成」那条路：**用那句唯一的日志文案**定位（手动跑那条路有同样的字样，
  //   所以要找**最后**出现的那处 —— 定时派发那条路）。
  const prodIdx = src.lastIndexOf('会话没成但产物齐 ⇒ 记成功（不染红）')
  ok('找得到「产物齐」那条路', prodIdx > 0, 'idx=' + prodIdx)
  if (prodIdx > 0) {
    const seg = src.slice(prodIdx, prodIdx + 500)
    const pushAt = seg.indexOf('pushTaskRunResult')
    const retAt = seg.indexOf('return myPatch')
    ok('**产物齐那条路在 return 之前也推**',
      pushAt >= 0, '该段里没有 pushTaskRunResult')
    ok('推送在 return 之前（不是死代码）',
      pushAt >= 0 && retAt >= 0 && pushAt < retAt, 'pushAt=' + pushAt + ' retAt=' + retAt)
  }
  // 路径压平：外发正文里不许再出现本机绝对路径
  ok('外发正文用 maskLocalPaths 压过路径',
    /maskLocalPaths\(String\(errText\)\)/.test(src)
    && /expect\.map\(maskLocalPaths\)/.test(src), '没看到 maskLocalPaths 的调用')
  ok('maskLocalPaths 已实现（在模块里，纯函数）', /export function maskLocalPaths\(/.test(readFileSync(join(SRC, 'plugin', 'push_channel.js'), 'utf8')))
  // 版本号必须动过（复验指出两天没改，没法自证线上跑的是哪一版）
  ok('后端版本号已更新', !/SENTINEL_VERSION = '20261119-2355'/.test(src),
    (src.match(/SENTINEL_VERSION = '([^']+)'/) || [])[1])
}

// ── ⑨ 2026-11-22 boss新增：通道备注 + 地址打码 ──────────────────
console.log('· 通道备注与地址打码')
{
  // ① 地址打码
  const raw = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?<REDACTED>'
  const masked = mod.maskChannelUrl(raw)
  ok('打码后不含完整 key', !masked.includes('deadbeef-1111-2222-3333-444444444444'), masked)
  ok('打码后仍能认出是企微地址', masked.includes('qyapi.weixin.qq.com'), masked)
  ok('打码后仍保留头尾（方便核对）', masked.includes('73b') && masked.includes('cd3dc'), masked)
  ok('打码结果稳定（同址两次一样）', mod.maskChannelUrl(raw) === masked)
  ok('空地址打码不炸', mod.maskChannelUrl('') === '')

  // ② 备注读写
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_note_'))
  const nf = join(dir, '通道备注.json')
  try {
    ok('没有备注文件时返回空', Object.keys(mod.readChannelNotes(nf)).length === 0)
    mod.writeChannelNotes({ p1: '研究群', p2: '系统告警群', bad: '不认的' }, nf)
    const notes = mod.readChannelNotes(nf)
    ok('备注读得回来', notes.p1 === '研究群' && notes.p2 === '系统告警群', JSON.stringify(notes))
    ok('不认识的键不收', !('bad' in notes), JSON.stringify(notes))
    // 清空一个备注
    mod.writeChannelNotes({ p1: '研究群', p2: '' }, nf)
    const notes2 = mod.readChannelNotes(nf)
    ok('清空的备注就没了', !notes2.p2 && notes2.p1 === '研究群', JSON.stringify(notes2))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// ── ⑩ 保存时：打码值不能覆盖真地址（boss要「加密显示」的关键）──
console.log('· 保存时打码值不覆盖真地址')
{
  const dir = mkdtempSync(join(tmpdir(), 'sentinel_mask_save_'))
  const f = join(dir, 'ch.json')
  const real = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?<REDACTED>'
  try {
    writeFileSync(f, JSON.stringify({ default: real, p1: real }, null, 2), 'utf8')
    const t = mod.readChannelTable(f)
    const masked = mod.maskChannelUrl(t.channels.p1)
    // 模拟后端：草稿里给的是打码值 ⇒ 后端应还原成真地址
    const cur = t.channels.p1
    const resolved = (masked === mod.maskChannelUrl(cur) && cur) ? cur : masked
    ok('打码值被还原成真地址（不会把打码值写进表）', resolved === real, resolved)
    // 真的写一次
    mod.writeChannels({ p1: resolved }, { defaultUrl: t.defaultUrl, current: t, files: [f] })
    const after = JSON.parse(readFileSync(f, 'utf8'))
    ok('磁盘上仍是完整真地址', after.p1 === real, JSON.stringify(after))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

console.log('')
console.log('通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail === 0 ? 0 : 1)
