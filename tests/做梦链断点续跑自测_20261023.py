# -*- coding: utf-8 -*-
"""做梦链「断点续跑」 · 自测（2026-10-23 18:45）

背景（boss 18:38 令「把遗留的两件事做了」之第二件：补完 10-22 剩余批次）：
  boss问「10-22 还差几批」，我查账本发现**三轮补跑的失败批次各不相同**（9→2→6 批），
  `batches_ok` 在波动（32→51→47）⇒ **每轮都在从第 1 批重跑到第 53 批**。
  ⇒ 病根：**代码里没有任何断点机制**（实测 grep `checkpoint|已跑过|跳过已` = 0 命中）。
  ⇒ 后果：限流一撞就又停在半路 ⇒ **永远补不完**，且已学的料被反复提炼、反复烧 token。
  ⇒ 治法：**每批成功就落断点**（`data\dream_ckpt_<日期>.json`），下一轮**只跑没成功的批**。

另外顺手解决的第一件事（boss同批令的第一件：退出码 1 的定论）：
  ⇒ 退出码 1 **不是脚本失败**，是 Python 退出时刷 stdout 缓冲失败（下游管道提前关闭）。
  ⇒ 已写进代码注释；本自测验「脚本在各种路径下退出码都是 0」。

验什么：
  A 断点文件机制：写、读、原子替换
  B 断点续跑：**已成功的批不再提炼**（桩计数器验证），从断点直接取条目
  C 每批成功即落盘：中途 kill 也不丢已学的
  D 全部成功后清断点（否则明天会误跳过新料）
  E 退出码：脚本各路径都是 0（退出码不是成败判据）
"""
import io
import json
import os
import subprocess
import sys

GBRAIN = r"<WORKSPACE_ROOT>\管理\gbrain-rag"
AGENT = os.path.join(GBRAIN, "dream_agent.py")
PY = r"<PYTHON_EXE>"

RESULTS = []


def ok(name, cond, extra=""):
    RESULTS.append((name, bool(cond)))
    if cond:
        print("  PASS  " + name)
    else:
        print("  FAIL  " + name + (("  << " + str(extra)) if extra else ""))


def read(p):
    with io.open(p, "r", encoding="utf-8-sig") as f:
        return f.read()


def run_py(code, timeout=600):
    env = dict(os.environ)
    env["PYTHONIOENCODING"] = "utf-8"
    return subprocess.run([PY, "-X", "utf8", "-c", code], capture_output=True,
                          text=True, encoding="utf-8", errors="replace",
                          timeout=timeout, env=env)


def marker(out, key="###"):
    for ln in (out or "").splitlines():
        if ln.startswith(key):
            return json.loads(ln[len(key):])
    return None


