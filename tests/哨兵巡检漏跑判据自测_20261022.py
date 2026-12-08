# -*- coding: utf-8 -*-
"""哨兵巡检「该跑没跑」判据 · 回归自测（2026-10-22）

验什么：巡检判「今天到点了还没跑」时，**非每天型的任务要去问闸门**。
    2026-10-22 实测踩到：新加的 monthly（每月 1 号 / 每季 1 号）模式，
    巡检只认 trade/holiday → monthly 一律当成「该跑」→
    「财务数据季更」10:50 被误报成「该跑没跑」（今天 10-22 压根不是季初 1 号）。

判据来源：tests/编排方案_20261022.md
"""
import datetime
import io
import json
import os
import re
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
SENT = os.path.dirname(HERE)
LEDGER = os.path.join(SENT, "哨兵总账_20261019_1645.py")
GATE = os.path.join(SENT, "run_custom_task.py")

out_lines = []


def out(s):
    out_lines.append(s)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    print(s)


def ok(name, cond, extra=""):
    if cond:
        out("  PASS  " + name)
    else:
        out("  FAIL  " + name + (("  << " + extra) if extra else ""))
    return bool(cond)


def read(p):
    with io.open(p, "r", encoding="utf-8-sig") as f:
        return f.read()


def main():
    fails = 0

    out("== 1. 源码层：判据里所有非 daily 模式都问闸门 ==")
    src = read(LEDGER)
    # 找到 _missed_today 函数体
    m = re.search(r"def _missed_today\(\):(.*?)\n    own_missed_today", src, re.S)
    if not m:
        ok("找得到 _missed_today", False)
        return 1
    body = m.group(1)
    ok("找得到 _missed_today", True)
    ok("不是只判 trade/holiday（改成 mode != daily）",
       'mode != "daily"' in body or "mode != 'daily'" in body,
       body[body.find("mode = "):body.find("mode = ") + 200] if "mode = " in body else "")
    ok("老写法 mode in (trade, holiday) 已经不在了",
       'mode in ("trade", "holiday")' not in body and "mode in ('trade', 'holiday')" not in body)
    ok("闸门参数带上了 mode_spec（几月几号/哪几个星期几）",
       "mode_spec" in body)

    out("\n== 2. 闸门真判：三种模式各问一次 ==")
    def gate(mode, extra=None):
        args = [sys.executable, "-X", "utf8", GATE, "--check", mode]
        if extra:
            args += extra
        p = subprocess.run(args, capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=60)
        return json.loads(p.stdout or "{}")

    g_month = gate("monthly", ["monthDays=1"])
    ok("monthly 能判（每月1号）", g_month.get("ok") is True, json.dumps(g_month, ensure_ascii=False))
    g_quarter = gate("monthly", ["months=1,4,7,10", "monthDays=1"])
    ok("monthly 能判（每季1号）", g_quarter.get("ok") is True, json.dumps(g_quarter, ensure_ascii=False))
    g_week = gate("weekly", ["weekdays=1"])
    ok("weekly 能判（每周一）", g_week.get("ok") is True, json.dumps(g_week, ensure_ascii=False))
    g_trade = gate("trade")
    ok("trade 能判", g_trade.get("ok") is True, json.dumps(g_trade, ensure_ascii=False))

    out("\n== 3. 「今天不该跑」的三种情况都会跳过 ==")
    # 2026-10-22 是周四、22 号
    today = datetime.date.today()
    cases = [
        ("每月1号（今天不是1号就不该跑）", "monthly", ["monthDays=1"], today.day != 1),
        ("每季1号（今天不是季初就不该跑）", "monthly", ["months=1,4,7,10", "monthDays=1"],
         not (today.month in (1, 4, 7, 10) and today.day == 1)),
        ("每周一（今天不是周一就不该跑）", "weekly", ["weekdays=1"], today.weekday() != 0),
    ]
    for name, mode, extra, expect_skip in cases:
        g = gate(mode, extra)
        should_skip = (g.get("ok") is True and g.get("run") is False)
        ok(name + " · 闸门说不该跑", should_skip == expect_skip,
           json.dumps(g, ensure_ascii=False))

    out("\n== 4. 真跑一次巡检，看误报消没消 ==")
    # ⚠️⚠️ 2026-10-25 16:3x **必须带上防重入标记**（否则死循环）：
    #   巡检脚本现在会跑「自测总闸」⇒ 总闸会跑**本自测** ⇒ 本自测又调巡检 ⇒
    #   巡检⇄自测 无限循环 ⇒ 300 秒超时 ⇒ 本自测假红。
    #   ⇒ 给子进程带上 `SENTINEL_SELFTEST_GATE=1` ⇒ 那次内层巡检**只跑不推不落盘**，
    #   并且**不再跑总闸**（防重入）⇒ 循环断开。
    #   ⚠️ 这个标记只影响**内层**那次巡检的行为，不影响本自测要验的判据。
    child_env = dict(os.environ)
    child_env["SENTINEL_SELFTEST_GATE"] = "1"
    p = subprocess.run([sys.executable, "-X", "utf8",
                        os.path.join(SENT, "哨兵巡检_20261019_1655.py"), "--dryrun"],
                       capture_output=True, text=True, encoding="utf-8",
                       errors="replace", timeout=300, cwd=SENT, env=child_env)
    txt = p.stdout or ""
    # 找「该跑没跑」段落里提到的任务名
    missed_block = ""
    idx = txt.find("该跑没跑")
    if idx >= 0:
        missed_block = txt[idx:idx + 800]
    names_in_missed = re.findall(r"- `([^`]+)`", missed_block)
    out("  巡检判「该跑没跑」的任务：%s" % (names_in_missed if names_in_missed else "（无）"))
    # ⚠️ 2026-10-30 改（自测契约锁查出来的**真问题**，已修）：
    #   原先这里断言「**财务数据季更**」不在「该跑没跑」名单里。
    #   但 **2026-10-30 实查：哨兵任务表里已经没有「财务数据季更」这条任务**
    #   （Windows 计划任务里也没有）⇒ 那条断言**恒真**＝永远过、却什么都没验
    #   ⇒ 这就是**假绿**：看着是绿的，其实没在测任何东西。
    #   ⇒ 处理：删掉这条恒真断言（**不是为了让它变绿，是它已经没意义了**）。
    #      判据层的 monthly 闸门断言（第 3 节「monthly 能判（每月1号）／（每季1号）」）
    #      仍在 ⇒ **测 monthly 判据的能力没有削弱**；下面两条端到端冒烟也留着
    #      （「财务数据月更」「交易日历检查」这两条任务**现在都还在**任务表里）。
    ok("「财务数据月更」不在「该跑没跑」名单里（今天不是 1 号）",
       "财务数据月更" not in names_in_missed, ",".join(names_in_missed))
    ok("「交易日历检查」不在「该跑没跑」名单里（今天不是周一）",
       "交易日历检查" not in names_in_missed, ",".join(names_in_missed))

    out("\n==== 判定汇总 ====")
    npass = sum(1 for x in out_lines if x.strip().startswith("PASS"))
    nfail = sum(1 for x in out_lines if x.strip().startswith("FAIL"))
    out("通过 %d 条，失败 %d 条" % (npass, nfail))
    return 0 if nfail == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
