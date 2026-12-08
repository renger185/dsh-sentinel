# -*- coding: utf-8 -*-
"""哨兵 · 「已完成残留」判据自测（2026-10-25）

起因（boss 15:0x 报的）：**哨兵图标爆红，但没看到任何任务失败**。
根因：DSH 原生的一次性提醒（kind=after/at）跑完后变成 inactive，
会话被回收后 DSH 把这些条目从自己的任务表里删掉
⇒ 哨兵账上还在（alive=true）、系统里没了 ⇒ 老判据一律报「任务没了」⇒ **假红**。

判据（修法）：
  · 账上最后状态是 **active**、现在没了 ⇒ **真被删** ⇒ 照旧报故障（染灯）。
  · 账上最后状态**不是 active**（已跑完/已停用）⇒ **已完成残留** ⇒ 只留痕，不算故障、不染灯。
  · 口径**只在 DSH 原生这一路生效**；Windows 任务被删一律算故障（不许放宽）。

怎么跑：python 哨兵原生任务残留假红自测_20261025.py
退出码 0 = 全过
"""
import importlib.util
import io
import json
import os
import sys
import tempfile

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")
sys.dont_write_bytecode = True

HERE = os.path.dirname(os.path.abspath(__file__))
LEDGER_TOOL = os.path.join(os.path.dirname(HERE), "哨兵总账_20261019_1645.py")

spec = importlib.util.spec_from_file_location("sentinel_ledger", LEDGER_TOOL)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

PASS = 0
FAIL = 0


