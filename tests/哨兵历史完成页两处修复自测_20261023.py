# -*- coding: utf-8 -*-
r"""哨兵 · 「历史完成」页两处修复自测（2026-10-23 22:20）。

boss 2026-10-23 21:1x 报了两件事：
  ① 「最后亮黄灯说明有哨兵任务完成，但是我在历史任务里面却点击不开对话框」
  ② 「为什么历史完成任务里面名字会显示两遍？我们之前说的显示一遍就可以了」

【① 真根因（从 DSH 源码 app.asar 读出来的）】
  `openSession` → `resolveTarget` → 若会话**在归档清单里**：
      `notify({ kind: "archivedNotOpenable" }); return;`   ← **静默返回，什么都不做**
  ⇒ boss点了**没反应、也没提示** ⇒ 看着像「打不开」。
  ⇒ 修法：**打开前先查归档**，归档了 ⇒ 如实告诉boss + 让他点「还原并打开」。

  ⚠️ 同时发现：插件原来的 `openSessionById` 把**所有异常都吞掉**
     （`catch { /* 打不开就算了 */ }`）⇒ 点了没反应也**没有任何提示**，没法排查。

【② 名字两遍】
  左边输出 `s.title || s.task`（任务名），右边又输出 `s.task`（灰色小字）
  ⇒ 实测 **84/84 条 `task` 与 `title` 完全一样** ⇒ 灰色小字是**纯重复、零信息量**。
  ⇒ 修法：**只有两者不一样时**才显示灰色小字。

用法：python 哨兵历史完成页两处修复自测_20261023.py
"""
import io
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
CLIENT = os.path.abspath(os.path.join(HERE, '..', 'plugin', 'client.js'))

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


print('=== 哨兵 · 「历史完成」页两处修复自测 ===')
print('')

c = io.open(CLIENT, encoding='utf-8').read()

# ── ① 归档态的处理 ──
# ⚠️ 2026-10-25 12:3x 更新：本文件原来查的是 10-23 那版的代码形态
#   （`isArchived` / `hit.archived` / 归档时只弹提示不打开），
#   那版在 10-24 就已经被改掉了 ⇒ 这 4 条**一直红着**（对照实验：改动前也是红的）。
#   boss 10-25 12:0x 定了新口径（点一下就打开）⇒ 这里改成查**现行**判据：
#   ① 打开前先查归档（用行数据带来的 archived 字段）
#   ② 归档时**自动先还原再打开**（不再只弹一句提示）
#   ③ 「还原并打开」入口**保留**
#   ④ 不吞掉异常（点了没反应也没提示 = 最坏）
ok('① 打开会话前先查归档（用行数据的 archived 字段）',
   'archived === true' in c and 'openSessionById(s.sessionId, s.archived)' in c)
ok('① 归档时**自动先还原再打开**（boss 10-25 12:0x 定的：点一下就打开）',
   'unarchiveAndOpen(sid, { silent: true })' in c)
ok('① 归档时不**假装**打开：还原/挂回失败要如实说',
   "挂不回工作区" in c and "还原失败：" in c)
ok('① 不再吞掉异常（原来 catch 掉所有错 ⇒ 点了没反应也没提示）',
   "setErr(r.error || '打不开这个会话')" in c
   and "setMsg({ kind: 'bad', text: r.error || '打不开这个会话' })" in c)
ok('①之二 「还原并打开」入口**保留**（存量boss自己手动处理，入口不许拆）',
   "'还原并打开'" in c and 'unarchiveAndOpen(s.sessionId)' in c)

# ── ② 名字不重复 ──
ok('② 灰色小字只在 title ≠ task 时才显示',
   re.search(r"String\(s\.title \|\| ''\)\s*!==\s*String\(s\.task \|\| ''\)\s*\)\s*&&\s*h\('span'", c) is not None)

# ── ③ 刷新投影（打开前）仍在 ──
ok('③ 打开前仍会 refreshProjections（投影折叠完再打开更稳）',
   'refreshProjections' in c)

print('')
print('通过 %d 条，失败 %d 条' % (PASS, FAIL))
sys.exit(1 if FAIL else 0)
