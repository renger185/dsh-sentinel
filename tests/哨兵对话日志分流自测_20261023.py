# -*- coding: utf-8 -*-
r"""对话日志按项目分流 自测（2026-10-23 14:35）。

boss 2026-10-23 14:15 指出：
  「换肤插件、期权监控、手机远程、G2 修记忆链这里面不是有很多都是项目，
    难道不是应该写项目日志吗？」

【本自测验三件关键的事】
  ① **分类**：人工确认过的映射能认出各项目；跨项目的规矩/问与答**留在对话日志**。
  ② **真的落盘**：每个项目**都真的写出了文件**（第一版在这里翻车过）。
  ③ **不丢内容**：分流后对话日志的段数**一个不少**（段都还在，只是加了指路）。

【⭐ 第一版翻车的坑（记下来）】
  `CONFIRMED` 的元素是 **(正则, 名字, 路径)** 三元组，
  我写 `for n, p, _ in CONFIRMED` ⇒ **n 拿到的是正则、p 拿到的是名字**
  ⇒ 路径永远查不到 ⇒ **一个项目日志都没写出来**，
  但最后的统计还打印「32 段 → 项目日志」—— **差点被骗过去**。
  ⇒ 所以本自测**必须真的落盘、真的数文件**，不能只看返回值。

用法：
  python 哨兵对话日志分流自测_20261023.py
"""
import io
import os
import re
import shutil
import sys
import tempfile
import importlib.util

HERE = os.path.dirname(os.path.abspath(__file__))
SPLIT = os.path.abspath(os.path.join(HERE, "..", "..", "scripts",
                                    "split_conversation_log_by_project_20261023.py"))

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


def main():
    spec = importlib.util.spec_from_file_location("sp", SPLIT)
    sp = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(sp)

    print("=== 对话日志按项目分流 自测 ===")
    print("")

    # ── ① 分类对不对 ──
    cases = [
        ("## 00:00-00:45 主题：换肤插件「下载更新」取源重做（承接昨晚 v1.8.14）", "换肤插件"),
        ("## 00:00-00:05 主题：期权监控 P0 修复 + 「看板打不开」查证修复", "期权监控"),
        ("## （接 10-22 深夜）手机远程插件 v0.3.3 上线前脱敏审核", "手机远程插件"),
        ("## 02:00-04:40 主题：夜间定时任务「02:00 把昨天对话和台账提炼成记忆写进向量库」原样执行", "记忆链与向量库"),
        ("## 11:15-12:05 主题：boss定「现行脚本页 = 常驻项目的活，不是任务」", "哨兵系统"),
        # 跨项目 / 纯规矩 ⇒ 留在对话日志
        ("## 09:00-09:25 主题：boss加规则「本地文件离开本地一律先经本人确认」", None),
        ("## 08:43-09:10 主题：boss纠正「给路径要给点得开的」→ 落成规矩 E4", None),
        ("## 09:48-11:00 主题：boss问「jsDelivr 的缓存是什么」", None),
    ]
    for title, want in cases:
        got, _ = sp.classify(title)
        ok("分类「%s…」→ %s" % (title[8:28], want or "留在对话日志"),
           got == want, "实际 %s" % got)

    # ── ② ⭐ 真的落盘（第一版翻车点）──
    #   造一份假清单 → 分类 → **数一数 CONFIRMED 里每个项目都能查到落点**
    name2path = {}
    for _pat, _name, _path in sp.CONFIRMED:
        name2path.setdefault(_name, _path)
    all_names = sorted(set(n for _p, n, _q in sp.CONFIRMED))
    missing = [n for n in all_names if not name2path.get(n)]
    ok("每个项目名都能查到落点（解包顺序对）", not missing, "缺: %s" % missing)
    ok("所有落点都是绝对路径",
       all(os.path.isabs(p) for p in name2path.values() if p))

    # ── ③ 端到端：在临时目录里真跑一遍分流 ──
    tmp = tempfile.mkdtemp(prefix="splittest-")
    try:
        log_dir = os.path.join(tmp, "日志", "对话日志")
        os.makedirs(log_dir, exist_ok=True)
        log_path = os.path.join(log_dir, "对话日志_20261023.md")
        # 三段：两个项目、一个跨项目
        with io.open(log_path, "w", encoding="utf-8") as f:
            f.write("# 对话日志 · 2026-10-23\n\n")
            f.write("## 00:00-00:45 主题：换肤插件「下载更新」取源重做\n\n- 换肤的事\n\n")
            f.write("## 00:00-00:05 主题：期权监控 P0 修复 + 「看板打不开」查证修复\n\n- 期权的事\n\n")
            f.write("## 09:00-09:25 主题：boss加规则「本地文件离开本地一律先经本人确认」\n\n- 规矩的事\n\n")

        # 把落点改到临时目录（别动生产）
        orig = list(sp.CONFIRMED)
        patched = []
        for pat, name, path in orig:
            if name == "换肤插件":
                path = os.path.join(tmp, "换肤插件")
            elif name == "期权监控":
                path = os.path.join(tmp, "期权监控")
            patched.append((pat, name, path))
        sp.CONFIRMED = patched

        import argparse
        sys.argv = ["split", "--date", "20261023", "--apply"]
        # 让 LOG_DIR 指到临时目录
        sp.LOG_DIR = log_dir
        rc = sp.main()
        ok("分流命令返回 0", rc == 0, "rc=%s" % rc)

        skin = os.path.join(tmp, "换肤插件")
        opt = os.path.join(tmp, "期权监控")
        skin_files = os.listdir(skin) if os.path.isdir(skin) else []
        opt_files = os.listdir(opt) if os.path.isdir(opt) else []
        ok("换肤插件**真的建出了项目日志文件**", len(skin_files) == 1, str(skin_files))
        ok("期权监控**真的建出了项目日志文件**", len(opt_files) == 1, str(opt_files))
        if skin_files:
            txt = io.open(os.path.join(skin, skin_files[0]), encoding="utf-8").read()
            ok("换肤项目日志里有那一段", "换肤的事" in txt)
        if opt_files:
            txt = io.open(os.path.join(opt, opt_files[0]), encoding="utf-8").read()
            ok("期权项目日志里有那一段", "期权的事" in txt)

        # ③ 对话日志：段数不丢 + 加了指路
        after = io.open(log_path, encoding="utf-8-sig").read()
        n_sec = len(re.findall(r"(?m)^##\s", after))
        ok("对话日志段数不丢（3 段仍在）", n_sec == 3, "实际 %d 段" % n_sec)
        ok("分流出去的两段加了指路",
           after.count("本段是项目活，已分流进项目日志") == 2,
           str(after.count("本段是项目活，已分流进项目日志")))
        ok("留在对话日志的那段没被动", "规矩的事" in after)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    print("")
    print("通过 %d 条，失败 %d 条" % (PASS, FAIL))
    return 1 if FAIL else 0


if __name__ == "__main__":
    raise SystemExit(main())
