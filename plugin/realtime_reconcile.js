/**
 * 实时对账（A 方案，2026-11-29 23:0x boss拍板）
 *
 * 【为什么要这个文件】
 * boss问：「哨兵任务不是常驻、都是正常运行的，为什么还会有过期这种事情？」
 * 查下来发现：插件**只做到半常驻** —— 灯的这几个判据不自己算，
 * 而是读「每天 23:20 才写一次」的巡检快照：
 *   · Windows 任务「未登记 / 被改 / 漏跑」
 *   · 任务总数 / 异常总数
 * 快照超过 24 小时 ⇒ 插件判 `unknown` ⇒ 灯灰。
 * 于是「某晚 23:20 进程不在」⇒「第二天灰一整天」。
 *
 * 【A 方案的思路】
 * 让插件**自己算**这几项，不再依赖那份快照。
 * 但 `diff_ledger()` 实测要 **18 秒**（`collect_win_tasks` 单步就 4 秒，
 * 要跑 PowerShell 枚举全部计划任务），**不能塞进 10 秒轮询里**。
 *
 * 【所以做法是「后台慢算 + 结果缓存」】
 *   · 独立子进程跑对账（不阻塞插件主线程、不阻塞面板）
 *   · 算完把结论落成 JSON
 *   · 面板读的是这份缓存的**结论**（瞬间返回）
 *   · 缓存有「软过期」：超过 40 分钟就标 `stale:true` 但仍**照用**（只是注明几点算的）
 *     —— 这是关键：**宁可给一个带时间戳的旧结论，也不要因为算不动就报灰**
 *
 * 【为什么用子进程而不是直接 import】
 *   · 对账脚本是 Python，插件是 Node
 *   · 放子进程里，它慢/挂都不影响插件
 *   · 同一时刻只允许一个在跑（防叠）
 *
 * 【安全】
 *   · 只读：不 refresh、不写总账、不改任何任务
 *   · 不推送：不碰企微
 *   · 有超时：超过 120 秒就杀掉，记一条错误，不无限挂
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync, renameSync } from 'node:fs'
import { join, dirname } from 'node:path'

/** 对账结论缓存多久算「软过期」（仍然可用，只是注明时间） */
const SOFT_STALE_MS = 40 * 60 * 1000
/** 对账结论超过这个时间就当「彻底不能用」 */
const HARD_STALE_MS = 24 * 60 * 60 * 1000
/** 单次对账最长允许多久（实测 18 秒，给足余量） */
const RUN_TIMEOUT_MS = 120 * 1000

/**
 * 建一个对账器。
 *
 * @param {object} o
 * @param {string} o.dir         数据目录（哨兵系统根）
 * @param {string} o.pythonPath  Python 解释器
 * @param {string} [o.ledgerTool] 对账脚本路径
 * @param {Function} [o.onLog]   日志回调
 */
