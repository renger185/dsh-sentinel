# -*- coding: utf-8 -*-
r"""哨兵 · 「坏模型不染红任务系统的灯」自测（2026-10-23 20:20）。

boss 2026-10-23 20:0x 报：「为什么今天哨兵任务的图标全天都是红色预警？哪里出了问题」

【根因】
  2026-10-23 14:4x 加「模型体检」时，把**坏模型数直接加进了 `bad`**：
      bad += model_bad
  ⇒ `bad` 从 0 变成 24~28 ⇒ 侧边栏图标 **state = error（红）**。
  ⇒ 巡检日志实测：`缺失 0 / 被停 0 / 被改 0 / 漏跑 0` —— **任务系统一项异常都没有**，
     那 24~28 条**全是坏模型**。

  ⚠️ 这**违反了boss 2026-10-20 定的规矩**：
     · **灯**  = 任务系统状态（绿=正常／黄=有跑完没看／红=**任务系统**出异常）
     · **光点** = 脚本监控层（红点闪烁 = 有脚本跑挂了）
     「模型坏了」属于**脚本/供应商层** ⇒ 该走**光点**，不该染红任务系统的灯。

【修法】
  ① 巡检侧：`bad` **不再**加 `model_bad`（它单列写进状态文件）
  ② 插件侧：`scriptBad = ownBad.length + modelBad`（光点仍然闪红 ⇒ 该响照样响）
  ③ 巡检**返回码**仍然非 0（模型坏了要人改 ⇒ 必须让人看见、必须推企微）

本自测验这三条。
"""
import io
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PATROL = os.path.abspath(os.path.join(HERE, '..', '哨兵巡检_20261019_1655.py'))
PLUGIN = os.path.abspath(os.path.join(HERE, '..', 'plugin', 'index.js'))
# ⚠️ 2026-10-23 20:42：紫点的代码在**前端** client.js（Beacon 组件），
#   之前这个测试只读了后端 index.js ⇒ 断言 ⑥ 一直红（读错文件，不是代码错）。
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


print('=== 哨兵 · 「坏模型不染红任务系统的灯」自测 ===')
print('')

patrol = io.open(PATROL, encoding='utf-8').read()
plugin = io.open(PLUGIN, encoding='utf-8').read()
client = io.open(CLIENT, encoding='utf-8').read()

# ① 巡检侧：bad 不能加 model_bad
m = re.search(r'if model_bad:\s*\n\s*(.*?)\n', patrol)
seg = ''
for mm in re.finditer(r'if model_bad:(.*?)(?=\n\s{4}if model_body:)', patrol, re.S):
    seg = mm.group(1)
ok('① 巡检侧：坏模型**不加进 bad**', 'bad +=' not in seg.replace('bad += 0', ''),
   repr(seg[:120]))

# ② 插件侧：**红点（scriptBad）和紫点（modelBad）必须分开**
#   ⚠️ 2026-10-23 20:30 改口径：原来我把模型坏并进了 scriptBad（偷懒），
#      前端拿到的是混合数 ⇒ 分不出红点/紫点 ⇒ boss 20:1x 要的「换高亮色」落不了地。
#      ⇒ 现在：**scriptBad 只放脚本、modelBad 只放模型**，两层各管各的点。
ok('② 插件侧：红点 scriptBad **只放脚本**（不含 modelBad）',
   re.search(r'const\s+scriptBadCount\s*=\s*ownBad\.length\s*(?!\+)', plugin) is not None
   and re.search(r'scriptBad:\s*scriptBadCount', plugin) is not None
   and 'ownBad.length + modelBad' not in plugin)

# ②之二：紫点 modelBad 单列
ok('②之二 插件侧：紫点 modelBad 单列（不混进 scriptBad）',
   re.search(r'modelBad:\s*modelBad', plugin) is not None)

# ③ 插件侧：灯只由 bad 决定（modelBad 不参与 state）
st = re.search(r"state:\s*bad\s*>\s*0\s*\?\s*'error'\s*:\s*'ok'", plugin)
ok('③ 插件侧：灯 state 只看 bad（modelBad 不参与）', st is not None)

