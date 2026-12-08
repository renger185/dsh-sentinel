# -*- coding: utf-8 -*-
"""哨兵 · 自测总闸（2026-10-25 建）

为什么要有这个（boss 15:3x 问的「下次还会有同样的问题吗」）：
  修完假红，根因层已经堵住了（判据改了、账也清了）。
  **但真正让假红能复发、而且能复发很多次的，是另一个洞**：
  `哨兵系统\tests\` 下有 **73 个自测**，可是——

    ⚠️ **没有任何一处会自动跑它们**。
    ⇒ 每次改判据、改口径、改插件，都是「人记得手动跑」才跑得到。
    ⇒ 实测证据（今天 15:2x 亲手撞到）：
       · `哨兵坏模型不染红任务灯自测_20261023.py` 的断言⑤ **一直是红的**
         （10-24 那次按boss口径重写巡检那段后旧正则失效、自测没回跑），
         **红了一个多月没人发现**。
       · `哨兵模型坏了必须推送自测_20261023.py` 同理，
         10-24 12:20 那次口径重构后旧断言就失效了，**本轮才第一次回跑**。
    ⇒ 这就是「代码改了、判据漂了、没人验」的**复发通道**。

这个脚本做什么：
  · 把 tests 目录下**该跑的判据类自测**跑一遍；
  · 汇总通过/失败，**退出码非 0 = 有红**（可以当闸门用）；
  · **只读**：自测本身不许改生产文件（自测里的假数据都在临时目录）。

⚠️ 口径（为什么不是「跑全部 73 个」）：
  · 73 个里有相当一部分是**界面渲染核对类**（要起浏览器/截图）、
    **一次性排查探针类**、**已归档留档类**（`.bak_` 后缀）——
    全量跑会又慢又不稳，还会被留档文件干扰。
  · ⇒ 这里跑的是**「判据类」白名单**：只跑那些**只验逻辑、不碰界面**的，
    且**每个都必须能在无人值守下退出码明确**。
  · 白名单是**显式列表**（不靠文件名猜）⇒ 新加的自测不会被自动算进去，
    **要进白名单得人明确点头**（避免"新加一个自测自己把自己当成红的"）。

用法：
  python 哨兵自测总闸_20261025.py            # 人读报告
  python 哨兵自测总闸_20261025.py --quiet    # 只出总结

退出码：
  0 = 白名单里的自测全过
  1 = 有红的（哪几个红了见输出）
  2 = 工具自己出问题
"""
import io
import json
import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
TESTS_DIR = HERE
PY312 = r"<PYTHON_EXE>"
# ⚠️ 2026-11-22 加：Node（跑 .mjs 类自测）。找不到就用系统 PATH 里的 node。
NODE = "node"

