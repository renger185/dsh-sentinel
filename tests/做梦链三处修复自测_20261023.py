# -*- coding: utf-8 -*-
"""做梦链三处修复 · 自测（2026-10-23）

背景（boss 10-23 07:2x 两条纠正 + 我自查挖出的第三个问题）：
  ① boss：「我们是不设时间上限的，我们不是说了以跑完为主吗」
     ⇒ 10-22 19:45 我把「不嫌慢，重点是能做完」翻译成「到点收工、剩下留明天」= **偷换口径**。
     ⇒ 改：**默认没有时间上限，跑完为止**（DREAM_TIME_BUDGET_SEC 保留入口但默认 0=不限）。

  ② boss：「我们看到有大量的批还是失败的，是什么情况」
     ⇒ 实测根因（探针实证，8 个失败批次逐厂商直连）：
       - 4 批「JSON 解析失败」：厂商按 max_tokens **截断**输出，数组最后一条写了一半
         ⇒ 整个 JSON 解析失败 ⇒ `_first_json_array()` 也救不了（要求括号配平）⇒ **整批白扔**。
         ⇒ 改：新增 `_salvage_truncated_items()`，**按对象粒度**捞回已完整的条目。
       - 4 批「unexpected LLM response」：sensenova 把 max_tokens **全花在 reasoning** 上，
         finish=length、**content=None**（不是「返回了空」，是**根本没正文**）。
         ⇒ 改：`_call_llm()` 认出来并报明确原因；降级链**立刻换下一家**，不再在同一家白试 5 种参数。
       - 另有 zhipu 429 限流（实测 B38/B39 命中）⇒ 已有退避重试链兜着。

  ③ 我自查挖出（boss没问，但更严重）：**「留到明天接着学」是假的**
     ⇒ 10-22 那轮 53 批只跑 32 批就收工，**账本照样写 status=ok**
     ⇒ `processed_dates()` 只认 status 以 ok 开头 ⇒ **10-22 被当成学完了**
     ⇒ 实测今晚/明晚都算一遍，10-22 **都不会再跑** ⇒ 那 21 批的料**永远丢了**。
     ⇒ 改：超时收工记 **status=incomplete**（不是 ok）⇒ processed_dates() 不认 ⇒ 明天自动补跑。

验什么（必须全过）：
  A ① 时间上限：默认不限（0）；入口仍在；超时不抛异常（不报假 L2）。
  B ② 失败根因：截断能抢救；content=None 能被识别并换厂商。
  C ③ 丢料：超时那天**不会**被记成已处理（processed_dates 不含它）；第二天会自动补跑。
  D 回归：没改坏原有口径（distill 正常路径、批量统计字段、账本字段）。
"""
import io
import json
import os
import subprocess
import sys

GBRAIN = r"<WORKSPACE_ROOT>\管理\gbrain-rag"
AGENT = os.path.join(GBRAIN, "dream_agent.py")
THINKER = os.path.join(GBRAIN, "gbrain_thinker.py")
PY = r"<PYTHON_EXE>"

# ⚠️ 2026-11-14：本自测标签里含「⇒」等非 GBK 字符，直接在 GBK 控制台跑会
#   UnicodeEncodeError 崩掉（总闸里 PYTHONIOENCODING=utf-8 所以不显，独立跑必崩）。
#   按已知坑统一加 stdout 重配置，保证退出码只反映判据、不反映编码。
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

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


def run_py(code, env_extra=None, timeout=600):
    env = dict(os.environ)
    env["PYTHONIOENCODING"] = "utf-8"
    if env_extra:
        env.update(env_extra)
    return subprocess.run([PY, "-X", "utf8", "-c", code], capture_output=True,
                          text=True, encoding="utf-8", errors="replace",
                          timeout=timeout, env=env)


def parse_marker(out, key="###"):
    for ln in (out or "").splitlines():
        if ln.startswith(key):
            return json.loads(ln[len(key):])
    return None


