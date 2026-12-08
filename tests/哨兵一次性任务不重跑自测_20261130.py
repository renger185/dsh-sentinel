# -*- coding: utf-8 -*-
"""
哨兵系统 ·「一次性任务不再天天跑 + 建任务必须说频次」自测 · 2026-11-30
=====================================================================

## 这条自测在测什么

boss 2026-11-30 提了两个问题，拍板方案 A：

**问题一：哨兵系统里很多新建任务是重复的，尤其最近一两周。**
**问题二：测试任务建的是一次性（once），为什么天天都在跑？**

**根因（查出来的）：**
- `onceAlreadyRan()` 修前判据是 `d === today`（「**今天**跑过就停」）。
  ⇒ 昨天跑过的任务（onceDate = 昨天 ≠ 今天）每天到点都重新派发
  ⇒ **一次性任务天天跑**（这就是测试任务天天跑的原因）。
- `modeOf()` 修前缺失/不认识的 mode 兜底成 `'daily'`
  ⇒ 没选频次的任务被默认成每天跑（重复建设、任务越建越多）。

**修法（方案 A，三处）：**
1. `onceAlreadyRan` 判据改成 `d !== ''`——**只要跑过一天，就永不重跑**。
2. `modeOf` 缺失/不认识的 mode 兜底 `'once'`（没说清楚频次 = 一次性）。
3. `normalizeSchedule`（建任务入口）**强制显式选 mode**，没选直接拒收。
   前端表单同步：去掉 mode 默认值 + 提交校验。

## 本自测测三层
1. **行为层**：用 node 把生产源码里的函数**原样抽出来**跑（不重写逻辑）
2. **接线层**：守卫必须在 ownTaskDue 最顶上、必须在两条补跑路径之前
3. **变异测试**：把判据改坏 → 自测**必须变红**（不然这个自测是假的）

用法：
    python <WORKSPACE_ROOT>\\管理\\哨兵系统\\tests\\哨兵一次性任务不重跑自测_20261130.py

退出码：0 = 全过；1 = 有没过
"""
import os
import re
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
INDEX = os.path.join(ROOT, "plugin", "index.js")
HARNESS = os.path.join(HERE, "_harness_once_20261130.js")

for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        try:
            _s.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

PASS, FAIL = [], []


def check(name, cond, detail=""):
    if cond:
        PASS.append(name)
        print("  PASS  " + name)
    else:
        FAIL.append(name + ("｜" + str(detail) if detail else ""))
        print("  FAIL  " + name + ("｜" + str(detail) if detail else ""))


def run_harness(index_path):
    try:
        p = subprocess.run(["node", HARNESS, index_path],
                           capture_output=True, timeout=120)
    except Exception as e:
        return -1, "harness 跑不起来：%s" % e, -1
    out = ((p.stdout or b"").decode("utf-8", errors="replace")
           + (p.stderr or b"").decode("utf-8", errors="replace"))
    nfail = -1
    for line in out.splitlines():
        if line.startswith("TOTAL"):
            parts = line.split("\t")
            try:
                nfail = int(parts[parts.index("FAIL") + 1])
            except Exception:
                nfail = -1
    return p.returncode, out, nfail


print("=" * 72)
print("哨兵 ·「一次性任务不重跑 + 建任务必须说频次」自测 · 2026-11-30")
print("=" * 72)

# ───────────────────────── 一、行为层（node 跑生产源码） ─────────────────────────
print("\n【一】行为层：把生产源码里的函数原样抽出来跑")

if not os.path.exists(INDEX):
    print("找不到 index.js：%s" % INDEX)
    raise SystemExit(2)
if not os.path.exists(HARNESS):
    print("找不到 harness：%s" % HARNESS)
    raise SystemExit(2)

rc, out, nfail = run_harness(INDEX)
check("node 行为测试跑通（退出码 0）", rc == 0, out[-1500:])
check("行为测试 27 条全过", nfail == 0, out[-800:])
for line in out.splitlines():
    if line.startswith("FAIL"):
        print("    " + line)

# ───────────────────────── 二、接线层（守卫必须在对的位置） ─────────────────────────
print("\n【二】接线层：once 派发守卫的位置不能挪错")

with open(INDEX, "r", encoding="utf-8") as f:
    SRC = f.read()

m_due = re.search(r"function ownTaskDue\s*\(", SRC)
check("找得到 ownTaskDue", m_due is not None)
if m_due:
    due_src = SRC[m_due.start():]
    nxt = re.search(r"\n  function \w+\s*\(", due_src)
    due_body = due_src[: nxt.start()] if nxt else due_src

    gi = due_body.find("if (modeOf(t) === 'once' && onceAlreadyRan(t, now)) return null")
    check("ownTaskDue 里有 once 派发守卫", gi >= 0)

    i_catchup = due_body.find("t.needsCatchUp === true")
    i_late = due_body.find("if (kind !== 'daily') return null")
    check("找得到 needsCatchUp 补跑分支", i_catchup >= 0)
    check("找得到「过点没跑」补跑分支", i_late >= 0)

    if gi >= 0 and i_catchup >= 0:
        check("once 守卫在 needsCatchUp 补跑分支**之前**（否则补跑会绕过它）",
              gi < i_catchup, "守卫位置 %d，补跑位置 %d" % (gi, i_catchup))
    if gi >= 0 and i_late >= 0:
        check("once 守卫在「过点没跑」补跑分支**之前**（否则补跑会绕过它）",
              gi < i_late, "守卫位置 %d，补跑位置 %d" % (gi, i_late))

