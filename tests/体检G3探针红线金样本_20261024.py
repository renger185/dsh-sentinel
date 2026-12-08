# -*- coding: utf-8 -*-
"""体检 G3（语义探针）红线金样本回归 —— 2026-10-24 改判据后必跑。

【为什么要有这个】
10-22 19:00 boss拍板「语义探针 每天 → 每周一」，但体检 G3 的红线
（MAX_AGE_H_PROBE）还按「每天跑」设着 36 小时 ⇒ 判据与排期脱节，
体检从 10-24 起天天报同一条 L2（告警疲劳）。
10-24 把红线改成 168 小时（= 探针的真实运行间隔），
**改判据必须配金样本**，否则下一个人会把 168 改回 36（看着像"更严"）。

【判据的物理事实】
探针周一 23:00 跑；体检每天 06:00 跑。
⇒ 正常一周内「距上次实跑」的小时数（周一 23:00 为原点）：
    周二 06:00 = 7h｜周三 31h｜周四 55h｜周五 79h｜周六 103h｜周日 127h｜周一 151h
⇒ 正常最大 = 151h ⇒ 红线必须 > 151 ⇒ 取 168（正好一周）。
⇒ 真停摆（周一那档没跑）时周二 06:00 = 175h > 168 ⇒ 必报。

【测试做了什么】
1) 直接 import 生产模块读真值（**不复制常量** —— 复制＝又一份口径）。
2) 用**改 mtime** 造出各个小时数的探针产物，跑**真实判据函数** g3_semantic_probe()。
3) 变异测试：把生产常量注入回 36，断言「151 小时那个用例必须翻成 L2」——
   证明这套用例真的有牙齿，不是自说自话。

用法：
  python 体检G3探针红线金样本_20261024.py
退出码：0 全过 ｜ 1 有失败
"""
import datetime
import importlib.util
import json
import os
import shutil
import sys

# ⚠️ 2026-10-24 11:5x 加（执行规则表 域 E · E5）：**给人看的脚本必须加 UTF-8 输出保护**。
#   Windows 控制台默认 GBK，编不出 → ← ↔ ❌ ⚠️ ✅ ⇒ ★ ⇒ 抛 UnicodeEncodeError
#   ⇒ 脚本本来在正确地报异常，却因为打印一个符号崩掉 ⇒ 看起来像「闸门没跑起来」。
#   errors='replace' 是关键：编不出的字符退化成 ?，脚本照常跑完、结论照样出。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, 'reconfigure'):
        try:
            _s.reconfigure(encoding='utf-8', errors='replace')
        except Exception:
            pass


HEALTH_PY = r"<WORKSPACE_ROOT>/<工作区产物目录>\scripts\alerting\check_gbrain_health.py"
PROBE_JSON = r"<WORKSPACE_ROOT>/<工作区产物目录>\scripts\data\gbrain_semantic_probe.json"
TMP_DIR = r"<WORKSPACE_ROOT>\管理\哨兵系统\tests\_tmp_g3_probe_golden"

FAILS = []


def check(name, cond, got=""):
    if cond:
        print("  [PASS] %s -> %s" % (name, got))
    else:
        FAILS.append(name)
        print("  [FAIL] %s -> %s" % (name, got))


def load_module():
    spec = importlib.util.spec_from_file_location("_hg_g3", HEALTH_PY)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def make_probe_json(path, hours_ago):
    """造一个「hours_ago 小时前实跑过」的探针产物（内容照真产物的结构）。"""
    probed = datetime.datetime.now() - datetime.timedelta(hours=hours_ago)
    payload = {
        "probed_at": probed.strftime("%Y-%m-%d %H:%M:%S"),
        "method": "金样本合成产物（不用于生产）",
        "chroma_path": r"<WORKSPACE_ROOT>\gbrain-index\gbrain_chroma",
        "sampled": False,
        "sample_n": None,
        "collections_scanned": {"gbrain_knowledge": 1},
        "total_hits": 0,
        "hits": [],
    }
    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False)
    # mtime 也拨到对应时刻（判据读的是 mtime，不是 probed_at）
    ts = probed.timestamp()
    os.utime(path, (ts, ts))


def prepare_fake_scripts_dir():
    """造一个「假 scripts 目录」：判据要同时看到探针脚本 + 探针产物，缺一不可。

    ⚠️ 第一版测试忘了造探针脚本 ⇒ 全部用例都挂在「语义探针脚本缺失」，
       看起来像判据坏了，其实是**样本构造错**（判据第一道就查脚本在不在）。
    """
    if os.path.isdir(TMP_DIR):
        shutil.rmtree(TMP_DIR, ignore_errors=True)
    os.makedirs(os.path.join(TMP_DIR, "data"), exist_ok=True)
    # 探针脚本占位（判据只查它在不在，不执行它）
    with open(os.path.join(TMP_DIR, "gbrain_semantic_probe.py"), "w", encoding="utf-8") as f:
        f.write("# 金样本占位：不执行，判据只查存在性\n")
    return os.path.join(TMP_DIR, "data", "gbrain_semantic_probe.json")