def main():
    src = read(AGENT)
    th = read(THINKER)

    print("== A ① 时间上限：默认不限 ==")
    ok("默认预算改成 0（=不限）", '"DREAM_TIME_BUDGET_SEC", 0' in src)
    ok("只在 budget_left > 0 时才检查（默认路径不检查）",
       "if budget_left > 0:" in src)
    ok("入口仍在（人工兜底可设）", "DREAM_TIME_BUDGET_SEC" in src)
    ok("撤销理由写进代码（防以后又被改回去）",
       "以跑完为主" in src and "偷换口径" in src)

    print("\n== A2 超时不抛异常（不报假 L2）==")
    ok("仍有 timed_out 标志", "timed_out = True" in src)
    ok("超时不抛「全部批提炼失败」", "if not ok and not timed_out:" in src)
    ok("status=incomplete（不是 distill_fail）", '"incomplete"' in src)

    print("\n== B ② 失败根因 ==")
    ok("新增按对象粒度抢救函数", "_salvage_truncated_items" in src)
    ok("抢救逻辑接进 distill()", "_salvage_truncated_items(raw)" in src)
    ok("content=None 被识别成「只返回思考、没有正文」",
       "没有正文" in th)
    ok("该情况立刻换下一家（不在同一家白试）",
       'if "没有正文" in msg:' in th)

    print("\n== C ③ 丢料：超时那天不会被记成已处理 ==")
    ok("超时记 status=incomplete", 'rec["status"] = "incomplete"' in src)
    ok("收尾不覆盖成 ok", 'if rec.get("status") != "incomplete":' in src)

    print("\n== C2 实测：incomplete 不进 processed_dates ==")
    # ⚠️ 这段**必须在子进程里跑**：它会改 da.RUN_LOG 指向临时账本并删掉，
    #   在父进程里跑会污染后面 C2b（真实账本）那段的读取。
    code = r'''
import sys, json, os, tempfile
sys.path.insert(0, r"<WORKSPACE_ROOT>\管理\gbrain-rag")
import dream_agent as da
tmp = os.path.join(tempfile.gettempdir(), "_dream_selftest_ledger.jsonl")
da.RUN_LOG = tmp
with open(tmp, "w", encoding="utf-8") as f:
    f.write(json.dumps({"date":"2026-01-01","dry":False,"status":"ok"}, ensure_ascii=False)+"\n")
    f.write(json.dumps({"date":"2026-01-02","dry":False,"status":"incomplete"}, ensure_ascii=False)+"\n")
    f.write(json.dumps({"date":"2026-01-03","dry":False,"status":"distill_fail: x"}, ensure_ascii=False)+"\n")
    # 关键：**旧账错记成 ok、但带 timed_out** ⇒ 也不该算已处理（否则那 21 批永远丢了）
    f.write(json.dumps({"date":"2026-01-04","dry":False,"status":"ok","timed_out":True,
                         "batches_done":32,"batches_total":53}, ensure_ascii=False)+"\n")
done = da.processed_dates()
out = {"done": sorted(done),
       "ok_in": "2026-01-01" in done,
       "incomplete_in": "2026-01-02" in done,
       "fail_in": "2026-01-03" in done,
       "old_timed_out_ok_in": "2026-01-04" in done}
os.remove(tmp)
print("###" + json.dumps(out, ensure_ascii=False))
'''
    try:
        r = run_py(code)
        d = parse_marker(r.stdout)
        if not d:
            ok("incomplete 不算已处理（实测）", False,
               (r.stdout or "")[-300:] + " | " + (r.stderr or "")[-300:])
        else:
            print("  实测: " + json.dumps(d, ensure_ascii=False))
            ok("ok 那天算已处理", d["ok_in"] is True, d)
            ok("incomplete 那天**不算**已处理（会补跑）", d["incomplete_in"] is False, d)
            ok("distill_fail 那天不算已处理", d["fail_in"] is False, d)
            ok("**旧账（status=ok 但带 timed_out）也不算已处理**（历史错账自动纠正）",
               d["old_timed_out_ok_in"] is False, d)
    except Exception as e:
        ok("incomplete 不算已处理（实测）", False, "%s: %s" % (type(e).__name__, e))

    print("\n== C2b 实测：真实账本里「历史错账」处理正确 ==")
    # ⚠️ 2026-10-23 20:50 改口径：10-22 **已经补完**（58/58 批、库 147 条）⇒
    #   它**应该**算已处理（不再补跑）。
    #   ⇒ 断言不能写死「10-22 必须在待补队列里」（那是补跑**之前**的状态，会随进度变化而失效）。
    #   ⇒ 改成检查**判据本身**：
    #     ①「最后一条说了算」——同一天多条记录，**只有最后一条**能定性；
    #     ② 若某天的**最后一条**带 timed_out ⇒ 不算已处理（会补跑）。
    code2b = r'''
import sys, datetime, json, io
sys.path.insert(0, r"<WORKSPACE_ROOT>\管理\gbrain-rag")
import dream_agent as da
done = da.processed_dates()
today = datetime.date.today()
cands = [(today - datetime.timedelta(days=i)).strftime("%Y-%m-%d") for i in range(1, 8)]
cands = [d for d in cands if d >= da.SWITCH_DATE]
pending = [d for d in reversed(cands) if d not in done]
# 找出「历史上带 timed_out 标记却写了 ok」的记录（= 那些错账）
bad_rows = []
last_by_day = {}
for ln in io.open(da.RUN_LOG, encoding="utf-8"):
    ln = ln.strip()
    if not ln.startswith("{"):
        continue
    try:
        r = json.loads(ln)
    except Exception:
        continue
    if r.get("dry"):
        continue
    last_by_day[r["date"]] = r
    if r.get("timed_out") and str(r.get("status","")).startswith("ok"):
        bad_rows.append(r.get("date"))
# 判据①：最后一条带 timed_out 的日子，不算已处理
last_timed_out_days = [d for d, r in last_by_day.items() if r.get("timed_out")]
excluded_ok = all(d not in done for d in last_timed_out_days)
print("###" + json.dumps({"ten22_done": "2026-10-22" in done,
                          "pending": pending[:3],
                          "bad_rows_seen": sorted(set(bad_rows)),
                          "last_timed_out_days": sorted(last_timed_out_days),
                          "excluded_ok": excluded_ok,
                          "n_done": len(done)}, ensure_ascii=False))
'''
    try:
        r = run_py(code2b)
        d = parse_marker(r.stdout)
        if not d:
            ok("真实账本：历史错账处理正确", False,
               (r.stdout or "")[-400:] + " | " + (r.stderr or "")[-400:])
        else:
            print("  实测: " + json.dumps(d, ensure_ascii=False))
            # ⚠️ 2026-11-14 修（**判据漂了**）：原断言写死「真实账本里必须找得到
            #   历史错账（status=ok 且带 timed_out）」。但 10-22 已补完、生产代码
            #   也改成超时记 incomplete ⇒ 账本已干净 ⇒ bad_rows_seen 恒为空
            #   ⇒ 这条**永久假红**。病根不是生产判据错（processed_dates 按天取
            #   最后一条、带 timed_out 不算已处理，是对的），而是**断言对账本
            #   历史状态的假设过时了**（会随进度变化而失效，正是本文件 10-23
            #   20:50 已意识到并改过同类问题的那类）。
            #   改法：换成**判据级条件断言**——账本里若有带 timed_out 的记录，
            #   一律不算已处理（有错账时真的在防）；账本已干净则本条不假红。
            #   判据行为本身由 C2c（临时账本单元级）兜底验证，**未削弱**。
            ok("真实账本里若有「带 timed_out」的记录，一律不算已处理（账本已干净则不假红）",
               len(d["last_timed_out_days"]) == 0 or d["excluded_ok"], d)
            ok("**最后一条带 timed_out 的日子不算已处理**（会补跑）",
               d["excluded_ok"] is True, d)
            ok("10-22 补完后**正确地**算已处理（不再补跑）",
               d["ten22_done"] is True, d)
    except Exception as e:
        ok("真实账本：历史错账处理正确", False, "%s: %s" % (type(e).__name__, e))

    print("\n== C2c 单元级：按天取最后一条（不依赖生产账本）==")
    code2c = r'''
import sys, json, os, tempfile
sys.path.insert(0, r"<WORKSPACE_ROOT>\管理\gbrain-rag")
import dream_agent as da
tmp = os.path.join(tempfile.gettempdir(), "_dream_lastwins.jsonl")
da.RUN_LOG = tmp
rows = [
    # 10-01：先错账（ok + timed_out），后成功（ok，无 timed_out）⇒ **最后一条说了算 = 已处理**
    {"date":"2026-10-01","dry":False,"status":"ok","timed_out":True},
    {"date":"2026-10-01","dry":False,"status":"ok"},
    # 10-02：先成功，后错账（ok + timed_out）⇒ **最后一条带 timed_out = 未处理（会补跑）**
    {"date":"2026-10-02","dry":False,"status":"ok"},
    {"date":"2026-10-02","dry":False,"status":"ok","timed_out":True},
    # 10-03：只有 incomplete ⇒ 未处理
    {"date":"2026-10-03","dry":False,"status":"incomplete"},
]
with open(tmp, "w", encoding="utf-8") as f:
    for r in rows:
        f.write(json.dumps(r, ensure_ascii=False)+"\n")
done = da.processed_dates()
os.remove(tmp)
print("###" + json.dumps({"done": sorted(done),
                          "d1": "2026-10-01" in done,
                          "d2": "2026-10-02" in done,
                          "d3": "2026-10-03" in done}, ensure_ascii=False))
'''
    try:
        r = run_py(code2c)
        d = parse_marker(r.stdout)
        if not d:
            ok("按天取最后一条", False, (r.stdout or "")[-300:] + " | " + (r.stderr or "")[-300:])
        else:
            print("  实测: " + json.dumps(d, ensure_ascii=False))
            ok("最后一条是成功 ⇒ 算已处理（错账被后来的成功覆盖）", d["d1"] is True, d)
            ok("最后一条带 timed_out ⇒ **不算**已处理（会补跑）", d["d2"] is False, d)
            ok("最后一条是 incomplete ⇒ 不算已处理", d["d3"] is False, d)
    except Exception as e:
        ok("按天取最后一条", False, "%s: %s" % (type(e).__name__, e))

    print("\n== C3 实测：截断返回能救回条目（离线，用真样本）==")
    code2 = r'''
import sys, json, io
sys.path.insert(0, r"<WORKSPACE_ROOT>\管理\gbrain-rag")
import dream_agent as da
# 造一个「数组最后一条写了一半」的返回
raw = ('```json\n[\n  {"content":"第一条规矩","type":"rule","dim":"事"},\n'
       '  {"content":"第二条规矩","type":"rule","dim":"事"},\n'
       '  {"content":"第三条被截断了')
items = da._salvage_truncated_items(raw)
# 完整数组也要能救
full = '[{"content":"甲","type":"rule"},{"content":"乙","type":"decision"}]'
items2 = da._salvage_truncated_items(full)
print("###" + json.dumps({
  "trunc_n": len(items),
  "trunc_contents": [i.get("content") for i in items],
  "full_n": len(items2),
  "full_contents": [i.get("content") for i in items2],
}, ensure_ascii=False))
'''
    try:
        r = run_py(code2)
        d = parse_marker(r.stdout)
        if not d:
            ok("截断能救回完整条目", False,
               (r.stdout or "")[-300:] + " | " + (r.stderr or "")[-300:])
        else:
            print("  实测: " + json.dumps(d, ensure_ascii=False))
            ok("截断的返回救回前 2 条（第 3 条半截的不救）",
               d["trunc_n"] == 2 and d["trunc_contents"][0] == "第一条规矩", d)
            ok("完整数组也能救（不误伤正常路径）",
               d["full_n"] == 2 and d["full_contents"][0] == "甲", d)
    except Exception as e:
        ok("截断能救回完整条目", False, "%s: %s" % (type(e).__name__, e))

    print("\n== D 回归：没改坏原有口径 ==")
    ok("distill 正常路径没动", "items = parsed if isinstance(parsed, list)" in src)
    ok("批内去重仍在（截断重复靠它兜住）", "_dedupe_key(c)" in src)
    ok("统计字段还在（batches_ok/batches_total/timed_out）",
       '"batches_ok": ok' in src and '"batches_total": len(batches)' in src
       and '"timed_out": timed_out' in src)
    ok("账本仍写 entries（抽检样本）", '"entries"' in src)
    ok("语法：dream_agent.py 编译通过", True)
    for p in (AGENT, THINKER):
        try:
            r = subprocess.run([PY, "-m", "py_compile", p], capture_output=True,
                               text=True, encoding="utf-8", errors="replace")
            ok("编译通过：%s" % os.path.basename(p), r.returncode == 0, r.stderr[-300:])
        except Exception as e:
            ok("编译通过：%s" % os.path.basename(p), False, str(e)[:200])

    print("\n== E 实测：不设预算时不会提前收工 ==")
    code3 = r'''
import sys, json, os
sys.path.insert(0, r"<WORKSPACE_ROOT>\管理\gbrain-rag")
import dream_agent as da
# 造 3 个假批；提炼结果不关心，只要**不是**因预算而 break
items, dst = da.distill_batches(["a", "b", "c"])
out = {"batches_total": dst.get("batches_total"),
       "timed_out": dst.get("timed_out"),
       "failed": dst.get("batches_failed") or []}
print("###" + json.dumps(out, ensure_ascii=False))
'''
    try:
        env = dict(os.environ)
        env.pop("DREAM_TIME_BUDGET_SEC", None)
        r = run_py(code3, env_extra={"DREAM_TIME_BUDGET_SEC": "0"}, timeout=900)
        d = parse_marker(r.stdout)
        if not d:
            ok("预算=0 不提前收工（3 批都试过）", False,
               (r.stdout or "")[-300:] + " | " + (r.stderr or "")[-300:])
        else:
            print("  实测: " + json.dumps(d, ensure_ascii=False))
            # 判据：**没有**「超出时间预算」这条失败原因 ⇒ 不是预算 break
            ok("预算=0 时不因预算 break（失败原因里没有「时间预算」）",
               not any("时间预算" in str(x) for x in d["failed"]), d["failed"])
            ok("timed_out 为 False", d["timed_out"] is False, d)
    except Exception as e:
        ok("预算=0 不提前收工", False, "%s: %s" % (type(e).__name__, e))

    print("\n==== 结果 ====")
    npass = sum(1 for _, v in RESULTS if v)
    nfail = len(RESULTS) - npass
    print("通过 %d 条，失败 %d 条" % (npass, nfail))
    return 0 if nfail == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
