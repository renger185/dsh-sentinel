# -*- coding: utf-8 -*-
"""哨兵 · 「同一活两边都启用」闸门自测（2026-10-23 00:10）

boss 2026-10-22 23:50 定的第 D 条：
    **加一条闸门「同一个活两边都启用 ⇒ 直接报」**。
理由：今天那个「做梦」两边都开着（凌晨 02:00 两个进程同时写向量库），
    **没有任何一道闸门报出来** —— 巡检从 18:52 起就报「异常 0」。

【判据必须是「跑的是同一个脚本」，不是「名字像」】
    真数据里有两个反例（10-22 23:50 查实）：
      · 哨兵「夜间做梦·记忆沉淀」 ↔ Windows「GBrain 夜间做梦记忆沉淀」
        —— 名字不完全一样，但跑同一个脚本 ⇒ 真是分身。
      · 哨兵「哨兵系统·每日巡检」 ↔ Windows「哨兵系统·自动备份」
        —— 名字都带「哨兵系统·」，但跑两个不同脚本 ⇒ 不是分身。

【本自测怎么验】
    用**假数据**直接调 `_dual_enabled()`，不碰生产任务：
      ① 两边都启用 + 同一个脚本 → 必须报出来
      ② 只有一边启用 → 不报
      ③ 名字像但脚本不同 → **不报**（防假阳性）
      ④ 名字不同但脚本相同 → **要报**（防漏报）

用法：
    python 哨兵双启用闸门自测_20261023.py
"""
import os
import sys
import importlib.util

HERE = os.path.dirname(os.path.abspath(__file__))
LEDGER = os.path.join(HERE, "..", "哨兵总账_20261019_1645.py")

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("sentinel_ledger", LEDGER)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

PASS = 0
FAIL = 0


def ok(name, cond, extra=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("  [PASS] %s" % name)
    else:
        FAIL += 1
        print("  [FAIL] %s%s" % (name, ("　" + extra) if extra else ""))


def win(tid, cmd, state="Ready"):
    return {"id": tid, "cmd": cmd, "state": state}


def own(tid, cmd, state="Ready"):
    return {"id": tid, "cmd": cmd, "state": state, "at": "02:00"}


print("=== 哨兵 · 双启用闸门自测 ===")
print("")

# ── ① 两边都启用 + 同一个脚本 → 必须报出来 ──
r = m._dual_enabled(
    {"GBrain 夜间做梦记忆沉淀": win("GBrain 夜间做梦记忆沉淀",
        'cmd.exe /c "<WORKSPACE_ROOT>\\管理\\gbrain-rag\\dream_nightly_runner.bat"')},
    {"夜间做梦·记忆沉淀": own("夜间做梦·记忆沉淀",
        "<WORKSPACE_ROOT>\\管理\\gbrain-rag\\dream_nightly_runner.bat")})
ok("① 名字不同但脚本相同 + 两边都启用 → 报出来", len(r) == 1, str(r))
ok("① 报出来的是「哨兵那条」和「Windows 那条」",
   bool(r) and r[0]["own"] == "夜间做梦·记忆沉淀"
   and r[0]["win"] == "GBrain 夜间做梦记忆沉淀", str(r))

# ── ② 只有一边启用 → 不报 ──
r = m._dual_enabled(
    {"GBrain 夜间做梦记忆沉淀": win("GBrain 夜间做梦记忆沉淀",
        'cmd.exe /c "<WORKSPACE_ROOT>\\管理\\gbrain-rag\\dream_nightly_runner.bat"', state="Disabled")},
    {"夜间做梦·记忆沉淀": own("夜间做梦·记忆沉淀",
        "<WORKSPACE_ROOT>\\管理\\gbrain-rag\\dream_nightly_runner.bat")})
ok("② 只有哨兵侧启用（Windows 已停）→ 不报", len(r) == 0, str(r))

r = m._dual_enabled(
    {"GBrain 夜间做梦记忆沉淀": win("GBrain 夜间做梦记忆沉淀",
        'cmd.exe /c "<WORKSPACE_ROOT>\\管理\\gbrain-rag\\dream_nightly_runner.bat"')},
    {"夜间做梦·记忆沉淀": own("夜间做梦·记忆沉淀",
        "<WORKSPACE_ROOT>\\管理\\gbrain-rag\\dream_nightly_runner.bat", state="Disabled")})
ok("② 只有 Windows 侧启用（哨兵已停）→ 不报", len(r) == 0, str(r))

# ── ③ 名字像但脚本不同 → 不报（防假阳性）──
r = m._dual_enabled(
    {"哨兵系统·自动备份": win("哨兵系统·自动备份",
        'python.exe "<WORKSPACE_ROOT>\\管理\\哨兵系统\\自动备份_哨兵任务_20261021.py" --apply')},
    {"哨兵系统·每日巡检": own("哨兵系统·每日巡检",
        'python "<WORKSPACE_ROOT>\\管理\\哨兵系统\\哨兵巡检_20261019_1655.py"')})
ok("③ 名字都带「哨兵系统·」但脚本不同 → **不报**（防假阳性）", len(r) == 0, str(r))

# ── ④ 短名 vs 全路径 → 也能对上 ──
r = m._dual_enabled(
    {"定时任务存活巡检": win("定时任务存活巡检",
        'cmd.exe /c ""python.exe" "<WORKSPACE_ROOT>\\研究\\核心资产\\研究看板\\workbench\\sched_daily_check.py""')},
    {"定时任务存活巡检": own("定时任务存活巡检", "python sched_daily_check.py")})
ok("④ 哨兵侧写短名、Windows 侧写全路径 → 也报出来", len(r) == 1, str(r))

# ── ⑤ 完全不相干的两个任务 → 不报 ──
r = m._dual_enabled(
    {"DshPhoneProxy": win("DshPhoneProxy", "<PYTHON_EXE> proxy.py")},
    {"晨报·0750": own("晨报·0750", "<WORKSPACE_ROOT>\\管理\\scripts\\morning.bat")})
ok("⑤ 完全不相干 → 不报", len(r) == 0, str(r))

# ── ⑥ 同名 + 同脚本 + 两边都启用 → **要报**（同名恰恰是最危险的情况）──
#   哨兵侧和 Windows 侧是**两套东西**，名字可以完全一样。
#   同名 + 同脚本 + 都启用 = 一定会双跑 ⇒ 必须报。
r = m._dual_enabled(
    {"同名": win("同名", "<PYTHON_EXE> same.py")},
    {"同名": own("同名", "<PYTHON_EXE> same.py")})
ok("⑥ 同名 + 同脚本 + 两边都启用 → **要报**（同名恰恰最危险）", len(r) == 1, str(r))

# ── ⑦ 脚本名抽取：bat 包 py 的套娃也能抽到 ──
names = m._script_names('cmd.exe /c "<示例脚本>"')
ok("⑦ 抽脚本名：拿到 runner.bat", "runner.bat" in names, str(names))

print("")
print("通过 %d 条，失败 %d 条" % (PASS, FAIL))
sys.exit(1 if FAIL else 0)
