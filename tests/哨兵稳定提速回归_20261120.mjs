import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const src = readFileSync('<WORKSPACE_ROOT>/管理/哨兵系统/plugin/index.js', 'utf8')
const begin = src.indexOf('// ===== SENTINEL-SCHEDULE-BEGIN =====')
const end = src.indexOf('// ===== SENTINEL-SCHEDULE-END =====')
const code = src.slice(begin, end)
const sliceBetween = (startMark, endMark) => {
  const start = src.indexOf(startMark)
  const stop = src.indexOf(endMark, start)
  if (start < 0 || stop < 0) throw new Error('无法提取隔离函数：' + startMark)
  return src.slice(start, stop)
}
const api = new Function(code
  + '\n' + sliceBetween('  function ownTaskDue(', '\n  // 闸门判定的缓存')
  + '\n' + sliceBetween('  function normalizeSchedule(', '\n  function ownTaskGuardrails(')
  + '\nconst todayStr = () => \'2026-11-20\''
  + '\nconst reconcileDispatchedRun = () => null'
  + '\nconst writeOwnTasks = () => {}'
  + '\nconst fmtLocal = () => \'2026-11-20 10:00:00\''
  + '\nreturn { ownTaskDue, decideDispatchReconcile, normalizeSchedule }')()
const now = new Date('2026-11-20T10:00:00+08:00')
let pass = 0
const results = []
function check(name, condition) {
  results.push({ name, ok: !!condition })
  if (condition) pass++
}
const running = { id: '隔离任务', title: '隔离任务', prompt: '测试', at: '09:00', runKind: 'daily', mode: 'daily', enabled: true, running: true }
check('运行中的任务不会按时刻重复派发', api.ownTaskDue(running, now) === null)
check('运行中的任务不会走补跑', api.ownTaskDue({ ...running, needsCatchUp: true }, now) === null)
check('未运行的同一任务保留正常调度', api.ownTaskDue({ ...running, running: false }, now) !== null)
const planned = api.normalizeSchedule({ runKind: 'times', times: ['10:00', '11:00', '13:30'], at: '10:00', mode: 'daily' })
check('自定义多时点字段可规范化', !planned.error && planned.times.length === 3)
check('多时点基准时刻保持 HH:mm 字符串', planned.at === '10:00')
check('改名保存时多时点继续送入规范化', /merged = normalizeSchedule\(\{[\s\S]*?times: payload\.times !== undefined \? payload\.times : t\.times/.test(src))
check('创建接口把多时点交给创建函数', /const t = await createOwnSentinelTask\(\{[\s\S]*?times: payload\.times/.test(src))
check('多时点没选时间会被拦截', !!api.normalizeSchedule({ runKind: 'times', times: [], mode: 'daily' }).error)
check('指定日期缺失会被拦截', !!api.normalizeSchedule({ runKind: 'daily', mode: 'ondate', onDate: '' }).error)
check('自定义星期没选会被拦截', !!api.normalizeSchedule({ runKind: 'daily', mode: 'weekly', weekdays: [] }).error)
const tmp = src.match(/const tmp = ownTasksFile \+ '[^']+' \+ process\.pid[^\n]*/)?.[0]
check('任务临时文件名带随机后缀避免同进程冲突', tmp && tmp.includes('Math.random'))
check('派发前写记录失败会中止执行', src.includes("t.lastError = '派发记录没有保存成功，本次没有启动；请检查任务清单是否可写。'"))
check('停用时会停止旧接力巡检', src.includes('disposers.push(() => limitRescue.stopWatch())'))
check('历史查询按队列串行', src.includes('historyService.queue.then('))
check('状态缓存采用共享在途请求', src.includes('const statusCache = { snapshot: null, at: 0, pending: null }'))
check('未读只取今天的会话', src.includes("String(r?.at || '').slice(0, 10) === today"))
console.log(JSON.stringify({ pass, failed: results.filter(x => !x.ok), total: results.length, results }, null, 2))
if (results.some(x => !x.ok)) process.exit(1)
