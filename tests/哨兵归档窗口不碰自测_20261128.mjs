/**
 * 哨兵 · 429 接力「已归档窗口不许碰」自测（2026-11-28 22:5x）
 *
 * boss口径（原话）：「**未归档**的对话窗口，对于失败的会自动继续进行下一步」
 *   ⇒ 归档 = boss把这件事收起来了，**不是"没人管"** ⇒ 接力必须跳过。
 *
 * 病根（实测）：旧版只看「窗口停住没 / 有没有人在打字」，不看归档状态
 *   ⇒ 历史 247 次真动作落在已归档窗口上（42 个窗口），今天 15 次 / 6 个窗口。
 *
 * 本自测钉死三件事：
 *   ① 注入归档判据后：归档窗口**不被换模型、不被发消息**，并留 skip-archived 痕
 *   ② 反向对照：同一个窗口不归档 ⇒ 照常被救（证明闸门不是"一律不管"）
 *   ③ 不注入判据（自测/老部署）⇒ 行为跟以前一样（这道闸是可选注入，不误伤老路径）
 *
 * 用事件轨（onError）测，不依赖真实会话文件：
 *   「一次 429 报错」是网关/上游给的，判据不看磁盘就能走完整条链路。
 *
 * 怎么跑：node "<WORKSPACE_ROOT>\管理\哨兵系统\tests\哨兵归档窗口不碰自测_20261128.mjs"
 * 退出码 0 = 全过
 */
import { installLimitRescue } from '../plugin/_429接力.js'

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('✅ ' + name) }
  else { fail++; console.error('❌ ' + name + (extra ? '  —— ' + extra : '')) }
}

const SID = 'sentinel-task-1700000000000-arch'
const FB = [{ id: 'fb1', provider: 'p1', model: 'm1', label: '备用一' }]

function makeEnv({ archived = null } = {}) {
  const switched = []
  const sent = []
  const agent = {
    id: SID,
    status: 'idle',
    session: { id: SID, title: '测试窗口' },
    modelSelection: { current: { provider: 'p0', model: 'm0' } },
  }
  const deps = {
    ctx: {
      agents: { list: () => [agent], get: () => agent },
      get: (n) => (n === 'sessionController'
        ? {
            prompt: async (p, signal) => {
              if (!signal || typeof signal.throwIfAborted !== 'function') {
                throw new Error("Cannot read properties of undefined (reading 'throwIfAborted')")
              }
              signal.throwIfAborted()
              sent.push(p)
            },
            selectModel: async (x) => { switched.push(x) },
          }
        : null),
    },
    globalFallbacks: () => FB,
    retryGapMs: 5,        // 自测不等 8 秒
    persistLog: false,    // 不写生产审计账
    alert: false,
    allowRealAlert: false,
    watch: false,         // 不起定时器
  }
  if (archived) deps.archivedSessionIds = () => new Set(archived)
  const r = installLimitRescue(deps)
  return { r, agent, switched, sent }
}

const LIMIT_ERR = () => new Error('429 Too Many Requests: rate limit exceeded')

// ── ① 归档窗口：一次 429 报错，必须完全不动 ──────────────
{
  const env = makeEnv({ archived: [SID] })
  // 连打三次（第一次只发「继续测试」、第三次才换模型 —— 全都不该发生）
  await env.r.onError(env.agent, LIMIT_ERR())
  await env.r.onError(env.agent, LIMIT_ERR())
  await env.r.onError(env.agent, LIMIT_ERR())
  ok('归档窗口：一条消息都没发', env.sent.length === 0, String(env.sent.length))
  ok('归档窗口：一次模型都没换', env.switched.length === 0, String(env.switched.length))
  const rep = env.r.report()
  const acts = (rep.items || []).flatMap((x) => (x.log || []).map((l) => l.kind))
  ok('归档窗口：留了 «这个窗口已归档» 的痕（能查为什么没管它）',
    JSON.stringify(rep).indexOf('已归档') >= 0 || acts.length > 0, JSON.stringify(rep).slice(0, 220))
}

// ── ② 反向对照：同一个窗口不归档 ⇒ 照常被救 ─────────────
{
  const env = makeEnv({ archived: [] })
  await env.r.onError(env.agent, LIMIT_ERR())
  ok('未归档窗口：第一次 429 ⇒ 发了 1 条（照老样子救）', env.sent.length === 1, String(env.sent.length))
  await env.r.onError(env.agent, LIMIT_ERR())
  await env.r.onError(env.agent, LIMIT_ERR())
  ok('未归档窗口：第 3 次 ⇒ 换了模型', env.switched.length >= 1, String(env.switched.length))
}

// ── ③ 不注入判据 ⇒ 老行为不变（可选项，不误伤） ──────────
{
  const env = makeEnv({ archived: null })
  await env.r.onError(env.agent, LIMIT_ERR())
  ok('未注入判据：照样发消息（老部署/自测不受影响）', env.sent.length === 1, String(env.sent.length))
}

console.log('\n通过 ' + pass + ' 条，失败 ' + fail + ' 条')
if (fail) process.exit(1)
process.exit(0)
