// -*- coding: utf-8 -*-
/**
 * 哨兵「任务自设主模型优先」自测（2026-11-11）
 *
 * 不复制逻辑、不重写判据：**从生产 plugin/index.js 里把函数源码原样捞出来跑**，
 * 只把配置目录指到临时目录。⇒ 改了生产代码，这份自测跟着变；生产代码没变，自测一定过。
 *
 * 抽取方式：定位函数声明行 → 逐行累积，跳过整行注释/字符串，遇到第一个「裸 { 」
 * 开始做大括号配对（跳过字符串/行注释/块注释里的括号）。
 * 不用正则启发式（正则字面量里的 / 会把配对带偏）。
 */
const fs = require('fs')
const os = require('os')
const path = require('path')

const SRC = path.join(__dirname, '..', 'plugin', 'index.js')
const T = fs.readFileSync(SRC, 'utf8')
const LINES = T.split('\n')

/** 从函数声明行开始，做大括号配对，返回该函数源码原文。 */
function extractFn(name) {
  const startLine = LINES.findIndex(l => l.startsWith('  function ' + name + '('))
  if (startLine < 0) throw new Error('找不到函数：' + name)

  let depth = 0
  let started = false
  let out = ''
  for (let li = startLine; li < LINES.length; li++) {
    const line = LINES[li]
    out += line + '\n'
    if (!started) {
      // 找本行第一个不在字符串/注释里的 {
      if (line.indexOf('{') < 0) continue
      started = true
      depth = countBraces(line)
      if (depth === 0) {
        // 函数体在本行闭合（单行函数），直接返回
        return out
      }
      continue
    }
    depth += countBraces(line)
    if (depth <= 0) return out
  }
  throw new Error('函数体没闭合：' + name)
}

/** 统计一行里不在字符串/注释里的 { } 净增（正数=多 {，负数=多 }）。 */
function countBraces(line) {
  let d = 0
  let i = 0
  const n = line.length
  let inS = false, inD = false, inLine = false, inBlock = false
  while (i < n) {
    const c = line[i], d2 = line[i + 1]
    if (inLine) break
    if (inBlock) { if (c === '*' && d2 === '/') inBlock = false; i++; continue }
    if (inS) { if (c === '\\') { i += 2; continue } if (c === "'") inS = false; i++; continue }
    if (inD) { if (c === '\\') { i += 2; continue } if (c === '"') inD = false; i++; continue }
    if (c === '/' && d2 === '/') break
    if (c === '/' && d2 === '*') { inBlock = true; i += 2; continue }
    if (c === "'") { inS = true; i++; continue }
    if (c === '"') { inD = true; i++; continue }
    if (c === '{') d++
    else if (c === '}') d--
    i++
  }
  return d
}

// ── 临时目录（全局配置 + 任务配置各一份）────────────────────────────────
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sentinel-chain-'))
function writeGlobal(obj) {
  fs.writeFileSync(path.join(TMP, '全局配置.json'), JSON.stringify(obj), 'utf8')
}
function writeTask(name, obj) {
  const d = path.join(TMP, '任务配置')
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true })
  fs.writeFileSync(path.join(d, name + '.json'), JSON.stringify(obj), 'utf8')
}

// ── 把捞出的函数装进沙箱 ────────────────────────────────────────────────
const FUNCS = ['normalizeModelRef', 'readJson', 'globalConfigFile', 'readGlobalConfig',
  'taskConfigDir', 'taskConfigPath', 'readTaskConfig', 'globalFallbacks',
  'globalPrimaryModel', 'defaultAgentOptions', 'fallbackChainOnly', 'taskModelChain']
const FN_TEXT = FUNCS.map(extractFn).join('\n')

// 校验抽出来的函数不串（每个函数体应只含自己的代码）
for (const n of FUNCS) {
  const ex = extractFn(n)
  if (ex.includes('SESS_CACHE_DIR')) throw new Error('抽串了：' + n)
}

function makeChain(defaultModel) {
  const src = FN_TEXT + '\n' +
    'const ctx = defaultModel ? { agentDefaultModel: { currentSelection: () => defaultModel } } : {};\n' +
    'const dir = __TMP__;\n' +
    'const join = require("path").join;\n' +
    'const readFileSync = require("fs").readFileSync;\n' +
    'module.exports = { taskModelChain, taskConfigDir, taskConfigPath, globalConfigFile, readGlobalConfig, readTaskConfig, globalFallbacks, globalPrimaryModel };'
  const mod = { exports: {} }
  const fn = new Function('__TMP__', 'defaultModel', 'module', 'exports', 'require', src)
  fn(TMP, defaultModel, mod, mod.exports, require)
  return mod.exports
}

// ── 断言 ────────────────────────────────────────────────────────────────
let pass = 0, fail = 0
function eq(label, got, want) {
  const g = JSON.stringify(got), w = JSON.stringify(want)
  if (g === w) { pass++; console.log('  ✅ ' + label) }
  else { fail++; console.log('  ❌ ' + label + '\n      实际: ' + g + '\n      期望: ' + w) }
}

