/**
 * 验证「类型名归一化」：日期不该混进类型名（2026-11-29 13:5x）
 *
 * 真 bug：`[晨报 2026-11-25] …` 被解析成类型「晨报 2026-11-25」，
 *   boss按「晨报」授权白名单 ⇒ 永远匹配不上 ⇒ 这类活永远跑不了。
 *   （真实待办池里就有这两条，一直卡在"只读"。）
 */
import { classifyAiTodo } from '../plugin/ai_auto.js'

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('✅ ' + name) }
  else { fail++; console.error('❌ ' + name + (extra ? '  —— ' + extra : '')) }
}

const rules = [
  { id: 'w1', todoType: '晨报', workspace: '', action: 'create_deliverable', enabled: true },
  { id: 'w2', todoType: '研究刷新', workspace: '', action: 'create_deliverable', enabled: true },
]

// ① 带日期的标题，按「晨报」授权必须能命中
{
  const t = { id: 'a1', title: '[晨报 2026-11-25] 5 条待挂链候选', workspace: '', status: 'pending', kind: 'queue' }
  const c = classifyAiTodo(t, rules, 4)
  ok('① 带日期标题「[晨报 2026-11-25]」按「晨报」授权能命中', c.bucket === 'whitelist', JSON.stringify(c))
}

// ② 带批次号仍要能命中（原有行为不能坏）
{
  const t = { id: 'a2', title: '[研究刷新 21/22] 陈旧研究补录', workspace: '', status: 'pending', kind: 'queue' }
  const c = classifyAiTodo(t, rules, 4)
  ok('② 带批次「21/22」按「研究刷新」授权仍能命中', c.bucket === 'whitelist', JSON.stringify(c))
}

// ③ 「总」结尾仍要能命中（原有行为不能坏）
{
  const t = { id: 'a3', title: '[研究刷新 总] 427 条陈旧研究', workspace: '', status: 'pending', kind: 'queue' }
  const c = classifyAiTodo(t, rules, 4)
  ok('③ 「总」结尾按「研究刷新」授权仍能命中', c.bucket === 'whitelist', JSON.stringify(c))
}

// ④ 没授权的类型不许命中（不能放宽过头）
{
  const t = { id: 'a4', title: '[晨报 2026-11-25] 5 条待挂链候选', workspace: '', status: 'pending', kind: 'queue' }
  const c = classifyAiTodo(t, [{ id: 'w9', todoType: '研究刷新', workspace: '', action: 'create_deliverable', enabled: true }], 4)
  ok('④ 只授权「研究刷新」时，晨报**不许**命中', c.bucket !== 'whitelist', JSON.stringify(c))
}

// ⑤ 禁区仍然优先（日期归一化不能把禁区放过）
{
  const t = { id: 'a5', title: '[11-04] 新旧数据库切换·阶段2：彻底删除封存件', workspace: '管理', status: 'pending', kind: 'queue' }
  const c = classifyAiTodo(t, rules, 4)
  ok('⑤ 禁区（删除）仍判 important，不因归一化放过', c.bucket === 'important', JSON.stringify(c))
}

// ⑥ 拍板类仍然不自动执行
{
  const t = { id: 'a6', title: '[待拍板] 166 份老链文档删还是留', workspace: '', status: 'pending', kind: 'decide' }
  const c = classifyAiTodo(t, rules, 4)
  ok('⑥ 拍板类仍判 important', c.bucket === 'important', JSON.stringify(c))
}

console.log('\n通过 ' + pass + ' 条，失败 ' + fail + ' 条')
process.exit(fail ? 1 : 0)
