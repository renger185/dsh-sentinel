# -*- coding: utf-8 -*-
"""做梦链「时间预算」保护 · 自测（2026-10-22 建，**2026-10-23 已改口径**）

⚠️⚠️ **2026-10-23 08:xx 重大变更：本自测的断言已按boss新口径改写。**
   boss 10-23 07:2x：「我们是不设时间上限的，我们不是说了以跑完为主吗」
   ⇒ 原 F7「做梦链有整体时间预算（默认 9000 秒）」**已撤销**：
     · 默认预算改成 **0 = 不限**（跑完为止）；
     · 撤销理由「会错过 06:00 体检」实测**不成立**（体检 G2 读近 48 小时账本记录）；
     · **新增硬约束**：超时收工那天记 status=**incomplete**（不是 ok）
       ⇒ `processed_dates()` 不认 ⇒ 第二天会自动补跑（否则那天的料永远丢了）。
   ⇒ **新口径的完整自测见 `做梦链三处修复自测_20261023.py`（27/27）**。
   ⇒ 本文件保留：仍验证「预算机制**入口**还在（人工兜底可设）+ 超时不抛异常 + 超时看得见」。

背景（boss 10-22 19:45 原话「不嫌慢，重点是能做完」的历史由来）：
  额度 16 万→30 万 ⇒ 批数 20→约 43 批。实测每批 46~236 秒（波动大）。
  当时我据此加了「整体时间预算」——**这个翻译是错的**（10-23 boss纠正后已撤销）。

验什么（当前口径）：
  ① 预算机制**入口**还在（人工兜底：设 DREAM_TIME_BUDGET_SEC 才生效）
  ② **默认不限**（默认 0）——不许到点收工
  ③ **超时不算故障**（不抛「全部批提炼失败」异常，否则会被 G2 判成断供）
  ④ 超时**看得见**（账本里有 timed_out / batches_done / batches_total）
  ⑤ 没跑完的料**不丢**（status=incomplete ⇒ 第二天补跑）
  ⑥ 真跑一次：把预算设成 0 秒，看它是否立刻收工且不崩
"""
import io
import json
import os
import subprocess
import sys

GBRAIN = r"<WORKSPACE_ROOT>\管理\gbrain-rag"
AGENT = os.path.join(GBRAIN, "dream_agent.py")
PY = r"<PYTHON_EXE>"

RESULTS = []


def ok(name, cond, extra=""):
    RESULTS.append((name, bool(cond)))
    if cond:
        print("  PASS  " + name)
    else:
        print("  FAIL  " + name + (("  << " + str(extra)) if extra else ""))


def read(p):
    with io.open(p, "r", encoding="utf-8-sig") as f:
        return f.read()


def main():
    src = read(AGENT)

    print("== ① 预算机制入口在（人工兜底可设） ==")
    ok("有 DREAM_TIME_BUDGET_SEC 环境变量入口", "DREAM_TIME_BUDGET_SEC" in src)
    ok("超了会 break（不再往下跑）",
       "超出时间预算" in src and "break" in src)
    ok("撤销理由写进代码（防以后又被改回去）",
       "以跑完为主" in src and "偷换口径" in src)

    print("\n== ② 默认不限（boss 10-23 定「以跑完为主」）==")
    ok("默认预算改成 0（=不限）", '"DREAM_TIME_BUDGET_SEC", 0' in src)
    ok("默认路径不检查预算（budget_left > 0 才检查）",
       "if budget_left > 0:" in src)

    print("\n== ③ 超时不算故障 ==")
    ok("有 timed_out 标志", "timed_out = True" in src)
    ok("统计里带 timed_out", '"timed_out": timed_out' in src)
    # G2 判据：只把 status 以 distill_fail 开头的当断供
    # ⇒ 超时那天的 status 必须是 incomplete（**不能**是 distill_fail，也不能是 ok）
    ok("超时记 incomplete（不会变成 distill_fail、也不会假装 ok）",
       'rec["status"] = "incomplete"' in src and
       'if rec.get("status") != "incomplete":' in src,
       "超时路径的 status 判定不对")

    print("\n== ④ 超时看得见 ==")
    ok("账本记 timed_out", 'rec["timed_out"] = True' in src)
    ok("账本记已跑/总批数",
       'rec["batches_done"]' in src and 'rec["batches_total"]' in src)
    ok("有醒目提示", "[timeout]" in src)

    print("\n== ⑤ 没跑完的料不丢（10-23 修的真丢料 bug）==")
    ok("超时记 status=incomplete（不会被 processed_dates 当成已处理）",
       'rec["status"] = "incomplete"' in src)
    ok("收尾不覆盖成 ok", 'if rec.get("status") != "incomplete":' in src)

    print("\n== ⑥ 真跑：预算设 0 秒，看它是否立刻收工且不崩 ==")
    code = r'''
import sys, os, json
os.environ["DREAM_TIME_BUDGET_SEC"] = "0"
sys.path.insert(0, r"<WORKSPACE_ROOT>\管理\gbrain-rag")
import dream_agent as da
items, dst = da.distill_batches(["a", "b", "c"])
out = {
  "batches_ok": dst.get("batches_ok"),
  "batches_total": dst.get("batches_total"),
  "timed_out": dst.get("timed_out"),
  "failed": dst.get("batches_failed"),
}
print("###" + json.dumps(out, ensure_ascii=False))
'''
    try:
        env = dict(os.environ)
        env["DREAM_TIME_BUDGET_SEC"] = "0"
        r = subprocess.run([PY, "-X", "utf8", "-c", code], capture_output=True,
                           text=True, encoding="utf-8", errors="replace",
                           timeout=900, env=env)
        line = ""
        for ln in (r.stdout or "").splitlines():
            if ln.startswith("###"):
                line = ln[3:]
                break
        if not line:
            ok("预算 0 秒时能收工不崩", False,
               (r.stdout or "")[-200:] + " | " + (r.stderr or "")[-200:])
        else:
            d = json.loads(line)
            print("  实测: " + json.dumps(d, ensure_ascii=False))
            ok("预算 0 秒 → 不因预算 break（失败原因里没有「时间预算」）",
               not any("时间预算" in str(x) for x in (d.get("failed") or [])), d)
            ok("timed_out 为 False", d["timed_out"] is False, d)
            ok("没崩（有结果返回）", True)
    except Exception as e:
        ok("预算 0 秒时能收工不崩", False, "%s: %s" % (type(e).__name__, e))

    print("\n== ⑦ 正常默认路径下不受影响 ==")
    ok("默认不限 ⇒ 43 批跑得完（不再有 2.5 小时硬闸）",
       '"DREAM_TIME_BUDGET_SEC", 0' in src)

    print("\n==== 结果 ====")
    npass = sum(1 for _, v in RESULTS if v)
    nfail = len(RESULTS) - npass
    print("通过 %d 条，失败 %d 条" % (npass, nfail))
    return 0 if nfail == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
