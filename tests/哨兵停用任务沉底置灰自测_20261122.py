# -*- coding: utf-8 -*-
"""哨兵任务停用归底置灰：生产分组逻辑真跑 + 静态接线核对（2026-11-22）。
不改任务数据、不碰界面，只做代码和分组行为自测。
"""
import io
import json
import subprocess
import sys
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

HERE = Path(__file__).resolve().parent
CLIENT = HERE.parent / "plugin" / "client.js"
src = io.open(CLIENT, encoding="utf-8").read()
failures = []

def check(name, cond):
    print(("  [PASS] " if cond else "  [FAIL] ") + name)
    if not cond:
        failures.append(name)

r = subprocess.run(["node", "--check", str(CLIENT)], capture_output=True, text=True, encoding="utf-8", errors="replace")
check("界面脚本可正常解析", r.returncode == 0)
start = src.index("      // 把 groups 和 flatItems 里的任务按 enabled 分组")
end = src.index("      return [", start)
block = src[start:end]
probe = """
const groups = [
 { id: 'a', name: '合集A', list: [{id:'合集启用',enabled:true},{id:'合集停用',enabled:false}] },
 { id: 'b', name: '全停用合集', list: [{id:'另一合集停用',enabled:false}] },
 { id: 'c', name: '空合集', list: [] },
];
const flatItems = [{id:'平铺启用',enabled:true},{id:'平铺停用',enabled:false}];
""" + block + """
const result = {
 active: activeGroups.flatMap(g=>g.list.map(t=>t.id)).concat(activeFlat.map(t=>t.id)),
 disabled: allDisabledTasks.map(t=>t.id),
 emptyCollectionsRemoved: activeGroups.every(g=>g.list.length>0),
};
if (JSON.stringify(result.active) !== JSON.stringify(['合集启用','平铺启用'])) throw Error('启用任务归类错误 '+JSON.stringify(result));
if (JSON.stringify(result.disabled) !== JSON.stringify(['平铺停用','合集停用','另一合集停用'])) throw Error('停用任务归类错误 '+JSON.stringify(result));
if (new Set(result.active.concat(result.disabled)).size !== 5) throw Error('任务重复或遗漏 '+JSON.stringify(result));
if (!result.emptyCollectionsRemoved) throw Error('全停用合集仍占用正常分组位置');
console.log('生产分组逻辑真跑通过：合集停用 + 平铺停用全部归底，启用任务保留，零重复零遗漏');
"""
r = subprocess.run(["node", "-e", probe], capture_output=True, text=True, encoding="utf-8", errors="replace")
check("有合集、无合集两类停用任务均归底，启用任务不动且不重复", r.returncode == 0)
if r.returncode:
    print((r.stderr or r.stdout)[-600:])
check("停用任务只在一处统一绘制", src.count("allDisabledTasks.map((t, i) => renderTaskRow(") == 1)
check("合集与平铺只绘制启用任务", "...activeGroups.map" in src and "...activeFlat.map" in src)
check("停用行变淡但开关保持可操作", "...(isTaskDisabled ? { opacity: 0.5" in src and "busy: busy === 'toggle:' + t.id" in src)
check("重新启用仍走原开关写回并刷新清单", "onToggle: () => send({ op: 'toggle', id: t.id, enabled: t.enabled === false }" in src)
check("停用任务显示「已停用」而非假装正常运行", "if (t.enabled === false)" in src and "text: '已停用'" in src)
print("")
print("失败 %d 项" % len(failures))
sys.exit(1 if failures else 0)