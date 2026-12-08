# -*- coding: utf-8 -*-
r"""哨兵 · 「没干成的不能算干成」自测（2026-10-23 23:20 改版）。

【boss 22:46 的纠正（两轮）】
  ① 「按照逻辑来讲，如果任务没跑完，是不应该进入『历史完成』的；
      如果进入了『历史完成』，那就应该是跑完的」⇒ 要区分"跑完"和"没跑完"。
  ② 「**那中断之后就算跑完了，应该也是成功的。如果不成功，就不应该进来**，
      对不对？你应该在哨兵任务里面写中断吧」⇒
      **中断 ≠ 没干成**（`disposed` 是哨兵自己释放句柄＝正常收尾）；
      而且**中断要写进任务里**。

【最终口径（2026-10-23 23:15 定）】
  判「干成没」**不看 turn/end 的 reason 字符串**，看**最后一步是否完整**：
    · 工具调用**都有返回** ＋ 模型**产出了正文** ⇒ 干成了 ✅
    · 有工具没返回 / 一个正文都没有 ⇒ 没干成 ❌
  reason 只作参考（`aborted/disposed` 等要**写进任务里留痕**，但不算失败）。

【实测（97 个哨兵会话）】干成了 95 ／ 没干成 2。

【踩过的坑（都写在断言里防复发）】
  ① Node 内置 zstd **只解多帧的第一帧**（136KB → 165 字节）⇒ 必须走 Python。
  ② Windows 下 Python stdout 是 **GBK**，Node 按 utf8 解 ⇒ 中文判据永远不成立
     ⇒ 判据一律用 **ASCII 码**（`verdictCode`: done / notdone）。
  ③ Python 工具**必须只处理传入的目录**（原来会全量扫 ⇒ 反查 sid 失败）。
  ④ Node 按**目录路径**反查 sid 失败（分隔符不一致）⇒ 直接用 Python 给的 `sid`。

用法：python 哨兵没跑完不进历史完成自测_20261023.py
"""
import io
import json
import os
import re
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
SENT = os.path.abspath(os.path.join(HERE, '..'))
PLUGIN = os.path.join(SENT, 'plugin', 'index.js')
CLIENT = os.path.join(SENT, 'plugin', 'client.js')
TOOL = os.path.join(SENT, '会话跑完判定_20261023.py')
PY = sys.executable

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


print('=== 哨兵 · 「没干成的不能算干成」自测 ===')
print('')

try:
    import zstandard as zstd
except ImportError:
    print('  [SKIP] 没装 zstandard')
    zstd = None