const GP = { id: 'gp::nemotron', provider: 'gp', providerName: 'Our Free Model',
  model: 'nemotron', name: 'Kilo Nemotron', label: 'Our Free Model / Kilo Nemotron' }
const FBS = [
  { id: 'fb::sensenova', provider: 'fb', model: 'sensenova', label: 'Raccoon / SenseNova' },
  { id: 'fb::qfmodel', provider: 'fb', model: 'qfmodel', label: 'Qoder / Qwen3.8-Flash' },
]
const OWN = { model: { id: 'minimax::MiniMax-M3.1-Flash', provider: 'minimax',
  providerName: 'MiniMax Code', model: 'MiniMax-M3.1-Flash', name: 'M3.1-Flash',
  label: 'MiniMax Code / M3.1-Flash' } }

console.log('=== ① 设了任务自设 + 全局主模型 → 任务自设在链头 ===')
writeGlobal({ primary: GP, fallbacks: FBS })
writeTask('晨报', OWN)
let m = makeChain(null)
eq('链头是 MiniMax（任务自设）', m.taskModelChain({ id: '晨报' }).map(x => x.id),
  ['minimax::MiniMax-M3.1-Flash', 'gp::nemotron', 'fb::sensenova', 'fb::qfmodel'])
eq('链头不是全局主模型', m.taskModelChain({ id: '晨报' })[0].id, 'minimax::MiniMax-M3.1-Flash')

console.log('=== ② 只设全局主模型、任务没自设 → 全局主模型在链头（老任务不变）===')
writeGlobal({ primary: GP, fallbacks: FBS })
writeTask('K线日更', { model: '' })
m = makeChain(null)
eq('链头是全局主模型', m.taskModelChain({ id: 'K线日更' })[0].id, 'gp::nemotron')
eq('顺序：全局主 → 备用1 → 备用2', m.taskModelChain({ id: 'K线日更' }).map(x => x.id),
  ['gp::nemotron', 'fb::sensenova', 'fb::qfmodel'])

console.log('=== ③ 全局主模型也没设 → 退回 DSH 默认模型，任务自设仍优先 ===')
writeGlobal({ fallbacks: FBS })
writeTask('晨报', OWN)
m = makeChain({ provider: 'dsh', model: 'dsh-default' })
eq('设了任务自设：链头 MiniMax', m.taskModelChain({ id: '晨报' })[0].id, 'minimax::MiniMax-M3.1-Flash')
writeTask('K线日更', { model: '' })
eq('任务没自设 + 全局没设：链头是 DSH 默认', m.taskModelChain({ id: 'K线日更' })[0].model, 'dsh-default')

console.log('=== ④ 变异验证（把顺序倒回去，自测必须红）===')
{
  // 变异方式：把 taskModelChain 里的「任务自设」和「全局主模型」两步**交换**，
  // 模拟「任务自设不再优先」的 bug。按行精确匹配，不依赖注释。
  const chainText = extractFn('taskModelChain')
  const lines = chainText.split('\n')
  let ownIdx = -1, gpIdx = -1
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes('if (c && c.model) add(normalizeModelRef(c.model))')) ownIdx = i
    if (lines[i].trim() === 'add(gp)') gpIdx = i
  }
  if (ownIdx < 0 || gpIdx < 0) {
    fail++; console.log('  ❌ 变异锚点没找到（生产代码变了，自测失效）')
  } else if (ownIdx > gpIdx) {
    fail++; console.log('  ❌ 生产代码顺序已经不对（任务自设不在全局主模型前面）')
  } else {
    // 交换两行：把 add(gp) 提到前面，任务自设放到后面
    const ownLine = lines[ownIdx], gpLine = lines[gpIdx]
    lines[ownIdx] = gpLine
    lines[gpIdx] = ownLine
    const mutatedChain = lines.join('\n')
    // 用变异后的 taskModelChain 重跑链：全局主 + 任务自设都设了，链头应变成全局主
    writeGlobal({ primary: GP, fallbacks: FBS })
    writeTask('晨报', OWN)
    const mod2 = { exports: {} }
    const src2 = FN_TEXT.replace(extractFn('taskModelChain'), mutatedChain) + '\n' +
      'const ctx={}; const dir=__TMP__; const join=require("path").join;' +
      'const readFileSync=require("fs").readFileSync;' +
      'module.exports={taskModelChain};'
    new Function('__TMP__', 'module', 'exports', 'require', src2)(TMP, mod2, mod2.exports, require)
    const got = mod2.exports.taskModelChain({ id: '晨报' })[0].id
    if (got === 'gp::nemotron') {
      pass++; console.log('  ✅ 变异（顺序倒回）被抓到，链头变成全局主模型')
    } else {
      fail++; console.log('  ❌ 变异没被抓到，链头还是 ' + got + '（自测失效）')
    }
  }
}

try { fs.rmSync(TMP, { recursive: true, force: true }) } catch {}

console.log('\n[汇总] 通过 ' + pass + ' 条 ｜ 失败 ' + fail + ' 条')
process.exit(fail === 0 ? 0 : 1)
