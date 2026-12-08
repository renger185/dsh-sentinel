# -*- coding: utf-8 -*-
"""
哨兵 · 「点一下就能打开」自测（2026-10-25 12:2x）

boss 12:0x 原话：
> 「**你帮我把我说的这个问题修好就可以了，至于已经归档进去了，你就不用管了，
>   让我能够在点击的时候正常打开就可以，我来手动处理。**」

改了什么（plugin/client.js）：
  ① 归档的行**也显示「看这次 / 再看看」**（原来只显示「还原并打开」）
  ② 点「看这次」时若发现是归档的 ⇒ **自动先还原、再打开**（一次点击到位）
  ③ 「还原并打开」按钮**保留**（存量boss自己手动处理，入口不许拆）
  ④ `unarchiveAndOpen` 加 `silent` 模式：成功不弹提示（点一下就该看到会话，不是看到一句说明）

A 静态核对（源码层，随时可跑）
B 真浏览器实测（CDP 驱动本机 Chrome，真点一条归档的行，看它是不是**一次**就切进会话窗口）

用法：python 哨兵点一下就能打开自测_20261025.py [--browser]
退出码 0 = 全过
"""
import io
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
CLIENT = ROOT / "plugin" / "client.js"
TESTS = HERE
DRIVER = TESTS / "cdp_drive_20261024.mjs"
VERIFY_JS = TESTS / "cdp_verify_oneclick_open_20261025.js"

PASS = 0
FAIL = 0


def ok(name, cond, extra=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("  [PASS] %s" % name)
    else:
        FAIL += 1
        print("  [FAIL] %s %s" % (name, extra))


src = io.open(CLIENT, encoding="utf-8").read()

print("=== A 源码静态核对 ===")

# ① 归档的行也有「看这次 / 再看看」按钮
ok("① 归档的行也渲染「看这次 / 再看看」按钮（不再只有「还原并打开」）",
   re.search(r"\(s\.sessionId && s\.finished !== false\)\s*&&\s*h\('button'", src) is not None)

# ② 「看这次」按钮走 openSessionById，并把这个行的 archived 传进去
ok("② 「看这次」按钮调 openSessionById(s.sessionId, s.archived)",
   "onClick: () => openSessionById(s.sessionId, s.archived)" in src)

# ③ openSessionById 遇归档 ⇒ 自动还原再打开（不再只弹提示）
m = re.search(r"const openSessionById = async \(sid, archived\) => \{(.*?)\n      \};", src, re.S)
body = m.group(1) if m else ""
ok("③ openSessionById 里 archived 分支**自动调还原**（不再只 setErr 就 return）",
   "archived === true" in body and "unarchiveAndOpen" in body)
ok("③之二 自动还原走的是静默模式（成功不弹提示）",
   "unarchiveAndOpen(sid, { silent: true })" in body)
ok("③之三 旧的「请点旁边的『还原并打开』」提示已删掉（那是boss嫌烦的那句）",
   "请点旁边的「还原并打开」" not in body)

# ④ unarchiveAndOpen 支持 silent + 返回 ok/failed
ok("④ unarchiveAndOpen 接受 opts 并读 silent",
   "const unarchiveAndOpen = async (sid, opts) =>" in src and "const silent = !!(opts && opts.silent)" in src)
ok("④之二 unarchiveAndOpen 返回 'ok' / 'failed'（调用方能判断成没成）",
   "return 'failed';" in src and "return 'ok';" in src)

# ⑤ 「还原并打开」按钮保留
ok("⑤ 「还原并打开」按钮**保留**（存量boss手动处理，入口不许拆）",
   "'还原并打开'" in src and "unarchiveAndOpen(s.sessionId)" in src)

# ⑥ 还原失败要如实说（不许假装打开）
ok("⑥ 还原/挂回失败时如实说，不假装打开",
   "挂不回工作区" in src and "还原失败：" in src)

# ⑦ 语法
r = subprocess.run(["node", "--check", str(CLIENT)], capture_output=True, text=True, encoding="utf-8", errors="replace")
ok("⑦ node --check 通过（语法没坏）", r.returncode == 0, (r.stderr or "")[:200])

# ⑧ 大括号配平
ok("⑧ 大括号配平", src.count("{") == src.count("}"),
   "%d vs %d" % (src.count("{"), src.count("}")))

if "--browser" in sys.argv:
    print("")
    print("=== B 真浏览器实测（真点一条**归档**的行，看是不是一次就切进去）===")
    d = tempfile.mkdtemp(prefix="sentinel_oneclick_")
    steps_file = os.path.join(d, "steps.json")
    with io.open(steps_file, "w", encoding="utf-8") as f:
        json.dump([
            {"do": "mintAuth", "authority": "127.0.0.1:45123"},
            {"do": "nav", "url": "http://127.0.0.1:45123/", "wait": 12000},
            {"do": "evalFile", "label": "verify", "file": str(VERIFY_JS).replace("\\", "/")},
        ], f, ensure_ascii=False)
    rr = subprocess.run(["node", str(DRIVER), steps_file], capture_output=True, text=True,
                        encoding="utf-8", errors="replace", timeout=300)
    parsed = None
    try:
        parsed = json.loads(rr.stdout)
    except Exception:
        pass
    v = parsed and parsed.get("results") and [x for x in parsed["results"] if x.get("step") == "evalFile"]
    data = v and v[0].get("value")
    if not data:
        ok("B 实测跑不起来", False, str((rr.stderr or ""))[:300])
    else:
        ok("B① 页面是新版本（看得到界面版本号）", bool(data.get("ver")), str(data.get("ver")))
        ok("B② 归档的行**也有「看这次」按钮**（不是只有「还原并打开」）",
           int(data.get("watchArchivedWithBtn") or 0) > 0,
           "归档行带「看这次」的条数=%s" % data.get("watchArchivedWithBtn"))
        cl = data.get("clicks") or []
        ok("B③ 点归档行的「看这次」**一次就切进会话窗口**",
           bool(cl) and all(c.get("switched") is True for c in cl), json.dumps(cl, ensure_ascii=False))
        ok("B④ 过程中**没有**任何报错提示",
           all(not c.get("errs") for c in cl),
           json.dumps([c.get("errs") for c in cl], ensure_ascii=False))
        ok("B⑤ 打开够快（每条 < 5 秒）",
           all(int(c.get("ms") or 0) < 5000 for c in cl),
           json.dumps([c.get("ms") for c in cl], ensure_ascii=False))

print("")
print("通过 %d 条，失败 %d 条" % (PASS, FAIL))
sys.exit(1 if FAIL else 0)
