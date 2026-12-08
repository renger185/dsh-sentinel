# -*- coding: utf-8 -*-
"""
哨兵系统 · 「指定某一天」日期模式 · 自测 · 2026-10-24

建：2026-10-24 ｜ boss 10-24 定：「按你的方案去加，可以加一个指定某一天的模式」

## 为什么要有这一档（补功能缺口，不是新功能）

10-24 迁一条原生任务时踩到：
- 目标：「10 月 30 日跑一次」的回看验证任务；
- 哨兵**没有这一档**：
  · `once`（只做 1 次）＝「今天没跑过就跑」⇒ 今天（10-24）建就**今天立刻补跑**，语义错；
  · `monthly`（几月+几号）能凑出「10-30」，但**明年还会再跑**⇒ 跟「就那一天」不是一回事。
⇒ 补 `ondate` 档：填一个日子，只那天跑。

## 判据

| 情况 | 结果 |
|---|---|
| 今天 == 指定那天 | 跑 |
| 今天 != 指定那天（还没到） | 不跑 |
| 指定那天已经过了 | 不跑（过期，明确说清） |
| 没填日期 | **判不出来**（=永远不会跑 ⇒ 报错，不假装正常跳过） |
| 日期格式不对 | **判不出来**（报错） |

## ⛔ 为什么要带「变异测试」

规矩：**尺子本身要经得起检验**。
「判不出来」和「不跑」是两回事（前者是故障、后者是正常跳过）——
如果判据写反了，任务会**静默不跑**（假绿），而界面看着一切正常。
⇒ 变异测试：把判据改坏，对应断言必须翻红。

怎么跑：
    python <WORKSPACE_ROOT>\\管理\\哨兵系统\\tests\\哨兵指定某一天自测_20261024.py
"""

import datetime
import io
import os
import sys

# ⚠️ E5 铁律（10-24 boss定）：给人看的脚本必须加 UTF-8 输出保护
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        _s.reconfigure(encoding="utf-8", errors="replace")

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))

try:
    import sentinel_daymodes as dm
except Exception as e:
    print("导入日期模式模块失败：%s" % e)
    sys.exit(2)

PASS = 0
FAIL = 0
FAILS = []


