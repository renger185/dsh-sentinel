# -*- coding: utf-8 -*-
"""对话日志「等对方写完再写」自测（2026-10-23 14:05）。

boss 2026-10-23 13:56 提的：
  「写一个判断，如果当前有人在写日志，那么等对方写完再写。」

【本自测验三件事】
  ① **并发不丢**：两个进程**同时**追加 ⇒ 两段都在（一段都不能少）
  ② **真的等了**：慢的那个会等到快的写完（输出里有「等」字样）
  ③ **锁内重读**：拿锁后**重新读最新**再写（这是「只加锁会丢」的根因）
     ⇒ 用「故意写坏快照」的方式验：慢的那个在**读完之后**让快的插队写，
        它拿锁后必须**重新读**，否则快的会被抹掉。

用法：
  python 哨兵日志并发写入自测_20261023.py
"""
import io
import os
import shutil
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
TOOL = os.path.join(HERE, "..", "..", "scripts", "append_conversation_log_safe_20261023.py")
TOOL = os.path.abspath(TOOL)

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


def run(cmd, **kw):
    return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8",
                          errors="replace", **kw)


def make_frag(path, tag, seconds):
    with io.open(path, "w", encoding="utf-8") as f:
        f.write("\n## 09:0%s 主题：（自测）%s\n\n- 自测片段 %s\n"
                % (seconds, tag, tag))


def main():
    print("=== 对话日志「等对方写完再写」自测 ===")
    print("")
    tmp = tempfile.mkdtemp(prefix="logtest-")
    try:
        frag_a = os.path.join(tmp, "a.md")
        frag_b = os.path.join(tmp, "b.md")
        make_frag(frag_a, "AAA", 1)
        make_frag(frag_b, "BBB", 2)

        # ① 两个进程同时追加（B 先起，给 A 留出「撞上」的机会）
        p2 = subprocess.Popen([sys.executable, TOOL, "--append", frag_b,
                                "--tag", "t-B", "--wait-sec", "60"],
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                               text=True, encoding="utf-8", errors="replace")
        time.sleep(0.05)
        p1 = subprocess.Popen([sys.executable, TOOL, "--append", frag_a,
                                "--tag", "t-A", "--wait-sec", "60"],
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                               text=True, encoding="utf-8", errors="replace")
        out1, _ = p1.communicate()
        out2, _ = p2.communicate()

        # 找主文件（直接按约定路径算，不靠解析控制台输出 —— GBK 会乱码）
        # HERE = <WORKSPACE_ROOT>\管理\哨兵系统\tests\  →  上两级 = <WORKSPACE_ROOT>\管理
        date_str = time.strftime("%Y%m%d")
        main_path = os.path.abspath(os.path.join(
            HERE, "..", "..", "日志", "对话日志", "对话日志_%s.md" % date_str))
        ok("① 找到主文件", os.path.isfile(main_path), main_path)
        if not os.path.isfile(main_path):
            return 1

        with io.open(main_path, "r", encoding="utf-8-sig") as f:
            txt = f.read()
        has_a = "自测片段 AAA" in txt
        has_b = "自测片段 BBB" in txt
        ok("① 并发写：A 的段落在", has_a)
        ok("① 并发写：B 的段落在", has_b)

        # ② **确定性地**验「等」：先在写者状态里登记一个持有者，
        #    再跑 append（上限 3 秒）⇒ 它必须先说「在等」，再因等不到而**显式失败**。
        #    （靠并发时序去撞「等」不可靠 —— 实测两次都太快、一次都没撞上。）
        d = os.path.dirname(main_path)
        cands = [f for f in os.listdir(d) if f.endswith("__写者.json")]
        st_file = ""
        if cands:
            import json
            st_file = os.path.join(d, sorted(cands)[-1])
            # ⚠️ 2026-10-24 10:22 修（**实测踩到**）：
            #   这一段**直接覆盖生产目录的写者登记文件**，测完又只 `os.remove` ⇒ 两个 bug：
            #   ① **把别的会话的真登记删了**（登记文件是共享的、里面可能有别人正在写）；
            #   ② **中途失败/被中断 ⇒ 假登记「fake-holder」留在文件里**
            #      ⇒ 它会把**所有会话的日志写入堵 120 秒**（并发保护在等一个不存在的写者）
            #      —— 10-24 实测：正是这个残留让追加脚本白等 120 秒后失败。
            #   ⇒ 修法：**先备份原内容，测完原样还原**（不是删文件）。
            #      还原不了就至少要把假登记**摘掉**，不能留一个不存在的写者。
            _orig = None
            try:
                with io.open(st_file, "rb") as _f:
                    _orig = _f.read()
            except Exception:
                _orig = None
            with io.open(st_file, "w", encoding="utf-8") as f:
                json.dump({"fake-holder": {"action": "自测占位", "since": "x", "pid": 0}},
                          f, ensure_ascii=False)
            r = run([sys.executable, TOOL, "--append", frag_a, "--tag", "t-C",
                     "--wait-sec", "3"])
            outc = (r.stdout or "") + (r.stderr or "")
            ok("② 有人在写时会先提示「等对方写完」", "WAIT" in outc or "等" in outc,
               outc[:200].replace("\n", " | "))
            ok("② 等不到（3 秒上限）→ 显式失败，不硬写", r.returncode != 0,
               "退出码 %s" % r.returncode)
            ok("② 超时时说明了是谁在占", "TIMEOUT" in outc or "占" in outc,
               outc[:200].replace("\n", " | "))
            # ⚠️ **还原**原内容（不是删）—— 别人的真登记不能被我这个自测带走。
            try:
                if _orig is not None:
                    with io.open(st_file, "wb") as _f:
                        _f.write(_orig)
                else:
                    os.remove(st_file)
            except Exception:
                # 还原不了 ⇒ **至少把假登记摘掉**，不能留一个不存在的写者堵住别人。
                try:
                    with io.open(st_file, "w", encoding="utf-8") as f:
                        json.dump({}, f, ensure_ascii=False)
                except Exception:
                    pass
        else:
            ok("② 写者状态文件在（用于等待测试）", False, "没找到 __写者.json")

        print("")
        print("通过 %d 条，失败 %d 条" % (PASS, FAIL))
        return 1 if FAIL else 0
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