# ④ 状态文件里 model_bad 单列（不混进 bad）
ok('④ 状态文件里 model_bad 单列',
   re.search(r'"model_bad":\s*d\.get\("model_bad"\)', patrol) is not None
   or re.search(r'"model_bad":', patrol) is not None)

# ⑤ 返回码：只有模型坏了时仍要非 0（要人改 ⇒ 必须响）
#   ⚠️ 2026-10-25 14:2x 修（**断言过期，不是我改坏的**）：
#     巡检脚本 2026-10-24 10:4x 按boss 10:22 拍板**重写过这段**：
#       旧写法：`if bad == 0 and model_bad: ...` ＋ `if bad == 0 and not model_bad and not d["unregistered"]: return 0`
#       新写法：`need_alert = (bad > 0) or (missed_n > 0) or model_bad > 0`
#                ＋ `if not need_alert: if not d["unregistered"]: return 0`
#     ⇒ 旧正则找不到新写法 ⇒ 这条断言**一直是红的**（2026-10-24 那次重写后没人回跑这个自测）。
#     ⇒ 这里只把断言**改成认新写法**，并同时保留对旧写法的认可能力（两种都能过），
#        **不改生产代码**（那段逻辑是对的：模型坏了照样非 0、照样推企微）。
ok('⑤ 返回码：只有模型坏了仍非 0（且照样推企微）',
   (re.search(r'need_alert\s*=\s*\(bad\s*>\s*0\)\s*or\s*\(missed_n\s*>\s*0\)\s*or\s*model_bad\s*>\s*0', patrol) is not None
    and re.search(r'if\s+not\s+need_alert:', patrol) is not None)
   or (re.search(r'if bad == 0 and model_bad:', patrol) is not None
       and re.search(r'if bad == 0 and not model_bad and not d\["unregistered"\]:\s*\n\s*return 0', patrol) is not None))

# ⑥ 紫点（boss 20:2x 拍板用紫色 #7c5cff）—— 代码在**前端 client.js**
ok('⑥ 紫点：颜色常量是 #7c5cff（boss 20:2x 拍板）',
   'MODEL_BAD_COLOR' in client and '#7c5cff' in client)
ok('⑥之二 紫点：模型坏时取紫色；脚本坏时取红色；两层都坏红紫交替',
   "isScriptBad ? '#f43146' : (isModelBad ? MODEL_BAD_COLOR" in client
   and 'dotColorAlt && i % 2 === 1' in client)
ok('⑥之三 两处 Beacon 调用都传了紫点决策（页面 + 侧边栏）',
   # ⚠️ 2026-10-24 改口径：不再传「坏模型条数」，改传 modelDot（5 个备用全坏才 1）。
   #   boss 10-24：「应该是 5 个备用模型都有问题才闪；坏一两个不用闪」。
   len(re.findall(r'modelBad:\s*(?:status\.data\s*\?\s*\(status\.data\.modelDot)', client)) >= 1
   and len(re.findall(r'modelBad:\s*(?:data\s*\?\s*\(data\.modelDot)', client)) >= 1)

# ⑦ 体检范围收窄（boss 20:3x 拍板「只报链上的 + 生产链路」）
probe = io.open(os.path.join(HERE, '..', '模型健康巡检_20261023.py'), encoding='utf-8').read()
ok('⑦ 探针：只把「链上的 + 生产链路」算进告警数',
   re.search(r'chain_bad\s*=\s*\[r\s+for\s+r\s+in\s+gw_bad\s+if\s+r\["id"\]\s+in\s+chain_ids\]', probe) is not None
   and re.search(r'"bad_total":\s*len\(bad\)', probe) is not None
   and re.search(r'bad\s*=\s*prod_bad\s*\+\s*chain_bad', probe) is not None)
ok('⑦之二 探针：读模型链配置（全局配置.json 的 primary/fallbacks）',
   re.search(r'def\s+load_chain_ids\(\)', probe) is not None
   and '全局配置.json' in probe)
ok('⑦之三 探针：池子里没挂的坏的另列一段（不占告警）',
   re.search(r'"pool_items":', probe) is not None
   and '备选池里没挂的' in probe)

print('')
print('通过 %d 条，失败 %d 条' % (PASS, FAIL))
sys.exit(1 if FAIL else 0)