export function createReconciler(o = {}) {
  const dir = String(o.dir || '').trim()
  const pythonPath = String(o.pythonPath || '').trim()
  const ledgerTool = String(o.ledgerTool || '').trim()
    || join(dir, '哨兵总账_20261019_1645.py')
  const cacheFile = join(dir, '实时对账结论.json')
  const onLog = typeof o.onLog === 'function' ? o.onLog : () => {}

  const state = {
    running: false,
    lastRunAt: 0,
    lastOkAt: 0,
    lastError: '',
    lastDurationMs: 0,
    /** 最近一次结论（内存里也留一份，读文件失败时兜底） */
    lastResult: null,
    timer: null,
  }

  /* ── 读缓存 ───────────────────────────────────────────── */

  function readCache() {
    try {
      if (!existsSync(cacheFile)) return null
      const raw = readFileSync(cacheFile, 'utf8')
      const d = JSON.parse(raw)
      if (!d || typeof d !== 'object') return null
      return d
    } catch {
      return null
    }
  }

  function writeCache(payload) {
    try {
      mkdirSync(dirname(cacheFile), { recursive: true })
      const tmp = cacheFile + '.tmp'
      writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8')
      renameSync(tmp, cacheFile)
      return true
    } catch (e) {
      state.lastError = '对账结论落盘失败：' + String(e && e.message || e)
      return false
    }
  }

  /* ── 跑一次对账（子进程） ───────────────────────────────── */

  /**
   * 起一个子进程跑对账。
   * 这样做的好处：18 秒的活不占插件主线程；挂死也只杀子进程。
   */
  function runOnce() {
    if (state.running) return { started: false, why: '上一轮还没跑完' }
    if (!pythonPath) return { started: false, why: '没配 Python 路径' }
    if (!existsSync(ledgerTool)) return { started: false, why: '对账脚本不存在：' + ledgerTool }

    state.running = true
    const t0 = Date.now()

    // 子进程只做一件事：import 对账脚本 → 调 diff_ledger() → 把四类差异打成 JSON
    const code = [
      '# -*- coding: utf-8 -*-',
      'import importlib.util, json, sys, io',
      "sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')",
      'sys.dont_write_bytecode = True',
      'P = ' + JSON.stringify(ledgerTool),
      "spec = importlib.util.spec_from_file_location('ledger_mod', P)",
      'm = importlib.util.module_from_spec(spec)',
      'spec.loader.exec_module(m)',
      'd = m.diff_ledger()',
      'if d is None:',
      "    print(json.dumps({'ok': False, 'error': '总账是空的或读不到'}, ensure_ascii=False))",
      '    sys.exit(3)',
      'KEYS = [',
      "    'missing', 'stopped', 'altered', 'unregistered',",
      "    'own_missing', 'own_altered', 'own_missed_today', 'own_dual_enabled',",
      ']',
      'out = {}',
      'for k in KEYS:',
      '    v = d.get(k) or []',
      '    out[k] = v if isinstance(v, list) else []',
      "out['ok'] = True",
      "out['regCount'] = len(d.get('regmap') or {})",
      "out['liveCount'] = len(d.get('live') or {})",
      'print(json.dumps(out, ensure_ascii=False))',
    ].join('\n')

    let child = null
    let killed = false
    try {
      child = spawn(pythonPath, ['-c', code], {
        cwd: dir,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (e) {
      state.running = false
      state.lastError = '起不了对账子进程：' + String(e && e.message || e)
      return { started: false, why: state.lastError }
    }

    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (b) => { stdout += String(b) })
    child.stderr.on('data', (b) => { stderr += String(b) })

    const killTimer = setTimeout(() => {
      killed = true
      try { child.kill() } catch { /* 忽略 */ }
    }, RUN_TIMEOUT_MS)
    if (killTimer && typeof killTimer.unref === 'function') killTimer.unref()

    child.on('error', (e) => {
      clearTimeout(killTimer)
      state.running = false
      state.lastError = '对账子进程出错：' + String(e && e.message || e)
      onLog('reconcile-error', state.lastError)
    })

    child.on('close', (code0) => {
      clearTimeout(killTimer)
      state.running = false
      state.lastRunAt = Date.now()
      state.lastDurationMs = Date.now() - t0

      if (killed) {
        state.lastError = '对账超时（>' + Math.round(RUN_TIMEOUT_MS / 1000) + ' 秒）已中止'
        onLog('reconcile-timeout', state.lastError)
        return
      }

      // 子进程可能顺带打日志，所以只认最后一行像 JSON 的
      const lines = stdout.split('\n').map((x) => x.trim()).filter(Boolean)
      let parsed = null
      for (let i = lines.length - 1; i >= 0; i--) {
        const ln = lines[i]
        if (ln[0] !== '{') continue
        try { parsed = JSON.parse(ln); break } catch { /* 试上一行 */ }
      }

      if (!parsed) {
        state.lastError = '对账没给出可用结论（退出码 ' + code0 + '）'
          + (stderr ? ('；' + stderr.slice(0, 200)) : '')
        onLog('reconcile-bad', state.lastError)
        return
      }
      if (parsed.ok === false) {
        state.lastError = String(parsed.error || '对账失败')
        onLog('reconcile-fail', state.lastError)
        return
      }

      const payload = {
        ...parsed,
        at: Date.now(),
        atText: new Date().toISOString(),
        durationMs: state.lastDurationMs,
      }
      state.lastOkAt = Date.now()
      state.lastError = ''
      state.lastResult = payload
      writeCache(payload)
      onLog('reconcile-ok', '对账完成，用时 ' + Math.round(state.lastDurationMs / 1000) + ' 秒')
    })

    return { started: true }
  }

  /* ── 给面板用的结论 ─────────────────────────────────────── */

  /**
   * 拿一份可用结论。
   *
   * ⚠️ 这是 A 方案的关键接口：**永远尽量给结论**。
   *   · 有缓存 ⇒ 给，并标 `stale`（软过期只标 stale，不判死）
   *   · 没缓存但内存有 ⇒ 给内存
   *   · 都没有 ⇒ 返回 `{ available: false }`（由调用方决定显示什么）
   *
   * 跟旧逻辑最大的区别：**不再因为"超过 24 小时"就把结论扔掉**。
   * 只要它是"算出来的真实结果"，就比"不知道"有用；只是要把时间标出来。
   */
  function getResult() {
    const now = Date.now()
    let d = readCache() || state.lastResult || null
    if (!d || !d.ok) {
      return { available: false, running: state.running, error: state.lastError }
    }
    const age = d.at ? (now - Number(d.at)) : Number.MAX_SAFE_INTEGER
    const tooOld = age > HARD_STALE_MS
    return {
      available: true,
      data: d,
      ageMs: age,
      ageMin: Math.round(age / 60000),
      /** 软过期：仍然可用，但调用方该注明"这是几点算的" */
      stale: age > SOFT_STALE_MS,
      /** 彻底过期：超过一天，调用方可以降级处理（但仍不判"不知道"） */
      veryStale: tooOld,
      running: state.running,
      atText: softTimeText(d.at),
      error: state.lastError,
    }
  }

  function softTimeText(ms) {
    try {
      const dt = new Date(Number(ms))
      const p = (n) => String(n).padStart(2, '0')
      return dt.getFullYear() + '-' + p(dt.getMonth() + 1) + '-' + p(dt.getDate())
        + ' ' + p(dt.getHours()) + ':' + p(dt.getMinutes())
    } catch { return '' }
  }

  /** 把结论折算成面板老接口要的那几个字段（bad / problems） */
  function summarize(res) {
    if (!res || !res.available) return null
    const d = res.data || {}
    const problems = []
    const push = (arr, kind) => {
      for (const it of (Array.isArray(arr) ? arr : [])) {
        const id = (it && typeof it === 'object') ? (it.id || it.own || '') : String(it)
        problems.push({ id: String(id), cn_name: String(id), kind, reason: kind, at: '' })
      }
    }
    push(d.missing, '任务没了')
    push(d.stopped, '任务被停')
    push(d.altered, '任务被改')
    // 「新增未登记」只提醒不告警（原脚本口径）
    const bad = problems.length
    return {
      bad,
      problems,
      unregistered: Array.isArray(d.unregistered) ? d.unregistered : [],
      missedToday: Array.isArray(d.own_missed_today) ? d.own_missed_today : [],
      dualEnabled: Array.isArray(d.own_dual_enabled) ? d.own_dual_enabled : [],
      regCount: Number(d.regCount) || 0,
      liveCount: Number(d.liveCount) || 0,
      atText: res.atText,
      ageMin: res.ageMin,
      stale: res.stale,
      veryStale: res.veryStale,
    }
  }

  /* ── 后台定时跑 ─────────────────────────────────────────── */

  /**
   * 起一个后台循环：启动后先跑一次，之后每小时跑一次。
   * 只在真插件里起（自测传 enabled:false）。
   */
  function start(intervalMs = 60 * 60 * 1000) {
    stop()
    // 启动后 20 秒跑第一轮：避开 DSH 刚起来最忙的窗口
    state.timer = setTimeout(() => {
      runOnce()
      state.timer = setInterval(() => runOnce(), intervalMs)
      if (state.timer && typeof state.timer.unref === 'function') state.timer.unref()
    }, 20000)
    if (state.timer && typeof state.timer.unref === 'function') state.timer.unref()
  }

  function stop() {
    if (state.timer) {
      clearTimeout(state.timer)
      clearInterval(state.timer)
      state.timer = null
    }
  }

  return { runOnce, getResult, summarize, start, stop, readCache, cacheFile, state }
}