# once 派发守卫要在 ondate 守卫之后（ondate 守在前，once 守在后，两条都保留）
ondate_guard = due_body.find("if (modeOf(t) === 'ondate')")
once_guard = due_body.find("if (modeOf(t) === 'once' && onceAlreadyRan")
if ondate_guard >= 0 and once_guard >= 0:
    check("ondate 守卫在 once 守卫之前（两条都保留）", ondate_guard < once_guard)

# 建任务强制选频次：normalizeSchedule 必须拒收缺失 mode
check("normalizeSchedule 有拒收缺失 mode 的闸门",
      "必须选清楚频次" in SRC or "必须选" in SRC)
check("前端表单去掉了 mode 默认值",
      "mode: ''" in open(os.path.join(ROOT, "plugin", "client.js"), "r", encoding="utf-8").read())
check("前端提交校验了 mode 缺失",
      "必须选清楚频次" in open(os.path.join(ROOT, "plugin", "client.js"), "r", encoding="utf-8").read())

# 巡检总账与插件同口径
with open(os.path.join(ROOT, "哨兵总账_20261019_1645.py"), "r", encoding="utf-8") as f:
    zz = f.read()
check("巡检总账 mode 兜底是 once（与插件同口径）",
      zz.count('or "once"') >= 4, "找到 %d 处" % zz.count('or "once"'))

# ───────────────────────── 三、变异测试（把判据改坏，自测必须变红） ─────────────────────────
print("\n【三】变异测试：把判据改坏，自测必须变红")

MUTATIONS = [
    ("① onceAlreadyRan 判据改回「只有今天跑过才算」",
     "return d !== ''   // 只要跑过一天，就永不重跑",
     "return d === '2026-11-30'  // 变异：只认今天",
     "昨天跑过"),
    ("② modeOf 兜底改回 daily（没说清楚 = 每天）",
     "if (!raw) return 'once'",
     "if (!raw) return 'daily'",
     "mode 缺失 → 兜底 once"),
    ("③ once 派发守卫被删（补跑路径会绕过 ownCurrentSlot ⇒ 天天派发）",
     "if (modeOf(t) === 'once' && onceAlreadyRan(t, now)) return null",
     "if (false) return null",
     "守卫：once 已跑过 → 挡住"),
    ("④ normalizeSchedule 不再拒收缺失 mode（恢复默认 daily）",
     "    const modeRaw = String(payload.mode === undefined || payload.mode === null ? '' : payload.mode).trim()\n    if (!modeRaw) return { error: '必须选清楚频次（哪些日子跑：每天/仅交易日/只做1次/指定某一天/自定义星期/按月选日/农历/法定工作日），不选不让建' }\n    const mode = modeRaw",
     "    const mode = String(payload.mode || 'daily')",
     "mode 缺失 → 拒收"),
]

for title, old, new, expect_fail in MUTATIONS:
    if old not in SRC:
        check("变异用例存在：" + title, False, "源码里找不到要改的那段")
        continue
    d = tempfile.mkdtemp(prefix="sentinel_once_mut_")
    try:
        mut_path = os.path.join(d, "index.js")
        with open(mut_path, "w", encoding="utf-8") as f:
            f.write(SRC.replace(old, new, 1))
        mrc, mout, mnf = run_harness(mut_path)
        check("变异后自测变红：" + title, mrc != 0,
              "变异后退出码还是 0 ⇒ 这条断言抓不到退化（尺子没牙齿）")
        check("  变红的是预期那条：" + title,
              expect_fail in mout, "输出里没看到「%s」" % expect_fail)
    finally:
        shutil.rmtree(d, ignore_errors=True)

# ───────────────────────── 四、边界：老任务零影响 ─────────────────────────
print("\n【四】边界：现有任务清单零影响")

import json
tj = os.path.join(ROOT, "哨兵任务.json")
with open(tj, "r", encoding="utf-8") as f:
    tasks = json.load(f).get("items", [])

once_tasks = [t for t in tasks if (t.get("mode") or "once") == "once"]
print("  清单里 once 档的任务：%d 条" % len(once_tasks))
for t in once_tasks:
    print("    - %s ｜ at=%s ｜ onceDate=%s" % (t.get("id"), t.get("at"), t.get("onceDate")))

# once 任务必须有 onceDate 字段（跑过的）或没有（没跑的），都不能缺 mode
check("所有 once 档任务都有 mode 字段（建任务时强制）",
      all(t.get("mode") == "once" for t in once_tasks))
# 没有任务被误改成 mode 缺失
check("清单里没有 mode 缺失的任务",
      all(t.get("mode") for t in tasks), "有任务没存 mode 字段")

# ondate 任务不受本次改动影响
ondate_tasks = [t for t in tasks if (t.get("mode") or "once") == "ondate"]
check("ondate 档任务不受影响", len(ondate_tasks) >= 1, "找到 %d 条" % len(ondate_tasks))

# ───────────────────────── 结果 ─────────────────────────
print("\n" + "=" * 72)
print("通过 %d 条，未过 %d 条" % (len(PASS), len(FAIL)))
if FAIL:
    print("\n未过的：")
    for f in FAIL:
        print("  FAIL  " + f)
    print("=" * 72)
    raise SystemExit(1)
print("全部通过 ✅")
print("=" * 72)
raise SystemExit(0)