def run_case(mod, hours_ago):
    """跑一次真实判据，返回 (level, title, ok)。"""
    p = prepare_fake_scripts_dir()
    make_probe_json(p, hours_ago)
    mod.SCRIPTS_DIR = TMP_DIR                      # 让判据去读我们造的产物
    r = mod.g3_semantic_probe()
    return r["level"], r["title"], r["ok"]


def main():
    print("=" * 72)
    print("体检 G3 语义探针红线 · 金样本回归")
    print("=" * 72)

    mod = load_module()
    print("生产红线 MAX_AGE_H_PROBE = %s 小时" % mod.MAX_AGE_H_PROBE)

    # ① 红线值本身：必须是 168（一个周度周期）
    check("红线 = 168 小时（探针真实运行间隔）",
          mod.MAX_AGE_H_PROBE == 168,
          "实际 %s" % mod.MAX_AGE_H_PROBE)

    # ② 正常一周内的各个时刻 → 全部必须 L0（绿）
    #    周一 23:00 跑 → 周二 06:00 起算
    for hours, label in [(7, "周二 06:00（7h）"), (31, "周三 06:00（31h）"),
                         (55, "周四 06:00（55h）"), (79, "周五 06:00（79h）"),
                         (103, "周六 06:00（103h）"), (127, "周日 06:00（127h）"),
                         (151, "周一 06:00（151h，最大值）")]:
        lvl, title, ok = run_case(mod, hours)
        check("正常周 %s ⇒ 不报警" % label, lvl == "L0" and ok,
              "%s / %s" % (lvl, title))

    # ③ 真停摆：周一那档没跑 ⇒ 周二 06:00 = 175h ⇒ 必须 L2
    lvl, title, ok = run_case(mod, 175)
    check("周一没跑 ⇒ 周二 06:00（175h）必须报 L2", lvl == "L2" and not ok,
          "%s / %s" % (lvl, title))

    # ④ 停摆更久：200h / 300h ⇒ 也必须 L2
    for hours in (200, 300):
        lvl, title, ok = run_case(mod, hours)
        check("停摆 %dh ⇒ 必须报 L2" % hours, lvl == "L2" and not ok,
              "%s / %s" % (lvl, title))

    # ⑤ 边界：判据是 `age > 阈值` 才报 ⇒ 恰好等于 168h **应该**报（严格大于）
    lvl, title, ok = run_case(mod, 168)
    check("刚好 168h（=红线）⇒ 报 L2（判据是严格大于才放过）", lvl == "L2" and not ok,
          "%s / %s" % (lvl, title))

    # ⑤b 边界另一侧：167h ⇒ 不报（差一小时就放过 ⇒ 证明阈值卡得准）
    lvl, title, ok = run_case(mod, 167)
    check("167h（红线下一格）⇒ 不报警", lvl == "L0" and ok,
          "%s / %s" % (lvl, title))

    # ⑥ 探针产物不存在 ⇒ L2（真故障，不能被新红线放宽掉）
    prepare_fake_scripts_dir()
    p = os.path.join(TMP_DIR, "data", "gbrain_semantic_probe.json")
    if os.path.exists(p):
        os.remove(p)
    mod.SCRIPTS_DIR = TMP_DIR
    r = mod.g3_semantic_probe()
    check("探针产物缺失 ⇒ 仍报 L2（不能被放宽）", r["level"] == "L2" and not r["ok"],
          "%s / %s" % (r["level"], r["title"]))

    # ⑦ 变异测试：把生产常量注入回 36（=改回旧口径），151h 那个用例必须翻红
    #    ⇒ 证明上面那组"正常周全绿"的用例真的在测判据，不是测自己
    print("-" * 72)
    print("变异测试：把生产红线注入回 36（模拟有人改回旧口径）")
    old = mod.MAX_AGE_H_PROBE
    try:
        mod.MAX_AGE_H_PROBE = 36
        lvl, title, ok = run_case(mod, 151)
        check("变异后 151h 必须翻成 L2（用例有牙齿）", lvl == "L2" and not ok,
              "%s / %s" % (lvl, title))
        mod.MAX_AGE_H_PROBE = 120
        lvl2, title2, _ = run_case(mod, 151)
        check("变异到 120 时 151h 也翻红（证明 120 不够）", lvl2 == "L2",
              "%s / %s" % (lvl2, title2))
    finally:
        mod.MAX_AGE_H_PROBE = old

    # 清理临时目录
    if os.path.isdir(TMP_DIR):
        shutil.rmtree(TMP_DIR, ignore_errors=True)

    print("-" * 72)
    if FAILS:
        print("结果：FAILED（%d 项）：%s" % (len(FAILS), ", ".join(FAILS)))
        return 1
    print("结果：ALL PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
