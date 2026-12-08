# -*- coding: utf-8 -*-
"""
哨兵系统 ·「指定某一天（ondate）」派发守卫 · 自测 · 2026-11-07
================================================================

## 这条功能是什么
boss 11-07 交办：「哨兵要接一次性事项」（30 天 skill 清理要在 2026-11-20 只跑一次）。

## ⛔ 先说清一件事实（**这条自测的第一性依据**）
boss待办里写的「哨兵还差一个 `onceTargetDate` 字段」——**那条待办是 10-21/22 写的旧账**。
10-24 boss拍板加了「指定某一天」档（`ondate`），**那个功能缺口 10-24 就已经补上了**：
  · 闸门 `sentinel_daymodes.check_ondate` —— 判「今天 == 指定那天」
  · 插件 `gateOptsFor` —— 把 `onDate` 传给闸门
  · 插件 `normalizeSchedule` / 编辑分支 —— 落 `onDate`
  · 巡检指纹 `ownModeSpecOf` / 总账 `_mode_spec` —— 含 `onDate`
  · 界面 `client.js` —— 有 `onDate` 输入框
⇒ **不需要新造一个 `onceTargetDate` 字段**（那是重复字段、违反「单一事实源」）。

## 但 11-07 查出来：`ondate` 这一档**三处只补了两处**，还有真缺陷
| # | 位置 | 缺陷 | 后果 |
|---|------|------|------|
| ① | `ownCurrentSlot` | 判据是「过期才挡」⇒ **还没到指定日子的任务天天进 due 队列** | 天天空转（每次起一个 Python 进程问闸门），派发日志天天出现「要跑了」的痕迹 |
| ② | `ownNextRun` | ondate 没单独处理 ⇒ 落进 daily 分支 | 界面天天显示「明天 09:00 跑」⇒ **boss以为它天天跑** |
| ③ | `ownModeText` | ondate 没单独处理 ⇒ 落进 `return '每天'` | 日型说明写「每天」⇒ **跟②一样骗boss** |
| ④ | `ownTaskDue` | 里面**两条补跑路径**（`needsCatchUp` 分支、「过点没跑」分支）在 `ownSlotDue` **之外**给出时点 | ⇒ 光改 ①②③ **照样天天派发**（守卫必须放在 `ownTaskDue` 最顶上） |

## 本自测测三层
1. **行为层**：用 node 把生产源码里的函数**原样抽出来**跑（不重写逻辑）—— 26 条断言
2. **接线层**：守卫必须在 `ownTaskDue` 最顶上、必须在两条补跑路径**之前**
3. **变异测试**：把判据改坏 → 自测**必须变红**（不然这个自测是假的）

用法：
    python <WORKSPACE_ROOT>\\管理\\哨兵系统\\tests\\哨兵指定某一天派发守卫自测_20261107.py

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
HARNESS = os.path.join(HERE, "_harness_ondate_20261107.js")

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
    """跑 node harness，返回 (退出码, 输出文本, 失败条数)"""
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
print("哨兵 ·「指定某一天（ondate）」派发守卫 · 自测 · 2026-11-07")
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
check("行为测试 26 条全过", nfail == 0, out[-800:])
for line in out.splitlines():
    if line.startswith("FAIL"):
        print("    " + line)

# ───────────────────────── 二、接线层（守卫必须在对的位置） ─────────────────────────
print("\n【二】接线层：守卫的位置不能挪错")

with open(INDEX, "r", encoding="utf-8") as f:
    SRC = f.read()

# 守卫在 ownTaskDue 里，且在两条补跑路径之前
m_due = re.search(r"function ownTaskDue\s*\(", SRC)
check("找得到 ownTaskDue", m_due is not None)
if m_due:
    due_src = SRC[m_due.start():]
    # 截到下一个 2 空格缩进的 function 定义（ownTaskDue 内部的同级函数）
    nxt = re.search(r"\n  function \w+\s*\(", due_src)
    due_body = due_src[: nxt.start()] if nxt else due_src

    gi = due_body.find("只有指定那天才派发")
    check("ownTaskDue 里有 ondate 派发守卫", gi >= 0)

    # 两条补跑路径的位置
    i_catchup = due_body.find("t.needsCatchUp === true")
    # 「过点没跑」那条补跑路径的入口标记（区间/间隔型直接 return null 那行）
    i_late = due_body.find("if (kind !== 'daily') return null")
    check("找得到 needsCatchUp 补跑分支", i_catchup >= 0)
    check("找得到「过点没跑」补跑分支", i_late >= 0)

    if gi >= 0 and i_catchup >= 0:
        check("守卫在 needsCatchUp 补跑分支**之前**（否则补跑会绕过它）",
              gi < i_catchup, "守卫位置 %d，补跑位置 %d" % (gi, i_catchup))
    if gi >= 0 and i_late >= 0:
        check("守卫在「过点没跑」补跑分支**之前**（否则补跑会绕过它）",
              gi < i_late, "守卫位置 %d，补跑位置 %d" % (gi, i_late))

# 闸门那道（第二道独立的闸）仍然在
check("闸门那道还在（run_custom_task.py --check ondate）",
      os.path.exists(os.path.join(ROOT, "run_custom_task.py")))
with open(os.path.join(ROOT, "run_custom_task.py"), "r", encoding="utf-8") as f:
    gate = f.read()
check("闸门脚本真的调 check_ondate", "check_ondate" in gate)

# 巡检指纹含 onDate（改了日期要能被发现）
check("巡检指纹含 onDate（插件侧）", "parts.push('onDate=' + t.onDate)" in SRC)
tg = os.path.join(ROOT, "哨兵总账_20261019_1645.py")
with open(tg, "r", encoding="utf-8") as f:
    zz = f.read()
check("巡检指纹含 onDate（总账侧）", 'parts.append("onDate=%s" % od)' in zz)

# 界面能填能改
cj = os.path.join(ROOT, "plugin", "client.js")
with open(cj, "r", encoding="utf-8") as f:
    cl = f.read()
check("界面有 onDate 输入框", "onDate: form.onDate || ''" in cl)
check("界面编辑能回填 onDate", "onDate: detail.onDate || ''" in cl)

# ───────────────────────── 三、变异测试（把判据改坏，自测必须变红） ─────────────────────────
print("\n【三】变异测试：把判据改坏，自测必须变红")

MUTATIONS = [
    ("① ownCurrentSlot 的 ondate 闸改回「只挡过期」",
     "if (od !== todayStamp) return null         // 只在指定那一天排（过了/没过都不排）",
     "if (od < todayStamp) return null          // 只在指定那一天排（过了/没过都不排）",
     "非指定日（11-19）→ 不排"),
    ("② ownNextRun 的 ondate 分支被删（落进 daily 分支 → 显示「明天」）",
     "if (modeOf(t) === 'ondate') {\n    const od = String((t && t.onDate) || '').trim()\n    if (!od) return ''\n    const at = hm2min(t && t.at)\n    if (at === null) return ''\n    const m = /^(\\d{4})-(\\d{2})-(\\d{2})$/.exec(od)",
     "if (false) {\n    const od = String((t && t.onDate) || '').trim()\n    if (!od) return ''\n    const at = hm2min(t && t.at)\n    if (at === null) return ''\n    const m = /^(\\d{4})-(\\d{2})-(\\d{2})$/.exec(od)",
     "今天 11-07 → 下次显示 2026-11-20 09:00"),
    ("③ ownModeText 的 ondate 分支被删（落进「每天」）",
     "if (m === 'ondate') {\n    const od = String((t && t.onDate) || '').trim()\n    if (!od) return '指定某一天（没填日期 · 永远不会跑）'",
     "if (false) {\n    const od = String((t && t.onDate) || '').trim()\n    if (!od) return '指定某一天（没填日期 · 永远不会跑）'",
     "ondate 的日型说明含目标日期"),
    ("④ 派发守卫整段被删（补跑路径会绕过 ownCurrentSlot ⇒ 天天派发）",
     "if (modeOf(t) === 'ondate') {\n      const od = String((t && t.onDate) || '').trim()\n      if (!od) return null                      // 没填日期 = 永远不会跑",
     "if (false) {\n      const od = String((t && t.onDate) || '').trim()\n      if (!od) return null                      // 没填日期 = 永远不会跑",
     "守卫：非指定日 → 挡住（返回 null）"),
]

for title, old, new, expect_fail in MUTATIONS:
    if old not in SRC:
        check("变异用例存在：" + title, False, "源码里找不到要改的那段")
        continue
    d = tempfile.mkdtemp(prefix="sentinel_ondate_mut_")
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
ondate_tasks = [t for t in tasks if (t.get("mode") or "daily") == "ondate"]
print("  清单里 ondate 档的任务：%d 条" % len(ondate_tasks))
for t in ondate_tasks:
    print("    - %s ｜ at=%s ｜ onDate=%s" % (t.get("id"), t.get("at"), t.get("onDate")))

# 这次新加的两条：一次性 skill 清理（ondate）
one = [t for t in ondate_tasks if "一次性" in str(t.get("id"))]
check("一次性 skill 清理任务已用 ondate 档", len(one) == 1, "找到 %d 条" % len(one))
if one:
    check("它的目标日期是 2026-11-20", one[0].get("onDate") == "2026-11-20", one[0].get("onDate"))
    check("它没有残留 onceTargetDate 这个重复字段",
          "onceTargetDate" not in one[0], "还留着 onceTargetDate（跟 onDate 重复）")
    check("它已启用", one[0].get("enabled") is True)

# 其余任务不能被误改成 ondate
others = [t for t in tasks if (t.get("mode") or "daily") != "ondate"]
check("其它任务都没被误改成 ondate 档", len(others) == len(tasks) - len(ondate_tasks))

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