# ── ① 工具：能区分"干成了"和"没干成"，且**只处理传入的目录** ──
if zstd:
    tmp = tempfile.mkdtemp(prefix='finish-')
    cases = {
        'done': {'assist': 2, 'call': 2, 'result': 2, 'reason': 'completed'},
        'notdone': {'assist': 0, 'call': 0, 'result': 0, 'reason': 'aborted/disposed'},
        'interrupted_but_done': {'assist': 3, 'call': 3, 'result': 3, 'reason': 'aborted/disposed'},
    }
    dirs = {}
    for name, c in cases.items():
        d = os.path.join(tmp, name)
        os.makedirs(d, exist_ok=True)
        lines = [json.dumps({"type": "session", "seq": 1, "data": {}}),
                 json.dumps({"type": "turn/start", "seq": 2, "data": {"turn": 1}})]
        for i in range(c['assist']):
            lines.append(json.dumps({"type": "assistant/message", "seq": 10 + i, "data": {
                "turn": 1, "step": i + 1,
                "message": {"role": "assistant", "content": [{"type": "text", "text": "干活了"}]}}}))
        for i in range(c['call']):
            cid = 'c%d' % i
            lines.append(json.dumps({"type": "tool/call", "seq": 30 + i, "data": {
                "turn": 1, "step": i + 1, "callId": cid, "name": "pwsh", "arguments": "{}"}}))
        for i in range(c['result']):
            cid = 'c%d' % i
            lines.append(json.dumps({"type": "tool/result", "seq": 50 + i, "data": {
                "turn": 1, "step": i + 1, "message": {"role": "tool", "source": {
                    "kind": "tool", "callId": cid}}}}))
        lines.append(json.dumps({"type": "turn/end", "seq": 90, "data": {
            "turn": 1, "reason": ({"kind": "completed"} if c['reason'] == 'completed'
                                  else {"kind": "aborted", "reason": {"kind": "disposed"}})}}))
        raw = ('\n'.join(lines) + '\n').encode('utf-8')
        with open(os.path.join(d, 'session.v4.jsonl.zstd'), 'wb') as f:
            f.write(zstd.ZstdCompressor().compress(raw))
        dirs[name] = d

    # 只传一个目录
    # ⚠️ 2026-10-23 23:25：必须显式 `encoding='utf-8'`。
    #   Python 的 stdout 我们强制成了 utf-8，但 subprocess 的 text=True
    #   在 Windows 上默认按**本机 ANSI(GBK)** 解 ⇒ 直接 UnicodeDecodeError。
    r = subprocess.run([PY, TOOL, '--json', dirs['done']],
                       capture_output=True, encoding='utf-8', errors='replace')
    try:
        arr = json.loads(r.stdout or '[]')
    except Exception as e:
        arr = []
        print('     解析失败:', e, '| stderr:', (r.stderr or '')[:200])
    ok('① 只处理传入的目录（不传就全扫）',
       len(arr) == 1, '拿到 %d 条' % len(arr))

    # 三个一起传
    r = subprocess.run([PY, TOOL, '--json', dirs['done'], dirs['notdone'], dirs['interrupted_but_done']],
                       capture_output=True, encoding='utf-8', errors='replace')
    try:
        arr = json.loads(r.stdout or '[]')
    except Exception as e:
        arr = []
        print('     解析失败:', e, '| stderr:', (r.stderr or '')[:200])
    by = {os.path.basename(x['dir']): x for x in arr}
    ok('① 正常干成 ⇒ verdictCode=done',
       by.get('done', {}).get('verdictCode') == 'done', json.dumps(by, ensure_ascii=False))
    ok('① 没正文没工具 ⇒ verdictCode=notdone',
       by.get('notdone', {}).get('verdictCode') == 'notdone')
    ok('① **中断收尾但干成了 ⇒ 仍是 done**（boss 22:46：中断不等于失败）',
       by.get('interrupted_but_done', {}).get('verdictCode') == 'done',
       json.dumps(by.get('interrupted_but_done', {}), ensure_ascii=False))
    ok('① 工具输出带 sid（插件按 sid 反查，不按路径）',
       all('sid' in x for x in arr) and len(arr) == 3)

    # 编码：Node 按 utf8 解，中文不能乱码
    node_test = os.path.join(tempfile.gettempdir(), '_sentinel_enc_test.js')
    with open(node_test, 'w', encoding='utf-8') as f:
        f.write("""
const { execFile } = require('child_process')
execFile(%r, [%r, '--json', %r], { encoding: 'utf8' }, (e, stdout) => {
  if (e) { console.log('ERR'); return }
  const a = JSON.parse(stdout.trim() || '[]')
  console.log(a[0] ? a[0].verdictCode + '|' + a[0].verdict : 'EMPTY')
})
""" % (PY, TOOL, dirs['done']))
    rn = subprocess.run(['node', node_test], capture_output=True, encoding='utf-8', errors='replace')
    out = (rn.stdout or '').strip()
    ok('① Node 读 Python 输出**中文不乱码**（stdout 强制 utf-8）',
       out.startswith('done|干成了'), '拿到：%r' % out)
    try:
        os.remove(node_test)
    except Exception:
        pass

# ── ② 插件：判据用 ASCII 码，不比中文 ──
idx = io.open(PLUGIN, encoding='utf-8').read()
ok('② 判据用 ASCII 的 verdictCode（Windows 下 GBK 会把中文变乱码）',
   "verdictCode === 'done'" in idx)
ok('② 不再用中文比判据',
   "verdict === '干成了'" not in idx)
ok('② 记流水时也用 verdictCode',
   "fin.verdictCode" in idx)

# ── ③ 中断要写进任务里（boss原话）──
ok('③ 中断写进任务：lastInterrupt 字段',
   'lastInterrupt' in idx)
ok('③ 中断**不算失败**（干成了就成功，只留痕）',
   re.search(r"if\s*\(_done\)\s*\{", idx) is not None
   and re.search(r"lastInterruptNote\s*=\s*'这次会话是", idx) is not None)
ok('③ 界面显示「上次中断」',
   '上次中断' in io.open(CLIENT, encoding='utf-8').read())

# ── ④ 没干成的才算未读（黄灯不白亮）──
ok('④ 未读统计用 sessionReallyFinished（没干成的不算）',
   re.search(r"if\s*\(!sessionReallyFinished\(sid,\s*finishMap\)\)\s*continue", idx) is not None)

# ── ⑤ 调度器并行（boss 22:46 查出来的根因：一个卡住不堵别人）──
ok('⑤ 调度是并行的（MAX_DISPATCH_CONCURRENCY）',
   'MAX_DISPATCH_CONCURRENCY' in idx and 'Promise.all(workers)' in idx)
ok('⑤ 并行时每条任务算自己的 patch（不共享，防竞态）',
   'const myPatch = {}' in idx)

print('')
print('通过 %d 条，失败 %d 条' % (PASS, FAIL))
sys.exit(1 if FAIL else 0)