# ⚠️ 判据类自测白名单（**显式列表**，不靠文件名猜）。
#   收录标准：①只验逻辑、不碰界面 ②无人值守能跑 ③退出码明确 ④验的是**生产判据**
#   （改了判据就必须跟着改这个白名单对应的生产代码）。
#   ⚠️ 新加的自测**不自动进白名单**——要进得人明确点头。
WHITELIST = [
    ("哨兵原生任务残留假红自测_20261025.py", "2026-10-25 假红根因：已完成残留不算故障"),
    ("哨兵巡检漏跑判据自测_20261022.py", "到点没跑的判据（交易日/节假模式）"),
    ("哨兵紫点判据自测_20261024.py", "5 个备用全坏才闪紫点"),
    ("哨兵双启用闸门自测_20261023.py", "同一活两边都启用"),
    ("哨兵模型坏了必须推送自测_20261023.py", "模型坏了必须推送"),
    ("哨兵坏模型不染红任务灯自测_20261023.py", "坏模型不染任务系统灯"),
    ("哨兵误报红图标判据自测_20261024.py", "该跑没跑不误报红"),
    ("哨兵指定某一天自测_20261024.py", "指定某一天的日期模式"),
    ("哨兵没跑完不进历史完成自测_20261023.py", "没干成的不能算干成"),
    ("哨兵历史完成页两处修复自测_20261023.py", "历史完成页两处修复"),
    ("调度巡检触发型漏判修复自测_20261023.py", "触发型任务的漏判"),
    ("哨兵日志并发写入自测_20261023.py", "日志并发写不丢内容"),
    ("哨兵对话日志分流自测_20261023.py", "对话日志按项目分流"),
    ("哨兵删会话摘归属自测_20261027.py", "删会话要摘工作区归属（先 detach 再 unarchive）+ 空壳会话防线"),
    ("哨兵判最终成果自测_20261028.py", "判最终成果：产物足迹优先（模型哑不染红）+ 库内证据 + 通配符"),
    ("哨兵做梦时间预算自测_20261022.py", "做梦链时间预算"),
    ("做梦链三处修复自测_20261023.py", "做梦链三处修复"),
    ("做梦链断点续跑自测_20261023.py", "做梦链断点续跑"),
    # ⚠️ 2026-10-30 加（boss拍板 A·修重复投递）：补跑对账闸
    #   ——「派发记账」与「跑成记账」拆成两个字段 + 补跑前先对账（10-29 实测 4 组重复）
    ("哨兵补跑对账自测_20261030.py", "补跑对账闸：派发记账 vs 跑成记账 + 补跑前对账（防重复投递）"),
    # ⚠️ 2026-11-07 加（boss报「仅交易日任务下次运行显示成周六」）：
    #   ownNextRun 的 daily/range 分支只做 +1 天，从没看过 mode==='trade'
    #   ⇒ 面板显示 11/08 周六，实际要等 11/09 周一才跑。
    ("哨兵交易日下次运行自测_20261107.py", "仅交易日任务的下次运行要落在交易日上（周六→周一）"),
    # ⚠️ 2026-11-07 加（boss 11-07 交办「哨兵接一次性事项」）：
    #   「指定某一天」这一档 10-24 补上了，但**三处只补了两处** ⇒ 11-07 查实 4 个真缺陷
    #   ① 未来日期的任务天天进 due 队列（空转）
    #   ② 下次运行显示成「明天」（boss以为它天天跑）
    #   ③ 日型说明写「每天」
    #   ④ 两条补跑路径绕过守卫 ⇒ 天天真派发（**实锤：11-07 19:38 误派发跑过一次**）
    #   本自测守住这四处（行为层用 node 抽生产源码跑 + 接线层查位置 + 4 条变异测试）。
    ("哨兵指定某一天派发守卫自测_20261107.py", "指定某一天的派发守卫：只在那一天派发 + 显示目标日期 + 补跑路径不绕过"),
    # ⚠️ 2026-11-08 加（boss 10:38 报「哨兵任务界面打不开，读取失败：Assignment to constant variable.」）：
    #   ownNextRun 的 daily 分支把 d 声明成 const，却又写 `d = nextTradeDay(d)` 重新赋值
    #   ⇒ 运行期抛 TypeError ⇒ /api/sentinel/own-tasks 整个 500 ⇒ 哨兵任务页打不开。
    #   ⛔ 为什么必须再加这一条（原来那条 11-07 的自测**是绿的，但它抓不到这个错**）：
    #     11-07 那条只做**源码文字匹配**（「daily 分支接上了 nextTradeDay」），
    #     **从来没真跑过 mode='trade' 那一档** ⇒ 运行期才会炸的错它一条都抓不住。
    #   本条用 node 把生产源码里的函数**原样抽出来真跑**（专门跑 trade 档 + 全档位扫描），
    #   并带变异测试（把 let d 改回 const d ⇒ 必须变红，且红在「Assignment to constant variable」上）。
    ("哨兵交易日下次运行真跑自测_20261108.py", "仅交易日档真跑：trade 档不许抛异常（11-08 那个 const 重赋值就是这么漏网的）"),
    # ⚠️ 2026-11-30 加（boss报「哨兵里重复任务越来越多、测试任务天天跑」）：
    #   根因两个——
    #   ① onceAlreadyRan 判据是「今天跑过就停」⇒ 昨天跑过的一次性任务天天重新派发
    #   ② modeOf 缺失/不认识的 mode 兜底成 daily ⇒ 没选频次的任务被默认成每天
    #   修法三处：once 判据改成「跑过一天就永不再跑」、modeOf 兜底改 once、
    #   建任务入口强制显式选 mode（没选拒收）。前端表单同步去掉默认值。
    #   本自测守住这三处（行为层 node 抽生产源码跑 27 条 + 接线层查守卫位置 + 4 条变异测试）。
    ("哨兵一次性任务不重跑自测_20261130.py", "一次性任务不重跑：跑过一天就永不再派发 + 建任务必须显式选频次 + 没选拒收"),
    # ⚠️ 2026-11-22 加（boss 11-21/11-22 要「每个任务推不同机器人通道」）：
    #   这两条**以前只能靠人手动跑** ⇒ 改了推送链路的判据没人拦
    #   （11-21 那次就是自测有假阳性、复核查出 4 个阻断级才发现）。
    #   ⇒ 放进**自动闸**，让每次改推送链路都自动跑一遍。
    #   推送通道那条验的是生产判据：通道表读写（去重/回滚/空草稿闸）、任务字段全链路、
    #   推送不假绿、脱敏粒度、**手动跑与产物齐两条路必须会推**（源码级回归钉子）。
]
# ⚠️⚠️ 2026-11-22 加：**Node 类自测**（.mjs）。
#   为什么单独一份：上面 WHITELIST 是用 **python** 跑的（`subprocess.run([PY312, path])`）
#   ⇒ 把 .mjs 放进去会用 python 去跑 .mjs ⇒ 必然红（11-22 实测踩到）。
#   ⇒ 这里单独列一份，**按扩展名用 node 跑**。
#   收录标准同 WHITELIST：只验逻辑、不碰界面、退出码明确、验的是生产判据。
NODE_WHITELIST = [
    # ⚠️ 2026-11-30 加（boss报「最近一两周新建任务重复越来越多」）：
    #   查重判据漏了 `python.exe xxx.py` 写法（AI 自动化任务建的提示词正是这种）
    #   ⇒ 同时刻同脚本的重复任务全被放行（实测 11-26/27/28 建出 5 条数据库体检重复）。
    #   修法：extractScripts 正则认 python.exe / python3.exe；自测加两条金样本 +
    #   拿真实任务表断言「5 组已知重复对必须抓到」（修前是"0 处误伤"的假绿）。
    ("哨兵任务查重自测_20261106.mjs", "建任务查重：python.exe 写法识别 + 清理后真表 0 重复 + 注入自检 + 多时点回归"),
    ("哨兵推送通道自测_20261121.mjs", "推送通道：通道表读写 + 任务通道字段 + 推送不假绿 + 手动跑/产物齐必须推"),
    ("哨兵待接管告警自测_20261024.mjs", "待接管告警：脱敏闸（拦真密钥、不拦正常报错）+ 自检与真告警分开"),
]

