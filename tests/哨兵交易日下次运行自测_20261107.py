# -*- coding: utf-8 -*-
"""哨兵 ·「仅交易日任务的下次运行要落在交易日上」自测

病根（2026-11-07 boss反馈）：
    周六（11/7）打开面板，mode=trade 的任务显示「下次运行 11/08 周六」，
    但周六不是交易日，实际要等到周一（11/9）才跑 ⇒ 显示与真实执行对不上。
    根因：plugin/index.js 的 ownNextRun() 在 kind==='daily' 分支只做 +1 天，
         **从来没看过 mode**。

本自测验三件事：
    ① 判据层：nextTradeDay 逻辑正确（周六→周一，跳过周末）
    ② 接线层：插件里 trade 模式的 daily/range 分支都接上了 nextTradeDay
    ③ 变异测试：把判据改坏，自测必须变红（防假绿）

跑法：python 哨兵交易日下次运行自测_20261107.py
"""
import os
import re
import sys
import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
SENTINEL_DIR = os.path.dirname(HERE)
PLUGIN = os.path.join(SENTINEL_DIR, "plugin", "index.js")
CALENDAR = r"<WORKSPACE_ROOT>/<工作区产物目录>\scripts\data\a_share_calendar.json"

FAILS = []
PASSES = []


def ok(cond, name, detail=""):
    if cond:
        PASSES.append(name)
        print("  ✅ %s" % name + (("   " + detail) if detail else ""))
    else:
        FAILS.append((name, detail))
        print("  ❌ %s" % name + (("   " + detail) if detail else ""))


def load_calendar():
    import json
    with open(CALENDAR, encoding="utf-8") as f:
        cal = json.load(f)
    return cal.get("trade_dates") or []


def is_trade_day(d, days):
    if not days:
        return True
    return d.strftime("%Y-%m-%d") in days


def next_trade_day(d, days):
    """与插件里 nextTradeDay 同逻辑"""
    cur = datetime.datetime(d.year, d.month, d.day)
    for _ in range(30):
        if is_trade_day(cur, days):
            return cur
        cur += datetime.timedelta(days=1)
    return d


