# -*- coding: utf-8 -*-
"""哨兵 · 「删会话要摘归属」自测（2026-10-27 18:3x）· Python 版（进自测总闸）

boss 2026-10-27 17:5x 原话：
  「为什么我们在哨兵任务里面删除了历史会话，它现在又回到了左边的窗口工作区的会话栏？
    这个问题之前我们在处理资料库的时候修好了，为什么在哨兵任务里面又出现了」

病根（跟资料库 2026-10-26 那次是**同一个**）：
  DSH 里 `unarchiveSession`（取消归档）的语义是「**取消归档＝放回原来的位置**」，
  工作区的归属一直没动 ⇒ 删完它就回到原来那个工作区的左栏（点开是空的）。
  资料库那次修好了（先 detach 摘归属、再 unarchive），
  但**修复只落在资料库那一个插件文件里** ⇒ 哨兵这个删除接口照犯。

本自测是**契约锁**（mechanism-retirement-protocol 第五步）：
  以后谁把「先摘归属」这一步改没了，本自测当场红。

跑法：python 哨兵删会话摘归属自测_20261027.py
退出码：0 = 全过；1 = 有红的（哪一条红了见输出）
"""
import io
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SENTINEL = os.path.abspath(os.path.join(HERE, ".."))
PLUGIN = os.path.join(SENTINEL, "plugin", "index.js")
LIBRARY = os.path.abspath(os.path.join(SENTINEL, "..", "资料库", "plugin", "index.js"))

PASS = 0
FAILS = []


def ok(name, cond, detail=""):
    global PASS
    if cond:
        PASS += 1
        print("  [OK] %s" % name)
    else:
        FAILS.append(name)
        print("  [红] %s%s" % (name, ("  ← " + detail) if detail else ""))


def read(path):
    with io.open(path, "r", encoding="utf-8") as f:
        return f.read()


def main():
    for s in (sys.stdout, sys.stderr):
        if hasattr(s, "reconfigure"):
            try:
                s.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass

    print("== ① 哨兵删除接口：先摘归属、再取消归档（顺序不能反）==")
    idx = read(PLUGIN)
    start = idx.find("path: '/api/sentinel/own-run-delete'")
    ok("找得到 own-run-delete 端点", start > 0)
    nxt = idx.find("path: '/api/sentinel/", start + 10)
    block = idx[start:nxt if nxt > 0 else start + 20000]
    i_detach = block.find("detachSessionFromWorkspaces(")
    i_unarch = block.find("unarchiveSession(")
    ok("删除流程里有「摘工作区归属」这一步", i_detach >= 0)
    ok("删除流程里有「取消归档」这一步", i_unarch >= 0)
    ok("**摘归属在取消归档之前**（反了就白修）",
       i_detach >= 0 and i_unarch >= 0 and i_detach < i_unarch,
       "detach@%d unarchive@%d" % (i_detach, i_unarch))

    print("\n== ② 资料库那四个病根，哨兵这边也得齐 ==")
    ok("清投影缓存（不清 → 跑到「未分组」变空壳）", "clearSessionProjcache(" in block)
    ok("发移除广播（不发 → 客户端名单还挂着，像「又回来了」）", "notifySessionRemoved(" in block)
    ok("有「幽灵会话清理」端点（清残留）", "/api/sentinel/own-ghost-cleanup" in idx)
    ok("幽灵清理默认只查不改（dryRun）", "const dryRun = payload.dryRun !== false" in idx)
    ok("幽灵判据含「最近 30 分钟还在动的不清」",
       "sessionRecentlyActive(sid, 30 * 60 * 1000)" in idx)

    print("\n== ③ 摘归属那一步真的调了 DSH 的服务层 ==")
    i_fn = idx.find("async function detachSessionFromWorkspaces(")
    ok("有 detachSessionFromWorkspaces 这个函数", i_fn >= 0)
    fn = idx[i_fn:i_fn + 2000]
    ok("它调了 ws.detachSession（走服务层，不手改 workspace.json）", "ws.detachSession(id)" in fn)
    ok("它先看归属再摘（ws.record.sessionIds）", "ws.record.sessionIds" in fn)

    print("\n== ④ 资料库那处修好的，不能被改没了 ==")
    lib = read(LIBRARY)
    ok("资料库仍然保留 detachFromLedger", "async function detachFromLedger(" in lib)
    li_detach = lib.find("await ws.detachSession(id)")
    li_unarch = lib.find("await reg.unarchiveSession(id)")
    ok("资料库也是「先 detach 再 unarchive」",
       li_detach >= 0 and li_unarch >= 0 and li_detach < li_unarch)

    print("\n== ⑤ 巡检里那条防线在不在（空壳会话检查）==")
    patrol = os.path.join(SENTINEL, "哨兵巡检_20261019_1655.py")
    pr = read(patrol)
    ok("巡检有 check_ghost_sessions 这个检查", "def check_ghost_sessions(" in pr)
    ok("巡检把它算进「要不要推企微/返回码非 0」",
       "ghost_n > 0" in pr)
    ok("巡检把它单列进状态文件", '"ghost_sessions"' in pr)

    print("\n== ⑥ 现场残留（只读统计）==")
    ws = os.path.join(os.path.expanduser("~"), ".dsh", "storages", "workspace.json")
    sess = os.path.join(os.path.expanduser("~"), ".dsh", "sessions")
    ghosts = 0
    try:
        with io.open(ws, "r", encoding="utf-8") as f:
            d = json.load(f)
        tbl = ((d.get("tables") or {}).get("workspaces") or {})
        have = set()
        for wsdir in os.listdir(sess):
            p = os.path.join(sess, wsdir)
            if not os.path.isdir(p):
                continue
            for sid in os.listdir(p):
                if os.path.exists(os.path.join(p, sid, "session.v4.jsonl.zstd")):
                    have.add(sid)
        for w in tbl.values():
            for sid in ((w or {}).get("sessionIds") or []):
                if str(sid) not in have:
                    ghosts += 1
    except Exception as e:
        print("   （读账本失败，跳过统计：%s）" % e)
    print("   账本里挂着、但磁盘上文件已不在的会话：%d 条" % ghosts)
    ok("现场没有空壳残留（清干净了）", ghosts == 0, "还剩 %d 条" % ghosts)

    print("\n=== 通过 %d 条 ／ 红 %d 条 ===" % (PASS, len(FAILS)))
    if FAILS:
        for n in FAILS:
            print("  红：%s" % n)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
