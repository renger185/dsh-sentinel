# -*- coding: utf-8 -*-
"""
哨兵 ·「仅交易日任务的下次运行」· 真跑自测 · 2026-11-08
================================================================

## 为什么要有这条自测（一次真事故）

2026-11-08 10:38 boss报：「哨兵任务的界面加载打不开了，读取失败：Assignment to constant variable.」

查实（不是猜）：
  · 报错来自**服务端**接口 `/api/sentinel/own-tasks` 返回 HTTP 500，
    body = {"ok":false,"error":"Assignment to constant variable."}。
  · 病根在 `plugin/index.js` 的 `ownNextRun()`：
        const d = new Date(now)                 ← 11-07 写成了 const
        ...
        if (modeOf(t) === 'trade') d = nextTradeDay(d)   ← 又给它重新赋值
    ⇒ 运行期抛 TypeError ⇒ **整个任务清单 500** ⇒ 哨兵任务页打不开。
  · 修法：那一行改成 `let d`（只改声明，不动别的逻辑）。

## ⛔ 这条自测存在的理由：**原来那条自测是绿的，但它抓不到这个 bug**

原来那条是 `哨兵交易日下次运行自测_20261107.py`（给这个功能专门写的）：
  · 它只做**源码文字匹配**（「daily 分支接上了 nextTradeDay」）；
  · 它**从来没有真跑过 mode='trade' 那一档**；
  ⇒ 于是「逻辑写对了但运行期会炸」这类错，它**一条都抓不住**。

本自测做三件事：
  ① **行为层**：用 node 把生产源码里的函数**原样抽出来真跑**（不重写逻辑），
     专门跑 trade 档 + 全档位扫描（不许抛异常）。
  ② **变异测试**：把修复改回坏的（`let d` → `const d`）⇒ 本自测**必须变红**，
     而且要红在「Assignment to constant variable」上（证明尺子有牙齿）。
  ③ **接线层**：trade 档在生产任务清单里真的存在（不是死代码）＋ 声明确实是 let。

用法：
    python <WORKSPACE_ROOT>\\管理\\哨兵系统\\tests\\哨兵交易日下次运行真跑自测_20261108.py

退出码：0 = 全过；1 = 有没过
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
INDEX = os.path.join(ROOT, "plugin", "index.js")
HARNESS = os.path.join(HERE, "_harness_trade_next_20261108.js")
TASKS = os.path.join(ROOT, "哨兵任务.json")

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
print("哨兵 ·「仅交易日下次运行」· 真跑自测 · 2026-11-08")
print("=" * 72)

if not os.path.exists(INDEX):
    print("找不到 index.js：%s" % INDEX)
    raise SystemExit(2)
if not os.path.exists(HARNESS):
    print("找不到 harness：%s" % HARNESS)
    raise SystemExit(2)

# ───────────────────────── 一、行为层（node 真跑生产源码） ─────────────────────────
print("\n【一】行为层：把生产源码里的函数原样抽出来真跑")

rc, out, nfail = run_harness(INDEX)
check("node 真跑测试跑通（退出码 0）", rc == 0, out[-1500:])
check("真跑断言全过", nfail == 0, out[-800:])
for line in out.splitlines():
    if line.startswith("FAIL") or line.startswith("FAILED"):
        print("    " + line)

# ───────────────────────── 二、变异测试（尺子必须有牙齿） ─────────────────────────
print("\n【二】变异测试：把修复改回坏的，自测必须变红")

with open(INDEX, "r", encoding="utf-8") as f:
    SRC = f.read()

OLD = ("    let d = new Date(now)\n"
       "    d.setHours(Math.floor(at / 60), at % 60, 0, 0)\n"
       "    if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1)")
NEW = ("    const d = new Date(now)\n"
       "    d.setHours(Math.floor(at / 60), at % 60, 0, 0)\n"
       "    if (d.getTime() <= now.getTime()) d.setDate(d.getDate() + 1)")

check("源码里找得到待变异的那一行（daily 分支的 d 声明）", SRC.count(OLD) == 1,
      "找到 %d 处" % SRC.count(OLD))

if SRC.count(OLD) == 1:
    d = tempfile.mkdtemp(prefix="sentinel_trade_mut_")
    try:
        mut_path = os.path.join(d, "index.js")
        with open(mut_path, "w", encoding="utf-8") as f:
            f.write(SRC.replace(OLD, NEW, 1))
        mrc, mout, mnf = run_harness(mut_path)
        check("变异后自测变红（退出码非 0）", mrc != 0,
              "变异后退出码还是 0 ⇒ 这条断言抓不到退化（尺子没牙齿）")
        check("变红的原因是「Assignment to constant variable」",
              "Assignment to constant variable" in mout,
              "输出里没看到那句报错")
    finally:
        shutil.rmtree(d, ignore_errors=True)

# ───────────────────────── 三、接线层 ─────────────────────────
print("\n【三】接线层：修复要真的在位、trade 档不是死代码")

m_daily = re.search(r"if \(kind === 'daily'\) \{.*?\n  \}", SRC, re.S)
check("找得到 daily 分支", m_daily is not None)
if m_daily:
    body = m_daily.group(0)
    check("daily 分支的 d 声明是 let（能被重新赋值）", "let d = new Date(now)" in body,
          "daily 分支里没找到 'let d = new Date(now)'")
    check("daily 分支没把 d 声明成 const（那正是 11-08 事故的病根）",
          "const d = new Date(now)" not in body,
          "daily 分支里还有 'const d = new Date(now)'")
    check("trade 模式仍接得上 nextTradeDay", "nextTradeDay" in body)
    check("trade 分支仍判 mode==='trade'", "modeOf(t) === 'trade'" in body)

# 生产清单里 trade 档真的存在（不然这就是一段没人走的代码）
if os.path.exists(TASKS):
    with open(TASKS, "r", encoding="utf-8") as f:
        items = json.load(f).get("items", [])
    trade_items = [t for t in items if (t.get("mode") or "daily") == "trade"]
    check("生产任务清单里有 trade 档任务（这段代码确实在被走）",
          len(trade_items) > 0, "%d 条" % len(trade_items))
    print("    trade 档任务：%d 条（例如 %s）"
          % (len(trade_items), trade_items[0].get("id") if trade_items else "—"))
else:
    check("哨兵任务.json 读得到", False, TASKS)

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
