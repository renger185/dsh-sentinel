# -*- coding: utf-8 -*-
"""G2 修：对话日志截断 · 自测（2026-10-22）

验什么（对着病灶来，不看注释看行为）：
  ① 对话日志**不再被 2 万字截断**（源码层）
  ② 对话日志**单独一档**，不跟别的文档抢额度（源码层 + 行为层）
  ③ 额度不够时**切批、一段都不丢**（源码层：切批逻辑接上了对话日志）
  ④ **其它文档行为不变**（仍受 FILE_CHAR_CAP 限制）
  ⑤ 真跑一次 dry-run，验**对话日志真的进炉了**（行为层，最硬的证据）

用法：
  python 哨兵G2对话日志截断自测_20261022.py
退出码：0 = 全过
"""
import io
import os
import re
import sys
import subprocess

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


def main():
    src = read(AGENT)

    print("== ① 对话日志不再被 2 万字截断 ==")
    # 截断那行的判据必须把 conversation_log 排除掉
    m = re.search(r"if not _is_plog([^:]*):\s*\n\s*raw = raw\[:FILE_CHAR_CAP\]", src)
    ok("找得到那条截断", m is not None)
    if m:
        cond = m.group(1)
        ok("截断条件里排除了 conversation_log（_is_convo）",
           "_is_convo" in cond, "实际条件: %s" % cond.strip())
    ok("有 _is_convo 判定", "_is_convo = _kind ==" in src or "_is_convo =" in src)

    print("\n== ② 对话日志单独一档 ==")
    ok("有 CONVO_SHARE 常量", "CONVO_SHARE" in src)
    ok("有 CONVO_CHAR_CAP 常量", "CONVO_CHAR_CAP" in src)
    ok("分档时把 conversation_log 单独收进 convo_chunks",
       "convo_chunks.append(c)" in src)
    ok("对话日志用独立额度 convo_budget",
       "convo_budget = min(int(MATERIAL_CHAR_CAP * CONVO_SHARE), CONVO_CHAR_CAP)" in src)
    ok("对话日志额度不会把文档额度算成负数（文档至少留 20%）",
       "doc_budget = max(int(MATERIAL_CHAR_CAP * 0.2)," in src)
    ok("总额度已提到 30 万（装得下当天真实原料 29.7 万）",
       re.search(r"MATERIAL_CHAR_CAP = 300000", src) is not None)
    ok("单批仍是 8 千字（提总额度不加大单请求）",
       re.search(r"BATCH_CHAR_CAP = 8000", src) is not None)
    ok("对话日志不跟 docs_p0 抢额度（先单独装）",
       re.search(r"for c in convo_chunks:.*?kept_convo", src, re.S) is not None)

    print("\n== ③ 额度不够时切批、一段都不丢 ==")
    ok("切批逻辑存在（单块超批容量会切段）",
       "同一份材料的后续段" in src)
    ok("对话日志块进了 material（会被切批）",
       re.search(r"material = kept_convo \+ kept_docs \+ sess_parts", src) is not None)
    ok("超额度时不整块丢（超限部分记 dropped、其余照进）",
       "超额度不丢" in src)

    print("\n== ④ 其它文档行为不变 ==")
    ok("项目日志仍走抽骨架（PROJECT_LOG_SUMMARY_CAP）",
       "PROJECT_LOG_SUMMARY_CAP" in src and "_summarize_project_log" in src)
    ok("普通文档仍受 FILE_CHAR_CAP 限制",
       re.search(r"if not _is_plog and not _is_convo:\s*\n\s*raw = raw\[:FILE_CHAR_CAP\]", src) is not None)
    ok("单批仍是 8 千字（没加大单请求，不碰 TPM）",
       re.search(r"BATCH_CHAR_CAP = 8000", src) is not None)

    print("\n== ⑤ 真跑一次 dry-run：对话日志真的进炉了吗 ==")
    # 装料层单独跑（不提炼、不写库、不烧模型）
    code = r'''
import sys, io, json
sys.path.insert(0, r"<WORKSPACE_ROOT>\管理\gbrain-rag")
import dream_agent as da
batches, stat = da.gather_batches("2026-10-22")
# 找对话日志那块在不在 material 里
found = 0
for b in batches:
    if "对话日志" in b:
        found += 1
out = {
  "batches": len(batches),
  "md_files": stat.get("md_files"),
  "chars_total": stat.get("chars_total"),
  "dropped_chars": stat.get("dropped_chars", 0),
  "drop_pct": round(100.0*stat.get("dropped_chars",0)/max(stat.get("chars_total",1),1), 1),
  "chunks_total": stat.get("chunks_total"),
  "batches_with_convo": found,
  "total_batch_chars": sum(len(b) for b in batches),
}
print("###" + json.dumps(out, ensure_ascii=False))
'''
    try:
        r = subprocess.run([PY, "-X", "utf8", "-c", code], capture_output=True,
                           text=True, encoding="utf-8", errors="replace", timeout=300)
        line = ""
        for ln in (r.stdout or "").splitlines():
            if ln.startswith("###"):
                line = ln[3:]
                break
        if not line:
            ok("dry-run 跑通", False, (r.stdout or "")[-300:] + (r.stderr or "")[-200:])
        else:
            import json
            d = json.loads(line)
            print("  实测: " + json.dumps(d, ensure_ascii=False))
            ok("对话日志进了炉（批里有它的内容）", d["batches_with_convo"] > 0, d)
            ok("丢弃率降到 30% 以下", d["drop_pct"] < 30.0, "实际 %.1f%%" % d["drop_pct"])
            ok("总进炉字数明显大于 2 万（不再被单文件截死）",
               d["total_batch_chars"] > 40000, d["total_batch_chars"])
            ok("切出了多批（说明大块被切段而不是丢）", d["batches"] >= 5, d["batches"])
    except Exception as e:
        ok("dry-run 跑通", False, "%s: %s" % (type(e).__name__, e))

    print("\n==== 结果 ====")
    npass = sum(1 for _, okv in RESULTS if okv)
    nfail = len(RESULTS) - npass
    print("通过 %d 条，失败 %d 条" % (npass, nfail))
    return 0 if nfail == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