# ⚠️⚠️ 2026-10-28 15:2x 加：**外部目录的判据类自测**。
#   为什么要有：有些判据不在哨兵系统里（在别的目录），但**同样是生产判据**，
#   改了同样必须跑对应自测。
#   例：`session-review\tests\会话复盘覆盖率回归_20261028.py`
#     ——验的是「每日会话总结」的原料切块/覆盖率判据
#     （boss 10-27/10-28 两次追问「丢 55%」后修的那条）。
#   格式：(绝对路径, 说明)
#   ⚠️ 收录标准跟 WHITELIST 一样：只验逻辑、不碰界面、退出码明确、验的是生产判据。
EXTERNAL_WHITELIST = [
    (r"<WORKSPACE_ROOT>\管理\session-review\tests\会话复盘覆盖率回归_20261028.py",
     "每日会话总结：原料覆盖率必须 100%（不丢料）"),
]


def out(s):
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")


def main():
    out("")
    quiet = "--quiet" in sys.argv
    env = dict(os.environ)
    env["PYTHONIOENCODING"] = "utf-8"

    print("=== 哨兵 · 自测总闸（%d 项白名单）===" % len(WHITELIST))
    print("时间：%s" % time.strftime("%Y-%m-%d %H:%M:%S"))
    print("")

    results = []
    for fname, why in WHITELIST:
        path = os.path.join(TESTS_DIR, fname)
        if not os.path.isfile(path):
            results.append((fname, why, "MISSING", 0, "文件不在"))
            print("  [缺] %s" % fname)
            continue
        t0 = time.time()
        try:
            p = subprocess.run([PY312, path], capture_output=True, text=True,
                               encoding="utf-8", errors="replace",
                               timeout=300, env=env, cwd=TESTS_DIR)
            code = p.returncode
            out_tail = (p.stdout or "")[-600:]
        except subprocess.TimeoutExpired:
            code, out_tail = -9, "超时（>300 秒）"
        except Exception as e:
            code, out_tail = -8, str(e)[:200]
        dt = time.time() - t0
        results.append((fname, why, "PASS" if code == 0 else "FAIL", code, out_tail))
        mark = "OK  " if code == 0 else "红  "
        print("  [%s] %-42s %5.1fs  %s" % (mark, fname, dt, why))
        if code != 0 and not quiet:
            print("        ↓ 失败输出（末段）")
            for ln in (out_tail or "").splitlines()[-8:]:
                print("        " + ln)

    # ⚠️ 2026-11-22 加：Node 类自测（.mjs ⇒ 用 node 跑，别用 python）
    for fname, why in NODE_WHITELIST:
        path = os.path.join(TESTS_DIR, fname)
        if not os.path.isfile(path):
            results.append((fname, why, "MISSING", 0, "文件不在"))
            print("  [缺] %s" % fname)
            continue
        t0 = time.time()
        try:
            p = subprocess.run([NODE, path], capture_output=True, text=True,
                               encoding="utf-8", errors="replace",
                               timeout=300, env=env, cwd=TESTS_DIR)
            code = p.returncode
            out_tail = (p.stdout or "")[-600:] + (p.stderr or "")[-300:]
        except subprocess.TimeoutExpired:
            code, out_tail = -9, "超时（>300 秒）"
        except Exception as e:
            code, out_tail = -8, str(e)[:200]
        dt = time.time() - t0
        results.append((fname, why, "PASS" if code == 0 else "FAIL", code, out_tail))
        mark = "OK  " if code == 0 else "红  "
        print("  [%s] %-42s %5.1fs  %s" % (mark, fname, dt, why))
        if code != 0 and not quiet:
            print("        ↓ 失败输出（末段）")
            for ln in (out_tail or "").splitlines()[-8:]:
                print("        " + ln)

    # ⚠️ 2026-10-28 15:2x：外部目录的判据类自测（见 EXTERNAL_WHITELIST 说明）
    for path, why in EXTERNAL_WHITELIST:
        fname = os.path.basename(path)
        if not os.path.isfile(path):
            results.append((fname, why, "MISSING", 0, "文件不在"))
            print("  [缺] %s" % fname)
            continue
        t0 = time.time()
        try:
            p = subprocess.run([PY312, path], capture_output=True, text=True,
                               encoding="utf-8", errors="replace",
                               timeout=300, env=env,
                               cwd=os.path.dirname(path))
            code = p.returncode
            out_tail = (p.stdout or "")[-600:]
        except subprocess.TimeoutExpired:
            code, out_tail = -9, "超时（>300 秒）"
        except Exception as e:
            code, out_tail = -8, str(e)[:200]
        dt = time.time() - t0
        results.append((fname, why, "PASS" if code == 0 else "FAIL", code, out_tail))
        mark = "OK  " if code == 0 else "红  "
        print("  [%s] %-42s %5.1fs  %s" % (mark, fname, dt, why))
        if code != 0 and not quiet:
            print("        ↓ 失败输出（末段）")
            for ln in (out_tail or "").splitlines()[-8:]:
                print("        " + ln)

    npass = sum(1 for r in results if r[2] == "PASS")
    nfail = sum(1 for r in results if r[2] == "FAIL")
    nmiss = sum(1 for r in results if r[2] == "MISSING")
    print("")
    print("通过 %d ／ 失败 %d ／ 缺文件 %d（共 %d）" % (npass, nfail, nmiss, len(results)))
    if nfail:
        print("")
        print("❌ 有红的（**判据漂了**——改生产代码时把对应的自测也跑一遍）：")
        for fname, why, st, code, tail in results:
            if st == "FAIL":
                print("   - %s（%s）" % (fname, why))
    if nmiss:
        print("")
        print("⚠️ 有文件不在（白名单要跟着实际文件走）：")
        for fname, why, st, code, tail in results:
            if st == "MISSING":
                print("   - %s" % fname)

    # 留一份机器可读的台账（给别的巡检/告警读）
    # ⚠️ 2026-10-25 16:3x：**两个标记分工不同**（改之前差点改错，记下来）：
    #   · `SENTINEL_SELFTEST_GATE_CHILD=1` ⇒ 「我是**被巡检叫来**的总闸」⇒ **要写台账**
    #   · `SENTINEL_SELFTEST_GATE=1`      ⇒ 「我是**被自测嵌套调起来**的」⇒ **不写台账**
    #     （被自测调起来的那次是「跑了一半」的结果 ⇒ 写进去会覆盖外层的真结果）
    #   ⇒ 判断依据是 **GATE 标记**（嵌套就不写）；CHILD 标记只作说明用。
    nested = os.environ.get("SENTINEL_SELFTEST_GATE") == "1"
    if not nested:
        try:
            outdir = os.path.join(os.path.dirname(TESTS_DIR), "logs")
            os.makedirs(outdir, exist_ok=True)
            with io.open(os.path.join(outdir, "自测总闸_最近一次.json"), "w", encoding="utf-8") as f:
                f.write(json.dumps({
                    "checked_at": time.strftime("%Y-%m-%d %H:%M:%S"),
                    "total": len(results),
                    "pass": npass,
                    "fail": nfail,
                    "missing": nmiss,
                    "failed": [r[0] for r in results if r[2] == "FAIL"],
                    "missing_files": [r[0] for r in results if r[2] == "MISSING"],
                }, ensure_ascii=False, indent=2))
                f.write("\n")
        except Exception:
            pass
    else:
        print("（嵌套调用 ⇒ 不写台账）")

    return 1 if (nfail or nmiss) else 0


if __name__ == "__main__":
    raise SystemExit(main())