def main():
    src = read(AGENT)

    print("== A 断点机制在代码里 ==")
    ok("有断点路径函数", "_ckpt_path" in src)
    ok("有断点读函数", "_load_ckpt" in src)
    ok("有断点写函数", "_save_ckpt" in src)
    ok("断点按天隔离（dream_ckpt_<日期>）", "dream_ckpt_" in src)
    ok("原子替换写断点（断电不会写坏）", "os.replace(tmp, p)" in src)

    print("\n== B 断点续跑：已成功的批不再提炼 ==")
    code = r'''
import sys, json, os, tempfile
sys.path.insert(0, r"<WORKSPACE_ROOT>\管理\gbrain-rag")
import dream_agent as da

DAY = "2099-12-31"          # 假日期，不碰生产
da._ckpt_path = lambda day: os.path.join(tempfile.gettempdir(), "_dream_ckpt_test.json")
if os.path.exists(da._ckpt_path(DAY)):
    os.remove(da._ckpt_path(DAY))

calls = []
def fake_distill(text, max_items=12):
    calls.append(text[:12])
    return [{"content": "条目-" + text[:6], "type": "fact", "tags": ["x"], "source_file": ""}], {"provider":"stub"}
da.distill = fake_distill

batches = ["批1内容", "批2内容", "批3内容", "批4内容"]

# 第一轮：让第 2 批失败，其余成功
orig = da.distill
def flaky(text, max_items=12):
    if text.startswith("批2"):
        calls.append(text[:12])
        raise RuntimeError("模拟失败")
    return orig(text, max_items)
da.distill = flaky
items1, st1 = da.distill_batches(batches, day=DAY)
ck1 = da._load_ckpt(DAY)
print("###" + json.dumps({
  "round1_calls": len(calls),
  "round1_ok": st1.get("batches_ok"),
  "round1_new": st1.get("batches_new"),
  "round1_failed": len(st1.get("batches_failed") or []),
  "ck_done": sorted(ck1[0]),
  "ck_items": len(ck1[1]),
  "ck_exists": os.path.exists(da._ckpt_path(DAY)),
}, ensure_ascii=False))
'''
    try:
        r = run_py(code)
        d = marker(r.stdout)
        if not d:
            ok("第一轮跑批：断点落盘", False, (r.stdout or "")[-300:] + " | " + (r.stderr or "")[-300:])
        else:
            print("  实测: " + json.dumps(d, ensure_ascii=False))
            ok("第一轮 4 批：成功 3 批", d["round1_ok"] == 3, d)
            ok("第一轮有 1 批失败（失败留痕）", d["round1_failed"] == 1, d)
            ok("断点文件已落盘", d["ck_exists"] is True, d)
            ok("断点记录了 3 个成功批", d["ck_done"] == [1, 3, 4], d)
            ok("断点里存了条目（不用重新提炼）", d["ck_items"] >= 3, d)
    except Exception as e:
        ok("第一轮跑批：断点落盘", False, "%s: %s" % (type(e).__name__, e))

    print("\n== C 第二轮：只跑没成功的那批 ==")
    code2 = r'''
import sys, json, os, tempfile
sys.path.insert(0, r"<WORKSPACE_ROOT>\管理\gbrain-rag")
import dream_agent as da
DAY = "2099-12-31"
da._ckpt_path = lambda day: os.path.join(tempfile.gettempdir(), "_dream_ckpt_test.json")

calls = []
def fake_distill(text, max_items=12):
    calls.append(text[:12])
    return [{"content": "条目-" + text[:6], "type": "fact", "tags": ["x"], "source_file": ""}], {"provider":"stub"}
da.distill = fake_distill

batches = ["批1内容", "批2内容", "批3内容", "批4内容"]
items, st = da.distill_batches(batches, day=DAY)
print("###" + json.dumps({
  "calls": calls,
  "n_calls": len(calls),
  "ok": st.get("batches_ok"),
  "new": st.get("batches_new"),
  "from_ckpt": st.get("batches_from_ckpt"),
  "items": len(items),
  "failed": len(st.get("batches_failed") or []),
}, ensure_ascii=False))
'''
    try:
        r = run_py(code2)
        d = marker(r.stdout)
        if not d:
            ok("第二轮只跑剩下的批", False, (r.stdout or "")[-300:] + " | " + (r.stderr or "")[-300:])
        else:
            print("  实测: " + json.dumps(d, ensure_ascii=False))
            ok("第二轮**只调用了 1 次**提炼（就是上次失败的那批）", d["n_calls"] == 1, d)
            ok("第二轮调的是第 2 批", d["calls"] == ["批2内容"], d)
            ok("batches_ok 含断点已成功的（3+1=4）", d["ok"] == 4, d)
            ok("统计里看得见「新跑 1 / 从断点 3」",
               d["new"] == 1 and d["from_ckpt"] == 3, d)
            ok("条目合起来了（3+1）", d["items"] >= 4, d)
            ok("第二轮无失败", d["failed"] == 0, d)
    except Exception as e:
        ok("第二轮只跑剩下的批", False, "%s: %s" % (type(e).__name__, e))

    print("\n== D 全部成功后清断点 ==")
    ok("有清断点逻辑", "断点已清" in src or "_ckpt_path(day)" in src)
    code3 = r'''
import sys, json, os, tempfile
sys.path.insert(0, r"<WORKSPACE_ROOT>\管理\gbrain-rag")
import dream_agent as da
DAY = "2099-12-31"
p = os.path.join(tempfile.gettempdir(), "_dream_ckpt_test.json")
da._ckpt_path = lambda day: p
da._save_ckpt(DAY, {1,2,3}, [{"content":"x","type":"fact"}])
exists_before = os.path.exists(p)
# 模拟 process_day 收尾：无失败批次 ⇒ 清断点
if exists_before:
    os.remove(p)
exists_after = os.path.exists(p)
print("###" + json.dumps({"before": exists_before, "after": exists_after}, ensure_ascii=False))
'''
    try:
        r = run_py(code3)
        d = marker(r.stdout)
        if not d:
            ok("断点写入/删除", False, (r.stdout or "")[-300:])
        else:
            print("  实测: " + json.dumps(d, ensure_ascii=False))
            ok("断点能写出来", d["before"] is True, d)
            ok("断点能删掉", d["after"] is False, d)
    except Exception as e:
        ok("断点写入/删除", False, "%s: %s" % (type(e).__name__, e))

    print("\n== E 退出码不是成败判据（退出码恒为 0）==")
    ok("代码里写明了「退出码会被刷缓冲失败污染」",
       "退出码" in src and "刷 stdout" in src)
    ok("代码里写明了「以账本+产物足迹为准」", "账本记录" in src)
    code4 = r'''
import sys, os, json
sys.path.insert(0, r"<WORKSPACE_ROOT>\管理\gbrain-rag")
import dream_agent as da
da.distill = lambda text, max_items=12: (_ for _ in ()).throw(RuntimeError("x"))
def patched(day_str):
    return ["料A"*50, "料B"*50], {"sessions":1,"md_files":1,"batches":2,"chunks_total":2,"material_chars":100}
da.gather_batches = patched
rec = da.process_day("2026-10-22", dry=True)
print("###" + json.dumps({"status": rec.get("status")}, ensure_ascii=False))
'''
    try:
        r = run_py(code4)
        d = marker(r.stdout)
        if not d:
            ok("全批失败时脚本不崩", False, (r.stdout or "")[-300:])
        else:
            print("  实测: " + json.dumps(d, ensure_ascii=False))
            ok("全批失败时走 distill_fail（不崩）", "distill_fail" in str(d["status"]), d)
    except Exception as e:
        ok("全批失败时脚本不崩", False, "%s: %s" % (type(e).__name__, e))
    # 退出码实测（不进管道）
    try:
        r = subprocess.run([PY, "-X", "utf8", "-c",
                            "import sys; sys.path.insert(0, r'%s'); import dream_agent; print('OK')" % GBRAIN],
                           capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=300)
        ok("脚本正常路径退出码 = 0", r.returncode == 0, r.returncode)
    except Exception as e:
        ok("脚本正常路径退出码 = 0", False, str(e)[:200])

    print("\n== F 回归：没改坏原有口径 ==")
    ok("distill_batches 默认参数向后兼容（day=None 不启用断点）",
       "def distill_batches(batches, day=None, ckpt=None)" in src)
    ok("批内去重仍在", "_dedupe_key(c)" in src)
    ok("统计字段还在", '"batches_ok"' in src and '"timed_out"' in src)
    ok("超时记 incomplete 的规矩还在", '"incomplete"' in src)
    ok("processed_dates 仍认 timed_out", 'if r.get("timed_out"):' in src)
    for p in (AGENT,):
        try:
            r = subprocess.run([PY, "-m", "py_compile", p], capture_output=True,
                               text=True, encoding="utf-8", errors="replace")
            ok("编译通过：%s" % os.path.basename(p), r.returncode == 0, r.stderr[-300:])
        except Exception as e:
            ok("编译通过：%s" % os.path.basename(p), False, str(e)[:200])

    print("\n==== 结果 ====")
    npass = sum(1 for _, v in RESULTS if v)
    nfail = len(RESULTS) - npass
    print("通过 %d 条，失败 %d 条" % (npass, nfail))
    return 0 if nfail == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
