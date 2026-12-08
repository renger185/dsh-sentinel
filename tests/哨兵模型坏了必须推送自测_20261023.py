# -*- coding: utf-8 -*-
r"""哨兵 · 「模型坏了必须推送」自测（2026-10-23 23:30）。

【发现的 bug（boss 22:46 那轮连带查出来的）】
  巡检脚本 `哨兵巡检_20261019_1655.py` 的返回码分支：
      if bad == 0 and model_bad:      # 只 print，**不 return**
          print("（坏模型 %d 个要人改）")
      if bad == 0 and not d["unregistered"]:   # ← 这里挡住了
          ...推送... ; return 1
      if bad == 0:
          return 2                     # 「只有新增未登记，不推送」

  ⇒ 只要**同时**有「新增未登记」，**模型坏了的推送就被跳过**，
    返回码还变成 2（像"一切正常"）。
  ⇒ 实测：2026-10-23 23:20 那轮巡检 —— **4 个模型坏了，但企微没收到提醒**。

【为什么会有「新增未登记」】
  boss在 DSH 界面新建了一条原生定时任务（`schedule-07f6e268…`「C盘清理暂存区到期确认」）。
  按设计（总账注释 2026-10-21 23:45）：DSH 原生任务没登记**是正确行为**，跑一次就入账。
  ⇒ 不是噪音，但它**不该盖住「模型坏了」这件事**。

用法：python 哨兵模型坏了必须推送自测_20261023.py
"""
import io
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PATROL = os.path.abspath(os.path.join(HERE, '..', '哨兵巡检_20261019_1655.py'))

PASS = 0
FAIL = 0


def ok(name, cond, extra=''):
    global PASS, FAIL
    if cond:
        PASS += 1
        print('  [PASS] %s' % name)
    else:
        FAIL += 1
        print('  [FAIL] %s %s' % (name, extra))


print('=== 哨兵 · 「模型坏了必须推送」自测 ===')
print('')

s = io.open(PATROL, encoding='utf-8').read()

# ⚠️⚠️ 2026-10-25 15:2x **改判据口径**（boss 10-24 10:22 拍板那次重构留下的既有红灯）：
#   原来判据是「找某个 `if model_bad and not dry:` 分支」——
#   但 10-24 10:4x 那次重构（boss 10:22 两次强调口径）把推送逻辑**合并成一条**：
#       need_alert = (bad > 0) or (missed_n > 0) or model_bad > 0
#       …只要 need_alert 就照推，且**在最前面 return 0 之前**。
#   ⇒ 老断言「必须有一���独立的 model_bad 分支」**已经不成立**（那句代码不存在了），
#     但**它要保的保证没丢**：「模型坏了必须推送、且不能被『只有未登记』挡掉」。
#   ⇒ 现在按**行为**判，不按**代码形状**判（代码形状判据 = 脆的自测）。
#   ⚠️ 本次改的是**自测的断言**，**没动生产代码**（生产那段的保证本来就成立）。

# ① 「全好（无异常、无漏跑、无坏模型）才 return 0」
ok('① 全好才返回 0',
   re.search(r'need_alert\s*=\s*\(bad\s*>\s*0\)\s*or\s*\(missed_n\s*>\s*0\)\s*or\s*model_bad\s*>\s*0', s) is not None
   and re.search(r'if not need_alert:\s*\n\s*if not d\["unregistered"\]:\s*\n\s*return 0', s) is not None)

# ② 关键：模型坏了**会进推送条件**（need_alert 里含 model_bad）
ok('② 模型坏了 ⇒ 进推送条件（need_alert 含 model_bad）',
   re.search(r'need_alert\s*=\s*\([^)]*\)\s*or\s*\([^)]*\)\s*or\s*model_bad\s*>\s*0', s) is not None)

# ③ 推送那段确实调了推送脚本（PUSH）
#   ⚠️ 2026-10-25 15:5x：锚点**不能依赖注释里的具体措辞**——
#   原来锚的是「# 推送（有异常 / 有漏跑 / 有坏模型，都走这一条）」，
#   后来有人在注释里加了「/ 自测总闸红」⇒ **锚点断了 ⇒ 断言变红**（假红，跟今天修的那类一模一样）。
#   ⇒ 改成锚**代码本身**（`subprocess.run([PYTHON, PUSH, ...]`）⇒ 注释怎么改都不影响。
m = re.search(r'subprocess\.run\(\s*\[PYTHON,\s*PUSH,', s)
ok('③ 推送那段真的调了推送脚本（PUSH）', m is not None)

# ④ 「只有未登记 ⇒ return 2」那条路，**必须挡在 need_alert 之后**
#    （老写法是找 `return 2` 在推送之后——那是老代码形状；新口径里 return 2 在**前面**，
#      但它被 `if not need_alert:` 包住 ⇒ 模型坏时 need_alert 为真 ⇒ 根本走不到 return 2。
#      ⇒ 这里改成验**结构**：`return 2` 那一行**必须缩进在 `if not need_alert:` 里面**。
#    ⚠️ 取窗口要从**「return 2」那一行往上找最近的 `if not need_alert:`**，
#       不能固定取 400 字（中文注释长度会漂，固定窗口会截断）。
lines = s.split('\n')
idx_ret2 = [i for i, ln in enumerate(lines) if ln.strip() == 'return 2']
ok('④ 「只有未登记就 return 2」被挡在 need_alert 之后（缩进在它里面）',
   bool(idx_ret2) and any(
       any(ln.strip() == 'if not need_alert:' for ln in lines[:i])
       and lines[i].startswith(' ' * 8)
       for i in idx_ret2))

# ⑤ 挡路分支（只有未登记就不推）必须**明确排除 model_bad**
#    ⇒ 口径改成 need_alert 之后，这一句由「need_alert 里含 model_bad」保证，
#      这里改成验「return 2 那条路只在 need_alert 为假时才走」。
ok('⑤ 「只有未登记就 return 2」不会盖住模型坏（它被挡在 need_alert 之后）',
   re.search(r'if not need_alert:\s*\n\s*if not d\["unregistered"\]:\s*\n\s*return 0\s*\n\s*# 只有「新增未登记」[^\n]*\n\s*print\("（只有新增未登记，不推送）"\)\s*\n\s*return 2', s) is not None)

# ⑥ 注释说明了这个 bug（防止后人改回去）
ok('⑥ 注释里写明了这个 bug 是什么',
   '模型坏了的推送就被跳过' in s or '真 bug' in s
   or '不染灯' in s and '照样推企微' in s)

print('')
print('通过 %d 条，失败 %d 条' % (PASS, FAIL))
sys.exit(1 if FAIL else 0)
