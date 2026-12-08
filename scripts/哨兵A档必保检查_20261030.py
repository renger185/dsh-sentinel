# -*- coding: utf-8 -*-
r"""哨兵 · A 档必保任务检查（2026-10-30 建）

【这条检查解决什么】
  2026-10-28 16:0x boss拍板：「**每日会话总结＝记忆防线（A 档，必须保留、每天跑）**」，
  并收回过「把它降频能省 6%」的建议。
  ⇒ 但**拍板只写在日志里**＝机器不认 ⇒ 下一轮算力评估还会再提一次降频。
  ⇒ 本脚本把「A 档必保」落成**机器能查的东西**：清单（单一事实源）＋ 校验器。

【判据】
  清单里每条任务，必须同时满足：
    ① enabled == True      （不许被停用）
    ② mode == 'daily'      （每天跑，不许被改成 weekly / monthly / trade）
    ③ at == 清单里写的时刻  （不许悄悄挪时间）
  任一条不满足 ⇒ **退出码 1**，并指名道姓说是哪条、哪一项、被改成了什么。

【为什么不是「读日志」】
  日志是人读的、会被下一轮评估当没这回事；清单 + 校验器是机器读的、每次巡检都能问一句。

【只读】
  本脚本**只读** `哨兵任务.json` 与清单，**一个字都不写**（不许自己修、不许自动改回去）。

【退出码】
  0 = 清单里的任务全部合规
  1 = 有任务被降频/停用/挪时间了（输出指名）
  2 = 工具自己跑不起来（读不到清单或任务表）
"""
import io
import json
import os
import sys

for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        try:
            _s.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

HERE = os.path.dirname(os.path.abspath(__file__))
SENTINEL = os.path.dirname(HERE)
LIST_FILE = os.path.join(SENTINEL, "哨兵任务A档必保清单.json")
TASKS_FILE = os.path.join(SENTINEL, "哨兵任务.json")


def read_json(path):
    with io.open(path, "r", encoding="utf-8-sig") as f:
        return json.load(f)


def main():
    print("=== 哨兵 · A 档必保任务检查 ===")
    try:
        lst = read_json(LIST_FILE)
        raw = read_json(TASKS_FILE)
    except Exception as e:
        print("⚠️ 工具自己跑不起来：%s" % e)
        return 2

    items = raw.get("items") or []
    by_id = {str(t.get("id")): t for t in items}

    rules = lst.get("tasks") or []
    if not rules:
        print("（清单是空的 —— 没有 A 档必保任务）")
        return 0

    print("清单里有 %d 条 A 档必保任务；任务表共 %d 条（启用 %d）"
          % (len(rules), len(items),
             len([t for t in items if t.get("enabled") is not False])))
    print("")

    bad = []
    for r in rules:
        tid = str(r.get("id") or "")
        t = by_id.get(tid)
        if not t:
            bad.append((tid, "任务表里根本没有这条（被删了？）", "—"))
            continue
        enabled = t.get("enabled") is not False
        mode = str(t.get("mode") or t.get("runKind") or "daily")
        at = str(t.get("at") or "")
        want_at = str(r.get("at") or "")
        if not enabled:
            bad.append((tid, "被停用了（enabled=false）", "enabled=True"))
        if mode != "daily":
            bad.append((tid, "频次被改了：mode=%s" % mode, "mode=daily"))
        if want_at and at and at != want_at:
            bad.append((tid, "时刻被挪了：at=%s" % at, "at=%s" % want_at))
        print(("  ✔ " if not bad or bad[-1][0] != tid else "  ✘ ")
              + "%s：enabled=%s mode=%s at=%s" % (tid, enabled, mode, at or "—"))

    print("")
    if bad:
        print("❌ A 档必保被动了 %d 处：" % len(bad))
        for tid, why, want in bad:
            print("   · %s —— %s（应该是 %s）" % (tid, why, want))
        print("")
        print("处理：**不许自己改回去**（那是boss在界面上的东西）⇒ 报boss，由boss决定。")
        return 1

    print("✅ 干净：清单里的 A 档必保任务全部合规（启用 + 每天 + 时刻没挪）。")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SystemExit:
        raise
    except Exception as e:
        print("⚠️ 闸门自己跑不起来：%s" % e)
        raise SystemExit(2)