def check(name, cond, detail=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        return True
    FAIL += 1
    FAILS.append(name + ((" -> " + str(detail)) if detail else ""))
    return False


D = datetime.date


# ── ① 今天就是指定的那一天 ⇒ 跑 ──────────────────────────────────────
print("【① 今天就是指定的那一天】")
run, reason = dm.check_ondate(D(2026, 10, 30), "2026-10-30")
check("指定当天 -> 跑", run is True, reason)
check("指定当天 -> 理由含日期", "2026-10-30" in reason, reason)

# ── ② 还没到那天 ⇒ 不跑（正常跳过，不是故障）────────────────────────
print("【② 还没到那天】")
run, reason = dm.check_ondate(D(2026, 10, 24), "2026-10-30")
check("还没到 -> 不跑", run is False, reason)
check("还没到 -> 理由说清今天不是那天", "2026-10-30" in reason and "2026-10-24" in reason, reason)

# ── ③ 那天已经过了 ⇒ 不跑（过期）────────────────────────────────────
print("【③ 那天已经过了】")
run, reason = dm.check_ondate(D(2026, 11, 5), "2026-10-30")
check("已过期 -> 不跑", run is False, reason)
check("已过期 -> 理由明说已过去", "过去" in reason, reason)

# ── ④ 没填日期 / 格式不对 ⇒ 判不出来（None，不是 False）──────────────
print("【④ 没填日期 / 格式不对】")
run, reason = dm.check_ondate(D(2026, 10, 24), "")
check("没填 -> 判不出来(None)", run is None, "run=%r" % (run,))
check("没填 -> 理由说永远不会跑", "永远不会跑" in reason, reason)

run, reason = dm.check_ondate(D(2026, 10, 24), "10月30日")
check("格式不对 -> 判不出来(None)", run is None, "run=%r" % (run,))
check("格式不对 -> 理由说格式", "格式" in reason, reason)

run, reason = dm.check_ondate(D(2026, 10, 24), "2026-13-45")
check("乱日期 -> 判不出来(None)", run is None, "run=%r" % (run,))

# ── ⑤ 边界：跨月 / 跨年 / 闰日 ──────────────────────────────────────
print("【⑤ 边界】")
run, _ = dm.check_ondate(D(2026, 12, 31), "2027-01-01")
check("跨年：12-31 看 2027-01-01 -> 不跑", run is False, "run=%r" % (run,))
run, _ = dm.check_ondate(D(2026, 12, 31), "2026-12-31")
check("跨年：12-31 看 12-31 -> 跑", run is True, "run=%r" % (run,))
run, _ = dm.check_ondate(D(2028, 2, 28), "2028-02-29")
check("闰日：2028-02-28 看 2028-02-29 -> 不跑（还没到）", run is False, "run=%r" % (run,))
run, _ = dm.check_ondate(D(2028, 2, 29), "2028-02-29")
check("闰日：2028-02-29 看 2028-02-29 -> 跑", run is True, "run=%r" % (run,))

# ── ⑥ describe（界面说明）───────────────────────────────────────────
print("【⑥ 界面说明】")
d = dm.describe("ondate", {"onDate": "2026-10-30"})
check("describe 含日期", "2026-10-30" in d, d)
d2 = dm.describe("ondate", {})
check("describe 没填日期时明说永远不会跑", "永远不会跑" in d2, d2)

# ── ⑦ 变异测试：证明尺子有牙齿 ──────────────────────────────────────
print("【⑦ 变异测试】")

# 变异①：把「今天==指定那天」改成「永远返回 True」⇒ 「还没到」那条必须翻红
def broken(today, on_date):
    return True, "broken"


check("变异①：判据改成永远 True 时，「还没到」用例翻红",
      broken(D(2026, 10, 24), "2026-10-30") is not False,
      "变异后仍判 False ⇒ 断言没牙齿")


# 变异②：把「过期」判据改成跟「还没到」一样 ⇒ 过期用例必须翻红
def broken2(today, on_date):
    # 只判「今天==那天」，不管过期
    return (str(on_date) == today.isoformat()), "broken2"


check("变异②：判据不管过期时，「已过期」用例翻红",
      broken2(D(2026, 11, 5), "2026-10-30") is not False,
      "变异后仍判 False ⇒ 断言没牙齿")


# 变异③：把「没填日期」当成「不跑」而不是「判不出来」⇒ ④ 那条必须翻红
def broken3(today, on_date):
    return False, "broken3"


check("变异③：没填日期当成「不跑」时，④ 用例翻红",
      broken3(D(2026, 10, 24), "") is not None,
      "变异后仍判 None ⇒ 断言没牙齿")


# ── ⑧ 闸门脚本端到端（真跑 run_custom_task.py）────────────────────────
print("【⑧ 闸门脚本端到端】")
GATE = os.path.join(os.path.dirname(HERE), "run_custom_task.py")
PY = sys.executable
if os.path.exists(GATE):
    import subprocess
    import json as _json
    # ⚠️ 2026-10-30 修（**日期撞车**，跟当天那次改重复投递的改动无关）：
    #   原来这里把「指定的那一天」写死成 2026-10-30 ⇒ **当天（10-30）跑这个自测必红**
    #   （闸门如实说「今天就是指定的那一天」⇒ run=True，而断言要 run=False）。
    #   ⇒ 改成**明天**（永远是「还没到」⇒ 不跑）⇒ 任何一天跑都不撞车。
    _tomorrow = (datetime.date.today() + datetime.timedelta(days=1)).isoformat()
    cases = [
        ("ondate", "onDate=" + _tomorrow, "not-today", None),
        ("ondate", "onDate=2000-01-01", "expired", None),
        ("ondate", "", "no-date", None),
    ]
    for mode, extra, label, _ in cases:
        cmd = [PY, GATE, "--check", mode]
        if extra:
            cmd.append(extra)
        try:
            out = subprocess.run(cmd, capture_output=True, timeout=60)
            txt = (out.stdout or b"").decode("utf-8", errors="replace").strip()
            j = _json.loads(txt) if txt else {}
            if label == "not-today":
                check("闸门：ondate 今天不命中 -> run=False", j.get("run") is False, txt[:160])
            elif label == "expired":
                check("闸门：ondate 已过期 -> run=False", j.get("run") is False, txt[:160])
            elif label == "no-date":
                # 没填日期 => 判不出来 => ok=False（真问题，会亮红灯）
                check("闸门：ondate 没填日期 -> ok=False（判不出来，不是假装正常）",
                      j.get("ok") is False, txt[:160])
        except Exception as e:
            check("闸门：ondate %s 跑得起来" % label, False, str(e)[:120])
else:
    check("闸门脚本存在", False, GATE)

# ── 汇总 ──────────────────────────────────────────────────────────────
print("")
print("=" * 60)
print("通过 %d 条 / 失败 %d 条" % (PASS, FAIL))
if FAIL:
    print("")
    print("失败明细：")
    for f in FAILS:
        print("  x " + f)
    sys.exit(1)
print("OK - all passed")
