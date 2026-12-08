# -*- coding: utf-8 -*-
"""
哨兵系统 ·「按月选日 + 年份 = 一次性」自测（2026-11-06 boss拍板）

## 这条功能是什么
boss原话：
> 「或者改一下，用年月日来定性，如果填写了年月日，测试一次性的，
> 如果只是填写月日，则是每年的这个时间。」

⇒ 在「按月选日」上多一个**选填的年份**：
- 填了年份（如 2026）⇒ 只在 2026 年那个月日跑一次，**明年不会再来**
- 不填年份 ⇒ 每年这个月日都跑（跟原来一样，不变）

## 本自测验三层
1. **判据层**（sentinel_daymodes.check_monthly）：年份对/错/不填/填错，各是什么结论
2. **接线层**：判据改了以后，闸门、派发器、界面、巡检指纹**是不是都跟着改了**
   （漏一处 = 两套口径 = 假功能）
3. **变异测试**：把判据改坏，自测**必须变红**（不然这个自测是假的）

用法：
    python 哨兵一次性任务年份自测_20261106.py

退出码：0 = 全过；1 = 有没过
"""
import datetime
import importlib.util
import os
import shutil
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DAYMODES = os.path.join(ROOT, "sentinel_daymodes.py")

# ⚠️ Windows 控制台默认 GBK，打不出 ✅/❌ 会当场崩（实测 2026-11-06）。
#   统一改成 UTF-8 + 替换字符：**记不下/打不出不能让自测自己崩掉**。
for _s in (sys.stdout, sys.stderr):
    if hasattr(_s, "reconfigure"):
        try:
            _s.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

sys.path.insert(0, ROOT)
import sentinel_daymodes  # noqa: E402

PASS, FAIL = [], []


def check(name, cond, detail=""):
    if cond:
        PASS.append(name)
        print("  ✅ " + name)
    else:
        FAIL.append(name + ("｜" + detail if detail else ""))
        print("  ❌ " + name + ("｜" + detail if detail else ""))


def load_copy(src_text, tag):
    """把源码写到临时目录再 import（不碰生产文件）。"""
    d = tempfile.mkdtemp(prefix="sentinel_mut_" + tag + "_")
    p = os.path.join(d, "sentinel_daymodes.py")
    with open(p, "w", encoding="utf-8") as f:
        f.write(src_text)
    spec = importlib.util.spec_from_file_location("mut_" + tag, p)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod, d


print("=" * 70)
print("哨兵 ·「按月选日 + 年份 = 一次性」自测")
print("=" * 70)

# ───────────────────────── 一、判据层 ─────────────────────────
print("\n【一】判据层（sentinel_daymodes.check_monthly）")

D = datetime.date

# 1) 填了年份 = 那天 + 那一年 ⇒ 该跑
r, why = sentinel_daymodes.check_monthly(D(2026, 11, 6), [11], [6], "2026")
check("填 2026 年 + 11月6号 → 该跑", r is True, "拿到 %r（%s）" % (r, why))
check("  理由写明「只跑 2026 年」", "只跑 2026 年" in (why or ""), why)

# 2) 年份不是今年 ⇒ 不跑（**明年也不再来**）
r, why = sentinel_daymodes.check_monthly(D(2026, 11, 6), [11], [6], "2027")
check("填 2027 年 → 不跑", r is False, "拿到 %r" % r)
check("  理由说清「只跑那一年」", "只跑那一年" in (why or ""), why)

# 3) 不填年份 ⇒ 每年都跑（老行为不变）
r, why = sentinel_daymodes.check_monthly(D(2026, 11, 6), [11], [6], None)
check("不填年份 → 照旧跑（每年）", r is True, "拿到 %r" % r)
r, why = sentinel_daymodes.check_monthly(D(2026, 11, 6), [11], [6], "")
check("年份传空串 → 照旧跑（每年）", r is True, "拿到 %r" % r)

# 4) 年份填错 ⇒ **判不出来**（不许当成「不跑」——那是假绿）
r, why = sentinel_daymodes.check_monthly(D(2026, 11, 6), [11], [6], "20")
check("年份填 2 位 → 判不出来(None)", r is None, "拿到 %r" % r)
r, why = sentinel_daymodes.check_monthly(D(2026, 11, 6), [11], [6], "abcd")
check("年份填字母 → 判不出来(None)", r is None, "拿到 %r" % r)
r, why = sentinel_daymodes.check_monthly(D(2026, 11, 6), [11], [6], "1899")
check("年份超范围 → 判不出来(None)", r is None, "拿到 %r" % r)

# 5) 年份对但月日不对 ⇒ 不跑
r, why = sentinel_daymodes.check_monthly(D(2026, 11, 6), [11], [8], "2026")
check("2026 年但今天 6 号不在 8 号里 → 不跑", r is False, "拿到 %r" % r)

# 6) 填了年份、几号没选 ⇒ 那一年的每一天都跑（但**只在那一年的每一天**）
r, why = sentinel_daymodes.check_monthly(D(2026, 11, 6), [], [], "2026")
check("填年份 + 几号没选 → 那一年每天都跑", r is True, "拿到 %r" % r)
r, why = sentinel_daymodes.check_monthly(D(2027, 11, 6), [], [], "2026")
check("填年份 + 换到 2027 年 → 不跑", r is False, "拿到 %r" % r)

# 7) 老任务完全不受影响（不传年份这一层）
r, why = sentinel_daymodes.check_monthly(D(2026, 11, 6), [12], [30])
check("老任务（每月 30 号、12 月）→ 今天不跑", r is False, "拿到 %r" % r)

