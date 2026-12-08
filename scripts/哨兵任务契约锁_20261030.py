# -*- coding: utf-8 -*-
r"""哨兵 · 自测契约锁（2026-10-30 建）

【为什么要有这个（10-29 23:30 实测踩出来的）】
  那天改「历史完成」页的翻页，回归里有两套自测是红的 ⇒ 做了 A/B 对照才发现：
  **产品是好的，是自测自己过期了**。三种过期方式：

    ① 自测里**写死了日期**（如 2026-10-22），而查询窗口是「近 7 天」
       ⇒ 日期一掉出窗口 ⇒ 数据查不到 ⇒ 断言「有 2 条记录」变「实际 0 条」⇒ **假红**
    ② 自测里**写死了界面版本号**且用**严格相等**比较
       ⇒ 每改一次界面（版本号 +1）就平白变红 ⇒ **假红**
    ③ 任务**改名/合并**之后，自测里还引用**旧任务名**
       ⇒ 自测找不到那条任务 ⇒ **假红**

  ⇒ **假红的危害比没测试大**：人跑一次看见红的，就再也不信自测了 ⇒ 真问题也一起被放过。
  ⇒ 所以要有这道「锁」：**任务/界面一改，先查自测契约有没有过期。**

【这道锁查什么（都只读，一个字都不写）】
  A. **版本号写死**：自测里出现 `YYYY-MM-DD-HHMM` 形式的界面版本号，
     且同一行用 `==` / `===` 严格比较，且**不等于现在的真值** ⇒ 高危（必改）
  B. **日期写死**：自测里出现被引号包住的 `YYYY-MM-DD`，且**早于今天 7 天以上**
     ⇒ 提示（可能掉出「近 7 天」窗口；也可能是有意的固定夹具，需人工看一眼）
  C. **旧任务名残留**：自测里（代码行，不是注释）出现**当前任务表里已经没有**的
     历史任务名（历史名从 `哨兵任务.json.bak_*` 备份里收）⇒ 高危（任务改名/合并后必假红）

  ⚠️ **只对「门禁自测」判高危**（文件名含「自测」／`_verify_`／`_核对`／`_验_`）。
     其它文件（一次性动作脚本、探针、留档）**照样列出来，但不当高危** ——
     因为它们本来就是「当时那次改名/合并」的历史证据，引用旧任务名是**应该的**。

  另外输出一张**对照表**：每个自测写死的值 vs 现在的真值 ⇒ 让人一眼看出该改哪个。

【退出码】
  0 = 没有高危项（可能有黄色提示）
  1 = 有高危项（版本号写死 / 旧任务名残留）
  2 = 工具自己跑不起来

用法：
  python 哨兵任务契约锁_20261030.py            # 人读报告
  python 哨兵任务契约锁_20261030.py --quiet    # 只出总结
"""
import datetime
import io
import json
import os
import re
import sys

for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        try:
            _s.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

HERE = os.path.dirname(os.path.abspath(__file__))
SENTINEL = os.path.dirname(HERE)
TESTS_DIR = os.path.join(SENTINEL, "tests")
TASKS_FILE = os.path.join(SENTINEL, "哨兵任务.json")
CLIENT_JS = os.path.join(SENTINEL, "plugin", "client.js")
EXEMPT_FILE = os.path.join(SENTINEL, "哨兵自测契约豁免_20261030.json")

QUIET = "--quiet" in sys.argv
TODAY = datetime.date.today()
WINDOW_DAYS = 7

RE_VERSION = re.compile(r"(20\d{2}-\d{2}-\d{2}-\d{4})")
RE_DATE = re.compile(r"[\"'](20\d{2}-\d{2}-\d{2})[\"']")
RE_STRICT_EQ = re.compile(r"(===|==)")
RE_CLIENT_VER = re.compile(r"CLIENT_VERSION\s*=\s*['\"]([^'\"]+)['\"]")


def read_text(path):
    with io.open(path, "r", encoding="utf-8-sig", errors="replace") as f:
        return f.read()


def is_comment(line):
    s = line.strip()
    if not s:
        return True
    return s.startswith("#") or s.startswith("//") or s.startswith("*") or s.startswith("/*")


def is_gate_test(fname):
    """门禁自测：会被人当「判据」跑、并据此判断红绿的。

    其它（一次性动作脚本、探针、留档）只列不高危 ——
    它们引用旧任务名本来就是「当时那次改名」的历史证据。
    """
    return ("自测" in fname or "_verify_" in fname or "_核对" in fname
            or "_验_" in fname)


def looks_like_task_name(name):
    """过滤掉乱码/占位名（例如 '__??_????'）。"""
    if "?" in name or "\ufffd" in name:
        return False
    return len(name) >= 4


def collect_tests():
    out = []
    if not os.path.isdir(TESTS_DIR):
        return out
    for fn in sorted(os.listdir(TESTS_DIR)):
        if ".bak" in fn:
            continue
        if not fn.endswith((".py", ".mjs", ".js")):
            continue
        out.append(os.path.join(TESTS_DIR, fn))
    return out


def current_ids():
    with io.open(TASKS_FILE, "r", encoding="utf-8-sig") as f:
        raw = json.load(f)
    return {str(t.get("id")) for t in (raw.get("items") or [])}


