# -*- coding: utf-8 -*-
r"""哨兵 · 「该跑没跑」误报（红图标）判据自测（2026-10-24 10:0x）。

boss 2026-10-24 09:39 问：
    「现在哨兵报红色图标是哪里出了问题？按正常来讲，只有任务中断的时候、
     没有跑完的时候才会显示。」

【实测根因】
    09:33 boss重启了 DSH ⇒ 哨兵派发器启动时补跑两条已过点的任务
    （09:05 每日巡检 / 09:30 产业链节点巡检），09:34 同时开跑。
    巡检脚本 09:36 算「该跑没跑」时，这两条**正在跑、还没记账**
    ⇒ 被判成"到点没跑" ⇒ 状态文件 bad=2 ⇒ 图标变红（误报）。
    实际上两条 09:37 / 09:38 都跑成功了。

【修法（两条）】
    ① 判据：**正在跑的不算漏跑**；另外给 **30 分钟宽限**（刚到点的别急着报）。
    ② 自愈：任务后来跑成功了，就把状态里那条「该跑没跑」撤掉（否则要红到明天）。

本自测覆盖 ①（判据），② 在 `哨兵误报红图标自愈自测_20261024.mjs` 里测。

⚠️⚠️ 2026-10-28 00:3x 修（跨午夜 bug，实测踩出来的）：
    原来用例时刻按**真实时钟**算（`now - 40分钟`）。
    **跨午夜就废了**：00:29 时，40 分钟前是**昨天 23:49**
    ⇒ 判据里「今天到点没跑」判它「还没到点」⇒ 用例①必然失败。
    ⇒ 而且这种红**跟被测代码无关**（是自测自己的坑）⇒ 每天 00:00~00:30 都会红一次。
    ⇒ 正解：**把判据里的「现在」固定住**（替换 `mod.datetime.datetime.now`），
      让自测在一个**可控的时钟**下跑 ⇒ 任何时间跑结果都一样。

用法：python 哨兵误报红图标判据自测_20261024.py     退出码 0 = 全过
"""
import datetime
import importlib.util
import io
import json
import os
import shutil
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
LEDGER = os.path.abspath(os.path.join(HERE, '..', '哨兵总账_20261019_1645.py'))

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


def load_mod(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


print('=== 哨兵 · 「该跑没跑」误报判据自测 ===')
print('')

tmp = tempfile.mkdtemp(prefix='sentinel_missed_')
try:
    mod = load_mod(LEDGER, 'ledger_mod')
    mod.HERE = tmp

    def write_tasks(items):
        with io.open(os.path.join(tmp, '哨兵任务.json'), 'w', encoding='utf-8') as f:
            json.dump({'items': items}, f, ensure_ascii=False, indent=2)

    # ⚠️⚠️ 2026-10-28 00:3x：**把判据里的「现在」固定住**（跨午夜也准）
    _FAKE_NOW = datetime.datetime.now().replace(hour=10, minute=0, second=0, microsecond=0)

    class _FakeDT(datetime.datetime):
        @classmethod
        def now(cls, tz=None):
            return _FAKE_NOW

    # ⚠️ 只替换 **模块对象**（判据里写的是 datetime.datetime.now()）
    #   ⇒ 直接替换 mod.datetime 会让 datetime.datetime 整个消失（第一版踩了）。
    #   ⇒ 用一个「假 datetime 模块」顶上：它有 .datetime 这个属性。
    import types as _types
    _fake_mod = _types.ModuleType('datetime')
    _fake_mod.datetime = _FakeDT
    _fake_mod.timedelta = datetime.timedelta
    _fake_mod.date = datetime.date
    _fake_mod.time = datetime.time
    mod.datetime = _fake_mod

    def hm(minutes_ago):
        """N 分钟前的时刻（相对**固定的现在**）⇒ 跨午夜也准。"""
        t = _FAKE_NOW - datetime.timedelta(minutes=minutes_ago)
        return t.strftime('%H:%M')

    def today():
        return _FAKE_NOW.strftime('%Y-%m-%d')

    def yesterday():
        return (_FAKE_NOW - datetime.timedelta(days=1)).strftime('%Y-%m-%d')

    def base(tid, at, **kw):
        row = {
            'id': tid, 'title': tid, 'prompt': '跑一下', 'enabled': True,
            'at': at, 'runKind': 'daily', 'mode': 'daily',
            'lastRunDate': yesterday(), 'lastRunAt': yesterday() + ' 09:00:00',
            'running': False,
        }
        row.update(kw)
        return row

    # 把 Windows/DSH 两路喂空，只测哨兵这一路（避免真去问系统任务）
    # ⚠️ 总账「一条都没有」会直接返回 None（设计如此），所以放一条假登记占位
    mod.load_registry = lambda: {'items': [{'id': '__placeholder__', 'source': 'DSH', 'alive': True}]}
    mod.collect_win_tasks = lambda: []
    mod.collect_dsh_tasks = lambda: []

    cases = [
        # ⚠️ 2026-10-24 10:4x：宽限改成 30 分钟（boss口径「中断超过 30 分钟才预警」）
        base('case_missed', hm(40)),                                  # 该报
        base('case_running', hm(40), running=True),                    # 正在跑 → 不报
        base('case_grace', hm(20)),                                    # 30 分钟宽限内 → 不报
        base('case_done', hm(40), lastRunDate=today()),                 # 今天跑过了 → 不报
        base('case_disabled', hm(40), enabled=False),                  # 停用 → 不报
        base('case_range', hm(40), runKind='range'),                   # 区间型 → 不报
    ]
    write_tasks(cases)
    d = mod.diff_ledger()
    missed = {str(x.get('id')) for x in (d.get('own_missed_today') or [])}
    print('  算出的「该跑没跑」：%s' % sorted(missed))
    ok('① 到点 40 分钟还没跑 → 报（真漏跑要能报出来）', 'case_missed' in missed)
    ok('② **正在跑的**不算漏跑（本次红图标的直接原因）', 'case_running' not in missed)
    ok('③ 刚到点 20 分钟 → 在 30 分钟宽限内，不报', 'case_grace' not in missed)
    ok('④ 今天已经跑过 → 不报', 'case_done' not in missed)
    ok('⑤ 已停用的 → 不报（停用是人的决定）', 'case_disabled' not in missed)
    ok('⑥ 区间/间隔型 → 不报（一天跑很多轮）', 'case_range' not in missed)

    # 采集器要把 running 字段带出来（判据靠它）
    rows = mod.collect_sentinel_own_tasks()
    got = {r['id']: r for r in rows}
    ok('⑦ 采集器带出 running 字段', 'running' in (got.get('case_running') or {}))
    ok('⑦之二 running 值跟任务一致',
       bool((got.get('case_running') or {}).get('running')) is True
       and bool((got.get('case_missed') or {}).get('running')) is False)

    # 宽限线本身：29 分钟不报 / 31 分钟报（边界的另一侧）
    write_tasks([base('case_29', hm(29)), base('case_31', hm(31))])
    d2 = mod.diff_ledger()
    m2 = {str(x.get('id')) for x in (d2.get('own_missed_today') or [])}
    ok('⑧ 宽限 29 分钟 → 不报', 'case_29' not in m2)
    ok('⑨ 宽限 31 分钟 → 报', 'case_31' in m2)
finally:
    shutil.rmtree(tmp, ignore_errors=True)

print('')
print('通过 %d 条，失败 %d 条' % (PASS, FAIL))
sys.exit(1 if FAIL else 0)