# 8) describe 要把「一次性」讲出来（界面上给boss看的那句）
d1 = sentinel_daymodes.describe("monthly", {"months": [11], "monthDays": [8], "year": "2026"})
d2 = sentinel_daymodes.describe("monthly", {"months": [11], "monthDays": [8]})
check("describe：填了年份 → 说明里有「一次性/只跑那一年」",
      ("只跑" in d1 and ("一次" in d1 or "那一年" in d1)), d1)
check("describe：不填年份 → 说明是「每年都跑」", "每年" in d2, d2)

# ───────────────────────── 二、接线层 ─────────────────────────
print("\n【二】接线层（判据改了，闸门/派发器/界面/巡检都要跟着改）")

FILES = {
    "index.js": os.path.join(ROOT, "plugin", "index.js"),
    "client.js": os.path.join(ROOT, "plugin", "client.js"),
    "run_custom_task.py": os.path.join(ROOT, "run_custom_task.py"),
    "哨兵总账_20261019_1645.py": os.path.join(ROOT, "哨兵总账_20261019_1645.py"),
}
TXT = {}
for k, p in FILES.items():
    with open(p, "r", encoding="utf-8") as f:
        TXT[k] = f.read()

# 闸门（派发器问的那一道）
check("闸门：把 year 传给哨兵闸门",
      "args.push('year=' + o.year)" in TXT["index.js"])
check("闸门：把任务上的 year 带出来",
      "o.year = t.year || ''" in TXT["index.js"])
check("闸门脚本：monthly 分支真的读 year",
      'opts.get("year")' in TXT["run_custom_task.py"])

# 建任务 / 改任务
check("建任务：normalizeSchedule 校验并落 year",
      "base.year = y" in TXT["index.js"] and "年份要填 4 位" in TXT["index.js"])
check("建任务：任务对象存下 year",
      "year: sched.year || ''" in TXT["index.js"])
check("改任务：payload.year 能传进来",
      "year: payload.year !== undefined ? payload.year : t.year" in TXT["index.js"])
check("建任务接口：payload.year 传进去",
      "year: payload.year," in TXT["index.js"])

# Windows 那条路（不能裸跑）
check("Windows 侧：年份也传给闸门",
      "' year=' + payload.year" in TXT["index.js"])

# 派发器层（过期任务别天天空转）
check("派发器：年份不是今年 → 不排",
      "now.getFullYear() !== y" in TXT["index.js"])
check("派发器：年份不是今年 → 没有下次运行",
      "return ''" in TXT["index.js"])

# 界面
check("界面：模式说明里讲了「填年份=只跑那一年」",
      "填年份=只跑那一年" in TXT["index.js"] and "填年份=只跑那一年" in TXT["client.js"])
check("界面：新建表单有 year 字段",
      "year: form.year || ''" in TXT["client.js"])
check("界面：编辑保存传 year",
      "year: patch.year" in TXT["client.js"])
check("界面：编辑回填 year（不改别的字段不会抹掉设置）",
      "year: detail.year" in TXT["client.js"])
check("界面：输入框存在",
      "年份（选填）" in TXT["client.js"])

# 巡检指纹（年份变了要能被发现）
check("巡检：mode_spec 里含 year（插件侧）",
      "parts.push('year=' + t.year)" in TXT["index.js"])
check("巡检：mode_spec 里含 year（总账侧）",
      'parts.append("year=%s" % yr)' in TXT["哨兵总账_20261019_1645.py"])

# ───────────────────────── 三、变异测试 ─────────────────────────
print("\n【三】变异测试（把判据改坏，自测必须变红）")

with open(DAYMODES, "r", encoding="utf-8") as f:
    src = f.read()

mutations = [
    # (标题, 要改的那段, 改成什么, 探测用的参数, 原版应有的结论)
    ("年份判据被删掉（一次性失效，明年照跑）",
     "if today.year != y:", "if False:",
     ([11], [6], "2027"), False),
    ("年份格式判错不报错（假绿：以为配好了其实一次没跑）",
     'return None, "年份填得不对（要 4 位年份，如 2026），现在写的是「%s」" % raw',
     'return False, "年份填得不对"',
     ([11], [6], "abcd"), None),
    ("年份范围判错不报错（假绿：20 这种会被当成合法年份）",
     'return None, "年份要在 1900-2999 之间（现在写的是「%s」）" % raw',
     'return False, "年份超范围"',
     ([11], [6], "20"), None),
]
for title, old, new, probe, orig in mutations:
    if old not in src:
        check("变异用例存在：" + title, False, "源文件里找不到要改的那段")
        continue
    mod, d = load_copy(src.replace(old, new, 1), "m")
    try:
        rr, _ = mod.check_monthly(D(2026, 11, 6), probe[0], probe[1], probe[2])
        # 期望：变异后判据**不再给出原来的结论** ⇒ 证明这条用例真能抓到退化
        check("变异后判据确实变坏：" + title, rr is not orig,
              "变异后拿到 %r，原版应是 %r，说明它其实没坏（这条用例抓不到退化）" % (rr, orig))
        # 反向确认：原版在同一个输入上给的就是原版结论
        rr0, _ = sentinel_daymodes.check_monthly(D(2026, 11, 6), probe[0], probe[1], probe[2])
        check("  原版在同一个输入上结论正确：" + title, rr0 is orig,
              "原版拿到 %r，应为 %r" % (rr0, orig))
    finally:
        shutil.rmtree(d, ignore_errors=True)

# ───────────────────────── 结果 ─────────────────────────
print("\n" + "=" * 70)
print("通过 %d 条，未过 %d 条" % (len(PASS), len(FAIL)))
if FAIL:
    print("\n未过的：")
    for f in FAIL:
        print("  ❌ " + f)
    print("=" * 70)
    raise SystemExit(1)
print("全部通过 ✅")
print("=" * 70)
raise SystemExit(0)