def historical_ids(cur_ids):
    """历史任务名：备份文件里有、当前表里没有的。"""
    old = set()
    for fn in os.listdir(SENTINEL):
        if not fn.startswith("哨兵任务.json.bak"):
            continue
        p = os.path.join(SENTINEL, fn)
        try:
            with io.open(p, "r", encoding="utf-8-sig") as f:
                raw = json.load(f)
        except Exception:
            continue
        for t in (raw.get("items") or []):
            tid = str(t.get("id") or "")
            if len(tid) >= 4 and tid not in cur_ids and looks_like_task_name(tid):
                old.add(tid)
    return old


def load_exempt():
    """人工豁免台账：(文件, 名字) → 理由。台账里判过无害的，不再报。"""
    out = {}
    if not os.path.isfile(EXEMPT_FILE):
        return out
    try:
        with io.open(EXEMPT_FILE, "r", encoding="utf-8-sig") as f:
            data = json.load(f)
    except Exception as e:
        print("⚠️ 读豁免台账失败：%s（本次按「没有豁免」处理）" % e)
        return out
    for x in (data.get("exemptions") or []):
        try:
            out[(str(x.get("file")), str(x.get("name")))] = str(x.get("reason") or "")
        except Exception:
            continue
    return out


def main():
    print("=== 哨兵 · 自测契约锁（任务/界面改过之后，先跑这个）===")
    try:
        cur = current_ids()
        old = historical_ids(cur)
        client_src = read_text(CLIENT_JS)
        exempt = load_exempt()
    except Exception as e:
        print("⚠️ 工具自己跑不起来：%s" % e)
        return 2

    m = RE_CLIENT_VER.search(client_src)
    cur_ver = m.group(1) if m else "(读不到)"
    tests = collect_tests()
    print("现在的界面版本号：%s" % cur_ver)
    print("现在的任务数：%d；历史任务名（已不存在）：%d 个" % (len(cur), len(old)))
    print("自测文件：%d 个（已排除 .bak 留档）；人工豁免 %d 条"
          % (len(tests), len(exempt)))
    print("")

    high = []      # 必改
    warn = []      # 待人工确认
    rows = []      # 对照表

    for path in tests:
        try:
            lines = read_text(path).splitlines()
        except Exception:
            continue
        fname = os.path.basename(path)
        gate = is_gate_test(fname)
        for i, line in enumerate(lines, 1):
            if is_comment(line):
                continue
            # A. 版本号写死 + 严格相等
            for vm in RE_VERSION.finditer(line):
                val = vm.group(1)
                if val == cur_ver:
                    continue
                if RE_STRICT_EQ.search(line):
                    high.append((fname, i, "界面版本号写死且用严格相等",
                                 "写死 %s，界面现在是 %s ⇒ 改一次界面就假红" % (val, cur_ver)))
                    rows.append((fname, i, "界面版本号", val, cur_ver))
                else:
                    warn.append((fname, i, "引用了旧界面版本号（比较方式不是严格相等）",
                                 "%s vs 现在 %s" % (val, cur_ver)))
            # B. 日期写死
            for dm in RE_DATE.finditer(line):
                val = dm.group(1)
                try:
                    d = datetime.date(int(val[0:4]), int(val[5:7]), int(val[8:10]))
                except Exception:
                    continue
                age = (TODAY - d).days
                if age > WINDOW_DAYS:
                    warn.append((fname, i, "日期写死（已过 %d 天）" % age,
                                 "%s ⇒ 若查询窗口是「近 %d 天」，会掉出窗口变假红" % (val, WINDOW_DAYS)))
            # C. 旧任务名残留
            for name in old:
                if name not in line:
                    continue
                if (fname, name) in exempt:
                    continue          # 人工判过无害 ⇒ 不再报（台账里有理由）
                item = (fname, i, "任务名已不存在（改名/合并后残留）",
                        "「%s」现在不在任务表里%s" % (name, "" if gate else "　（留档/一次性脚本，不算高危）"))
                if gate:
                    high.append(item)
                else:
                    warn.append(item)
                rows.append((fname, i, "任务名", name, "(已不在任务表)"))

    print("=== 高危（必改，否则自测会假红）%d 处 ===" % len(high))
    for fn, ln, why, detail in high:
        print("  · %s 第 %d 行 —— %s" % (fn, ln, why))
        print("      %s" % detail)
    print("")
    print("=== 提示（待人工确认，可能是有意的固定夹具）%d 处 ===" % len(warn))
    for fn, ln, why, detail in warn[:40]:
        print("  · %s 第 %d 行 —— %s（%s）" % (fn, ln, why, detail))
    if len(warn) > 40:
        print("  …… 还有 %d 处（没全列）" % (len(warn) - 40))
    print("")

    if rows:
        print("=== 对照表：自测里写死的值 vs 现在的真值 ===")
        print("%-46s %-6s %-22s %-22s" % ("自测", "行", "写死的值", "现在的真值"))
        for fn, ln, kind, oldv, newv in rows[:60]:
            print("%-46s %-6s %-22s %-22s" % (fn[:46], ln, oldv, newv))
        print("")

    if QUIET:
        print("总结：高危 %d 处，提示 %d 处" % (len(high), len(warn)))
    else:
        print("怎么用：改完任务名/时刻/界面之后，先跑这个；有高危就**先把自测契约改对**，")
        print("      再跑自测总闸 —— 否则你看到的红是假红，不是产品坏了。")
    return 1 if high else 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SystemExit:
        raise
    except Exception as e:
        print("⚠️ 工具自己跑不起来：%s" % e)
        raise SystemExit(2)