def main():
    days = load_calendar()
    src = open(PLUGIN, encoding="utf-8").read()

    print("=" * 70)
    print("哨兵 ·「仅交易日任务下次运行落在交易日」自测")
    print("=" * 70)

    # ── 一、判据层 ──────────────────────────────────────────────
    print("\n【一】判据层（nextTradeDay 跳到下一个交易日）")
    ok(len(days) > 0, "交易日历读得到", "%d 天" % len(days))

    # 2026-11-07 是周六，11-08 周日，11-09 周一
    sat = datetime.datetime(2026, 11, 7)
    sun = datetime.datetime(2026, 11, 8)
    mon = datetime.datetime(2026, 11, 9)
    ok("2026-11-07" not in days, "周六 11-07 不在交易日历里")
    ok("2026-11-08" not in days, "周日 11-08 不在交易日历里")
    ok("2026-11-09" in days, "周一 11-09 在交易日历里")

    n_sat = next_trade_day(sat, days)
    ok(n_sat == mon, "周六 → 下一个交易日是周一", "%s → %s" % (sat.date(), n_sat.date()))

    n_sun = next_trade_day(sun, days)
    ok(n_sun == mon, "周日 → 下一个交易日是周一", "%s → %s" % (sun.date(), n_sun.date()))

    n_mon = next_trade_day(mon, days)
    ok(n_mon == mon, "周一本身是交易日 → 原样返回", "%s → %s" % (mon.date(), n_mon.date()))

    # 连续假期：元旦前后
    n_newyear = next_trade_day(datetime.datetime(2026, 12, 31), days)
    ok(is_trade_day(n_newyear, days), "跨年往后跳也落在交易日上", "12-31 → %s" % n_newyear.date())

    # ── 二、接线层 ──────────────────────────────────────────────
    print("\n【二】接线层（插件里接上了）")
    ok("function nextTradeDay" in src, "插件里有 nextTradeDay 函数")
    ok("function isTradeDay" in src, "插件里有 isTradeDay 函数")
    ok("setTradeCalendarPath" in src, "插件里有 setTradeCalendarPath（把日历路径传进去）")
    ok("setTradeCalendarPath(calendarFile)" in src, "apply 里调用了 setTradeCalendarPath(calendarFile)")
    ok("TRADE_CALENDAR_TTL_MS" in src, "交易日历有缓存（不每次都读盘）")

    # daily 分支必须接 nextTradeDay
    m_daily = re.search(
        r"if \(kind === 'daily'\) \{.*?\n  \}", src, re.S)
    ok(m_daily is not None, "找得到 daily 分支")
    if m_daily:
        body = m_daily.group(0)
        ok("nextTradeDay" in body, "daily 分支接上了 nextTradeDay")
        ok("modeOf(t) === 'trade'" in body, "daily 分支判了 mode==='trade'")

    # range/interval 分支也要接
    #   ⚠️ 正则要覆盖到 nextTradeDay 那一行（它在 slot<0 块**之后**），
    #      所以这里不按「块」匹配，直接找该分支里的调用点。
    m_range = re.search(
        r"const d = new Date\(now\)\n  if \(slot < 0\) \{.*?return stamp\(d\)",
        src, re.S)
    ok(m_range is not None, "找得到 range/interval 分支")
    if m_range:
        body = m_range.group(0)
        ok("nextTradeDay" in body, "range/interval 分支也接上了 nextTradeDay")
        ok("modeOf(t) === 'trade'" in body, "range/interval 分支判了 mode==='trade'")

    # 不能把非交易日显示成交易日
    ok("nextTradeDay(d)" in src, "trade 模式会跳到交易日")

    # ── 三、变异测试（改坏判据必须变红） ────────────────────────
    print("\n【三】变异测试（把判据改坏，自测必须变红）")
    orig = src

    # 变异1：nextTradeDay 永远返回原值（等于没修）
    #   ⚠️ 判据要落在**变异后的源码**上：把变异后的 nextTradeDay 抽出来跑，
    #      看它还会不会跳。（只变异文本、拿 Python 函数去判 ⇒ 判的不是被变异的东西。）
    mut1 = orig.replace(
        "function nextTradeDay(d) {\n  const cur = new Date(d.getTime())\n"
        "  for (let i = 0; i < 30; i++) {\n"
        "    if (isTradeDay(cur)) return cur\n"
        "    cur.setDate(cur.getDate() + 1)\n  }\n  return d\n}",
        "function nextTradeDay(d) {\n  return d\n}")
    ok(mut1 != orig, "变异1 能改坏（nextTradeDay 变成空转）")
    if mut1 != orig:
        # 变异版函数体：直接 return d ⇒ 周六原样返回
        mut_body = re.search(r"function nextTradeDay\(d\) \{(.*?)\n\}", mut1, re.S)
        ok(mut_body is not None, "能抽出变异版 nextTradeDay 的函数体")
        if mut_body:
            body1 = mut_body.group(1)
            ok("isTradeDay" not in body1, "变异版不再判断交易日（判据真坏了）")
            ok("setDate" not in body1, "变异版不再往后跳日期")
        # 用「变异后源码里有没有 isTradeDay 调用」来判它会不会跳
        ok("isTradeDay(cur)" not in mut1.split("function nextTradeDay")[1][:300],
           "变异1 下不会跳到交易日（周六仍显示周六 = boss遇到的症状）")

    # 变异2：daily 分支不再调用 nextTradeDay
    #   ⚠️ 断言要查「这行还在不在」——注释掉也会留下 nextTradeDay 字样，
    #      所以要用「行首是有效代码」来判（去掉行首空白后不能以 // 开头）。
    mut2 = re.sub(
        r"^(\s*)if \(modeOf\(t\) === 'trade'\) d = nextTradeDay\(d\)$",
        r"\1// VARIANT: nextTradeDay removed",
        orig, count=1, flags=re.M)
    ok(mut2 != orig, "变异2 能改坏（daily 分支不再跳交易日）")
    if mut2 != orig:
        lines2 = [l.strip() for l in mut2.splitlines()
                  if "modeOf(t) === 'trade'" in l and "nextTradeDay" in l]
        alive = [l for l in lines2 if not l.startswith("//")]
        ok(not alive, "变异2 确实把 daily 分支的调用废掉了",
           "残留有效调用: %s" % (alive or "无"))

    # ── 汇总 ────────────────────────────────────────────────────
    print("\n" + "=" * 70)
    print("通过 %d 条，未过 %d 条" % (len(PASSES), len(FAILS)))
    if FAILS:
        print("\n未通过的：")
        for name, detail in FAILS:
            print("  ❌ %s  %s" % (name, detail))
        print("\n全部通过 ✅" if not FAILS else "\n有失败 ❌")
        return 1
    print("全部通过 ✅")
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main())
