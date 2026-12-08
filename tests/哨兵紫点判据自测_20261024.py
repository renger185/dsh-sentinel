# -*- coding: utf-8 -*-
r"""哨兵 · 「紫点判据」自测（2026-10-24 01:5x）。

boss 2026-10-24 定的口径（原话）：
    「哨兵系统的图标里面闪紫点，应该是 5 个备用模型都有问题才闪。
     如果只是其中 1、2 个或 3 个的话，不用闪，因为我们有一个主模型是可以用的；
     如果其中有一个备用模型支持，那就 OK 了，说明有备份，
     而不是说中间有一两个有问题就全部都闪烁」
⇒ 判据 = **备用链上一个能用的都没有**（0 个）才闪；坏一两个不闪。

这个自测直接调两个脚本里的函数（不跑真探针、不碰生产文件）：
  ① 探针侧 `load_fallback_ids()`：只认 `全局配置.json` 的 `fallbacks`（不含主模型）
  ② 探针侧写状态：`fallback_total / fallback_bad / all_fallback_bad` 三个字段算得对
  ③ 巡检侧 `fallback_health()`：
       · 4/5 坏   → dot=0（还有 1 个能用）
       · 1/5 坏   → dot=0
       · 5/5 坏   → dot=1（真没退路）
       · 结果过期（>26 小时）→ dot=0
       · 探针没跑成（ok=false）→ dot=0
       · 老状态文件（没有 fallback_* 字段）→ 从明细 + 全局配置现算
  ④ 巡检写状态文件时带上 model_dot / fallback_*（前端据此决定闪不闪）

用法：python 哨兵紫点判据自测_20261024.py     退出码 0 = 全过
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
ROOT = os.path.abspath(os.path.join(HERE, '..'))
PATROL = os.path.join(ROOT, '哨兵巡检_20261019_1655.py')
PROBE = os.path.join(ROOT, '模型健康巡检_20261023.py')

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


def load(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def write_json(path, obj):
    with io.open(path, 'w', encoding='utf-8') as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)


FALLBACKS = [
    ('raccoon', 'sn-deepseek-v4-1-flash-1017'),
    ('raccoon', 'sn-sensenova-6-8-flash'),
    ('qoder', 'qfmodel'),
    ('our-free-model', 'deepseek-v4.1-flash-free'),
    ('our-free-model', 'opencode/deepseek-v4.1-flash-free'),
]


def now_text(delta_hours=0):
    t = datetime.datetime.now() + datetime.timedelta(hours=delta_hours)
    return t.strftime('%Y-%m-%d %H:%M:%S')


print('=== 哨兵 · 「5 个备用全坏才闪紫点」自测 ===')
print('')

tmp = tempfile.mkdtemp(prefix='sentinel_dot_')
try:
    cfg_file = os.path.join(tmp, '全局配置.json')
    status_file = os.path.join(tmp, '模型健康状态.json')
    write_json(cfg_file, {
        'primary': {'provider': 'minimax', 'model': 'MiniMax-M3.1-Flash'},
        'fallbacks': [{'provider': p, 'model': m, 'name': m} for p, m in FALLBACKS],
    })

    # ── ① 探针侧：备用链 id 只算 fallbacks（不含主模型） ──
    probe = load(PROBE, 'probe_mod')
    probe.CHAIN_CFG = cfg_file
    ids = probe.load_fallback_ids()
    ok('① 探针认出 5 个备用模型', len(ids) == 5, str(len(ids)))
    ok('①之二 备用链**不含主模型**（主模型不算备份）',
       'minimax/MiniMax-M3.1-Flash' not in ids, str(ids))
    ok('①之三 id 是 provider/model 形式（跟探针明细对齐）',
       'raccoon/sn-deepseek-v4-1-flash-1017' in ids, str(ids))

    # ── ② 巡检侧：紫点判据 ──
    patrol = load(PATROL, 'patrol_mod')
    patrol.MODEL_STATUS_FILE = status_file
    patrol.FALLBACK_CFG = cfg_file

    def write_status(bad_count, checked_at=None, ok_flag=True, keep_fields=True, probe_error=''):
        items = [{'id': '%s/%s' % FALLBACKS[i], 'state': 'HTTP_429', 'reason': '测试', 'prod': False}
                 for i in range(bad_count)]
        st = {
            'checked_at': checked_at or now_text(0),
            'ok': ok_flag,
            'probe_error': probe_error,
            'total': 5,
            'items': items,
        }
        if keep_fields:
            st.update({
                'fallback_total': 5,
                'fallback_bad': bad_count,
                'fallback_ok': 5 - bad_count,
                'all_fallback_bad': bad_count >= 5,
            })
        write_json(status_file, st)

    write_status(4)
    dot, total, bad = patrol.fallback_health()
    ok('② 坏 4/5（还剩 1 个能用）→ **不闪**', dot == 0, 'dot=%d total=%d bad=%d' % (dot, total, bad))
    ok('②之二 同时报出「5 个里坏 4 个」', total == 5 and bad == 4, 'total=%d bad=%d' % (total, bad))

    write_status(1)
    dot, total, bad = patrol.fallback_health()
    ok('②之三 坏 1/5 → **不闪**（boss：一两个不用闪）', dot == 0, 'dot=%d' % dot)

    write_status(5)
    dot, total, bad = patrol.fallback_health()
    ok('②之四 坏 5/5 → **闪**（真没退路）', dot == 1, 'dot=%d' % dot)

    write_status(5, checked_at=now_text(-30))
    dot, _, _ = patrol.fallback_health()
    ok('②之五 体检结果过期（30 小时前）→ 不闪', dot == 0, 'dot=%d' % dot)

    write_status(5, ok_flag=False, probe_error='网关不通')
    dot, _, _ = patrol.fallback_health()
    ok('②之六 探针没跑成 → 不闪（不拿「读不到」当「全坏了」）', dot == 0, 'dot=%d' % dot)

    write_status(5, keep_fields=False)
    dot, total, bad = patrol.fallback_health()
    ok('②之七 老状态文件（没 fallback_* 字段）→ 从明细现算，仍然闪',
       dot == 1 and total == 5 and bad == 5, 'dot=%d total=%d bad=%d' % (dot, total, bad))
    write_status(3, keep_fields=False)
    dot, total, bad = patrol.fallback_health()
    ok('②之八 老状态文件 + 只坏 3 个 → 不闪', dot == 0 and bad == 3, 'dot=%d bad=%d' % (dot, bad))

    os.remove(status_file)
    dot, total, bad = patrol.fallback_health()
    ok('②之九 状态文件不存在 → 不闪（不乱报警）', dot == 0, 'dot=%d' % dot)

    # ── ③ 巡检写状态：带 model_dot / fallback_* ──
    src = io.open(PATROL, encoding='utf-8').read()
    ok('③ 巡检状态文件里有 model_dot 字段', '"model_dot":' in src)
    ok('③之二 巡检状态文件里有 fallback_total / fallback_bad / fallback_ok',
       '"fallback_total":' in src and '"fallback_bad":' in src and '"fallback_ok":' in src)
    ok('③之三 巡检主流程真的调了 fallback_health()',
       'model_dot, fb_total, fb_bad = fallback_health()' in src)
    ok('③之四 报告里会说清「闪不闪紫点」',
       '闪紫点' in src and '不闪紫点' in src)

    # ── ④ 探针写状态：带备用链统计 ──
    psrc = io.open(PROBE, encoding='utf-8').read()
    ok('④ 探针状态文件里有 fallback_total / fallback_bad / all_fallback_bad',
       '"fallback_total": len(fb_ids)' in psrc
       and '"fallback_bad": len(fb_bad)' in psrc
       and '"all_fallback_bad": all_fb_bad' in psrc)
    ok('④之二 探针报告里写了「备用链还剩几个能用」', '备用链（%d 个）' in psrc)
finally:
    shutil.rmtree(tmp, ignore_errors=True)

print('')
print('通过 %d 条，失败 %d 条' % (PASS, FAIL))
sys.exit(1 if FAIL else 0)