def ok(name, cond, extra=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("  OK  " + name)
    else:
        FAIL += 1
        print("  NG  " + name + ("　" + str(extra) if extra else ""))


# ── 造一份假的「账 + 系统」做判据级测试（不碰生产文件）────────────────
def make_registry(items):
    return {"updated_at": "", "note": "", "count": len(items), "items": items}


def run_diff(registry, win_rows, dsh_rows):
    """跑一次 diff_ledger，把三路采集替换成假的（只测判据，不读真系统）。"""
    orig_load = m.load_registry
    orig_win = m.collect_win_tasks
    orig_dsh = m.collect_dsh_tasks
    orig_own = m.collect_sentinel_own_tasks
    orig_keep = m.collect_keepalive_names
    orig_base = m.diff_own_baseline
    orig_dual = m._dual_enabled
    orig_native = m._dsh_native_offenders
    orig_gate = m.GATE_SCRIPT
    tmpdir = tempfile.mkdtemp(prefix="sentinel_selftest_")
    regfile = os.path.join(tmpdir, "tasks_registry.json")
    with io.open(regfile, "w", encoding="utf-8") as f:
        f.write(json.dumps(registry, ensure_ascii=False))

    def fake_load():
        with io.open(regfile, "r", encoding="utf-8") as f:
            return json.load(f)

    m.load_registry = fake_load
    m.collect_win_tasks = lambda: list(win_rows)
    m.collect_dsh_tasks = lambda: list(dsh_rows)
    m.collect_sentinel_own_tasks = lambda: []
    m.collect_keepalive_names = lambda: set()
    m.diff_own_baseline = lambda rows: {"missing": [], "altered": [], "added": [],
                                        "no_baseline": [], "base_count": 0}
    m._dual_enabled = lambda w, o: []
    m._dsh_native_offenders = lambda own_map=None: {"fault": [], "residual": [],
                                                    "total_active": 0}
    m.GATE_SCRIPT = "nonexistent_gate_script.py"
    try:
        return m.diff_ledger()
    finally:
        m.load_registry = orig_load
        m.collect_win_tasks = orig_win
        m.collect_dsh_tasks = orig_dsh
        m.collect_sentinel_own_tasks = orig_own
        m.collect_keepalive_names = orig_keep
        m.diff_own_baseline = orig_base
        m._dual_enabled = orig_dual
        m._dsh_native_offenders = orig_native
        m.GATE_SCRIPT = orig_gate
        try:
            import shutil
            shutil.rmtree(tmpdir, ignore_errors=True)
        except Exception:
            pass


print("· A 已完成残留（不该报故障）")
reg = make_registry([
    {"id": "schedule-spent-1", "source": "DSH", "state": "Inactive",
     "alive": True, "cmd": "跑完就没了的一次性提醒", "cn_name": ""},
])
d = run_diff(reg, [], [])
ok("① 已跑完的原生任务消失 → 不报「任务没了」", d["missing"] == [], d["missing"])
ok("② 它被归进「已完成残留」", d.get("dsh_native_spent") == ["schedule-spent-1"],
   d.get("dsh_native_spent"))

print("")
print("· B 真被删（必须照旧报）")
reg = make_registry([
    {"id": "schedule-active-1", "source": "DSH", "state": "Active",
     "alive": True, "cmd": "还在跑却被删了", "cn_name": ""},
])
d = run_diff(reg, [], [])
ok("③ 账上记着 active 却不见了 → 报「任务没了」",
   d["missing"] == ["schedule-active-1"], d["missing"])
ok("④ 它**不**进残留名单", d.get("dsh_native_spent") == [], d.get("dsh_native_spent"))

print("")
print("· C Windows 侧不许放宽（被删一律算故障）")
reg = make_registry([
    {"id": "WinTask1", "source": "Windows", "state": "Ready",
     "alive": True, "cmd": "cmd.exe /c x.bat", "cn_name": ""},
])
d = run_diff(reg, [], [])
ok("⑤ Windows 任务被删 → 照旧报「任务没了」", d["missing"] == ["WinTask1"], d["missing"])
ok("⑥ Windows 那条不进残留名单", d.get("dsh_native_spent") == [], d.get("dsh_native_spent"))

print("")
print("· D Windows 侧已停用后被删（也不许放宽）")
reg = make_registry([
    {"id": "WinTask2", "source": "Windows", "state": "Disabled",
     "alive": True, "cmd": "cmd.exe /c y.bat", "cn_name": ""},
])
d = run_diff(reg, [], [])
ok("⑦ Windows 已停用的任务被删 → 仍算故障（不许拿残留当挡箭牌）",
   d["missing"] == ["WinTask2"], d["missing"])

print("")
print("· E 混合场景（真实事故形状）")
reg = make_registry([
    {"id": "schedule-spent-a", "source": "DSH", "state": "Inactive", "alive": True,
     "cmd": "核查企微新机器人掉线是否修复", "cn_name": ""},
    {"id": "schedule-spent-b", "source": "DSH", "state": "Inactive", "alive": True,
     "cmd": "30分钟复查企微新机器人稳定性", "cn_name": ""},
    {"id": "schedule-spent-c", "source": "DSH", "state": "Inactive", "alive": True,
     "cmd": "晨报链路测试收尾", "cn_name": ""},
    {"id": "schedule-active-x", "source": "DSH", "state": "Active", "alive": True,
     "cmd": "还在跑的那条", "cn_name": ""},
    {"id": "WinTask3", "source": "Windows", "state": "Ready", "alive": True,
     "cmd": "cmd.exe /c z.bat", "cn_name": ""},
])
d = run_diff(reg, [], [])
ok("⑧ 3 条残留 + 1 条 DSH 真被删 + 1 条 Windows 被删 ⇒ 只报后两条",
   d["missing"] == ["schedule-active-x", "WinTask3"], d["missing"])
ok("⑨ 3 条残留都进残留名单", len(d.get("dsh_native_spent") or []) == 3,
   d.get("dsh_native_spent"))

print("")
print("· F 变异测试（新判据必须是真在判，不是摆设）")
# 把判据退回老样子（全都算「任务没了」），看自测会不会红
src = io.open(LEDGER_TOOL, "r", encoding="utf-8").read()
mutated = src.replace(
    'if str(it.get("state") or "").strip().lower() == "active":\n'
    '                    missing.append(tid)        # 账上记着还在跑、现在没了 ⇒ 真被删\n'
    '                else:\n'
    '                    dsh_native_spent.append(tid)  # 已跑完/已停用后被系统回收 ⇒ 不是故障',
    'missing.append(tid)')
if mutated != src:
    mt = os.path.join(tempfile.gettempdir(), "_sentinel_mutant_ledger.py")
    with io.open(mt, "w", encoding="utf-8") as f:
        f.write(mutated)
    mspec = importlib.util.spec_from_file_location("mutant_ledger", mt)
    mm = importlib.util.module_from_spec(mspec)
    mspec.loader.exec_module(mm)

    def run_mutant(registry):
        tmpdir = tempfile.mkdtemp(prefix="sentinel_mutant_")
        regfile = os.path.join(tmpdir, "tasks_registry.json")
        with io.open(regfile, "w", encoding="utf-8") as f:
            f.write(json.dumps(registry, ensure_ascii=False))
        orig = (mm.load_registry, mm.collect_win_tasks, mm.collect_dsh_tasks,
                mm.collect_sentinel_own_tasks, mm.collect_keepalive_names,
                mm.diff_own_baseline, mm._dual_enabled, mm._dsh_native_offenders)
        mm.load_registry = lambda: json.load(io.open(regfile, "r", encoding="utf-8"))
        mm.collect_win_tasks = lambda: []
        mm.collect_dsh_tasks = lambda: []
        mm.collect_sentinel_own_tasks = lambda: []
        mm.collect_keepalive_names = lambda: set()
        mm.diff_own_baseline = lambda rows: {"missing": [], "altered": [], "added": [],
                                             "no_baseline": [], "base_count": 0}
        mm._dual_enabled = lambda w, o: []
        mm._dsh_native_offenders = lambda own_map=None: {"fault": [], "residual": [],
                                                         "total_active": 0}
        mm.GATE_SCRIPT = "nonexistent_gate_script.py"
        try:
            return mm.diff_ledger()
        finally:
            (mm.load_registry, mm.collect_win_tasks, mm.collect_dsh_tasks,
             mm.collect_sentinel_own_tasks, mm.collect_keepalive_names,
             mm.diff_own_baseline, mm._dual_enabled, mm._dsh_native_offenders) = orig
            try:
                os.remove(mt)
            except Exception:
                pass

    reg = make_registry([
        {"id": "schedule-spent-1", "source": "DSH", "state": "Inactive",
         "alive": True, "cmd": "x", "cn_name": ""},
    ])
    md = run_mutant(reg)
    ok("⑩ 变异体（退回老判据）会重犯假红 ⇒ 证明新判据真在起作用",
       md["missing"] == ["schedule-spent-1"], md["missing"])
else:
    ok("⑩ 变异体（退回老判据）会重犯假红 ⇒ 证明新判据真在起作用", False,
       "变异替换没命中，判据代码可能变了")

print("")
print("通过 %d 条，失败 %d 条" % (PASS, FAIL))
sys.exit(1 if FAIL else 0)
