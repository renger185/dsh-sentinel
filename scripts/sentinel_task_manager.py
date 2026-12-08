#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
哨兵任务管理脚本 · 2026-11-19
直接读写 <WORKSPACE_ROOT>/管理/哨兵系统/哨兵任务.json
解决 schedule_list 查不到、schedule_edit 改不了的问题

频次判断规则（2026-11-19 boss定）：
  - 建任务时根据参数自动推断频次，不一律写 daily
  - 有 onDate  => once（一次性）
  - 有 weekdays => weekly
  - 有 months   => monthly
  - 明确指定 trade => trade（仅交易日）
  - 什么都没给   => daily（默认）
"""

import json
import os
import sys
from datetime import datetime
from pathlib import Path

TASKS_FILE = Path(r"<WORKSPACE_ROOT>/管理/哨兵系统/哨兵任务.json")
BACKUP_DIR = Path(r"<WORKSPACE_ROOT>/管理/哨兵系统/backup_tasks")
BACKUP_DIR.mkdir(parents=True, exist_ok=True)


def infer_mode(**kwargs):
    """
    频次推断：根据传入的调度参数推断正确的 mode。

    参数：
      - explicit_mode: 用户明确指定的 mode（优先级最高）
      - on_date: 指定日期（有 => once）
      - weekdays: 周几列表（有 => weekly）
      - months/month_days: 月份（有 => monthly）
      - trade: 是否交易日模式

    返回：
      mode 字符串 + 需要补充的字段
    """
    explicit = kwargs.get('explicit_mode')
    if explicit:
        return explicit, {}

    on_date = kwargs.get('on_date')
    weekdays = kwargs.get('weekdays')
    months = kwargs.get('months')
    month_days = kwargs.get('month_days')
    trade = kwargs.get('trade', False)

    if on_date:
        return 'once', {'onDate': on_date}

    if weekdays:
        if isinstance(weekdays, str):
            weekdays = [x.strip() for x in weekdays.split(',') if x.strip()]
        return 'weekly', {'weekdays': [int(x) for x in weekdays]}

    if months or month_days:
        ms = [x.strip() for x in months.split(',')] if isinstance(months, str) else (months or [])
        mds = [x.strip() for x in month_days.split(',')] if isinstance(month_days, str) else (month_days or [])
        return 'monthly', {'months': ms, 'monthDays': mds}

    if trade:
        return 'trade', {}

    return 'daily', {}


def load_tasks():
    with open(TASKS_FILE, 'r', encoding='utf-8-sig') as f:
        return json.load(f)


def save_tasks(data):
    # 先写临时文件，再原子替换
    tmp = TASKS_FILE.with_suffix('.tmp')
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    # 备份当前版本
    stamp = datetime.now().strftime('%Y%m%d_%H%M%S')
    bak = BACKUP_DIR / f"哨兵任务_{stamp}.json"
    if TASKS_FILE.exists():
        import shutil
        shutil.copy2(TASKS_FILE, bak)
    # 原子替换
    os.replace(tmp, TASKS_FILE)
    data['updatedAt'] = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    print(f"[OK] 已保存，备份：{bak.name}")


def is_task_expired(t):
    """判断任务是否过期（一次性任务跑完、已禁用、或过期的 onDate）"""
    # 禁用的任务归入过期/停用组
    if not t.get('enabled', True):
        return True
    
    mode = t.get('mode', '')
    # once 模式且已跑完（有 lastRunAt 且有 onDate 且 onDate <= 今天）
    if mode == 'once':
        on_date = t.get('onDate', '')
        if on_date and t.get('lastRunAt'):
            try:
                from datetime import datetime
                od = datetime.strptime(on_date, '%Y-%m-%d').date()
                if od < datetime.now().date():
                    return True
            except:
                pass
        # once 但从未跑过，检查 onDate 是否已过
        if on_date:
            try:
                from datetime import datetime
                od = datetime.strptime(on_date, '%Y-%m-%d').date()
                if od < datetime.now().date():
                    return True
            except:
                pass
    
    return False


def list_tasks(args=None):
    data = load_tasks()
    items = data.get('items', [])
    if not items:
        print("[EMPTY] 任务表为空")
        return

    # 过滤：只看包含关键词的
    keyword = args.keyword if args and args.keyword else None
    if keyword:
        items = [t for t in items if keyword in t.get('id', '') or keyword in t.get('title', '')]

    # 分组：活跃任务 vs 过期/停用任务
    active = []
    expired = []
    for t in items:
        if is_task_expired(t):
            expired.append(t)
        else:
            active.append(t)

    # 排序：活跃任务按 mode 优先级，过期任务放最后
    mode_order = {'trade': 0, 'daily': 1, 'weekly': 2, 'monthly': 3, 'once': 4, 'range': 5, 'interval': 6}
    
    def sort_key(t):
        m = t.get('mode', '')
        return (mode_order.get(m, 99), t.get('at', ''))
    
    active.sort(key=sort_key)
    expired.sort(key=sort_key)

    total = len(active) + len(expired)
    print(f"[LIST] 共 {total} 条任务（活跃 {len(active)}，过期/停用 {len(expired)}）:\n")

    # 先打印活跃任务
    idx = 0
    for t in active:
        idx += 1
        mode = t.get('mode', '?')
        at = t.get('at', '?')
        wds = t.get('weekdays', [])
        wd_str = f" 周{','.join(map(str,wds))}" if wds else ""
        cwd = t.get('cwd', '')
        last = t.get('lastRunAt', '从未')
        print(f"  {idx:2d}. [ON] {t['id']}")
        print(f"      时间: {mode} {at}  目录: {cwd}")
        print(f"      最近运行: {last}")
        if t.get('lastError'):
            print(f"      错误: {t['lastError'][:80]}...")
        print()

    # 再打印过期/停用任务（灰色标识）
    if expired:
        print("  " + "=" * 50)
        print("  [EXPIRED] 过期/停用任务（放最下面）：")
        print("  " + "=" * 50)
        for t in expired:
            idx += 1
            mode = t.get('mode', '?')
            at = t.get('at', '?')
            wds = t.get('weekdays', [])
            wd_str = f" 周{','.join(map(str,wds))}" if wds else ""
            cwd = t.get('cwd', '')
            last = t.get('lastRunAt', '从未')
            status = "[OFF]" if not t.get('enabled', True) else "[ON]"
            print(f"  {idx:2d}. {status} {t['id']}  <<过期/停用>>")
            print(f"      时间: {mode} {at}  目录: {cwd}")
            print(f"      最近运行: {last}")
            if t.get('lastError'):
                print(f"      错误: {t['lastError'][:80]}...")
            print()


def delete_tasks(args):
    if not args.ids:
        print("[ERR] 请指定要删除的任务 ID（用逗号分隔）")
        return

    ids_to_delete = [x.strip() for x in args.ids.split(',')]
    data = load_tasks()
    items = data.get('items', [])
    original_count = len(items)

    new_items = [t for t in items if t['id'] not in ids_to_delete]
    deleted = original_count - len(new_items)

    if deleted == 0:
        print(f"[WARN] 没找到匹配的任务：{ids_to_delete}")
        return

    data['items'] = new_items
    save_tasks(data)
    print(f"[DEL] 已删除 {deleted} 条任务：{ids_to_delete}")


def enable_tasks(args):
    if not args.ids:
        print("[ERR] 请指定要启用/禁用的任务 ID")
        return

    ids = [x.strip() for x in args.ids.split(',')]
    enabled = args.enable if hasattr(args, 'enable') else True
    data = load_tasks()
    items = data.get('items', [])

    count = 0
    for t in items:
        if t['id'] in ids:
            t['enabled'] = enabled
            count += 1

    if count == 0:
        print(f"[WARN] 没找到匹配的任务：{ids}")
        return

    save_tasks(data)
    action = "启用" if enabled else "禁用"
    print(f"[OK] 已{action} {count} 条任务：{ids}")


def update_task(args):
    """更新任务的字段，如时间、提示词等"""
    if not args.id:
        print("[ERR] 请指定任务 ID")
        return

    data = load_tasks()
    items = data.get('items', [])
    target = None
    for t in items:
        if t['id'] == args.id:
            target = t
            break

    if not target:
        print(f"❌ 找不到任务：{args.id}")
        return

    # 可更新的字段
    fields = ['at', 'prompt', 'cwd', 'enabled', 'mode', 'weekdays', 'skipLunch', 'intervalMinutes', 'timeFrom', 'timeTo', 'runKind']
    updated = []
    for f in fields:
        if hasattr(args, f) and getattr(args, f) is not None:
            val = getattr(args, f)
            if f == 'weekdays':
                val = [int(x) for x in val.split(',')]
            elif f in ['intervalMinutes']:
                val = int(val)
            target[f] = val
            updated.append(f"{f}={val}")

    if not updated:
        print("[WARN] 没有指定要更新的字段")
        return

    save_tasks(data)
    print("[OK] 已更新任务 " + args.id)


def verify_task(args):
    """验证某任务是否真落盘"""
    if not args.id:
        print("[ERR] 请指定任务 ID")
        return

    data = load_tasks()
    items = data.get('items', [])
    for t in items:
        if args.id in t['id'] or args.id in t.get('title', ''):
            print("[OK] 任务存在于哨兵任务表：")
            # 避免 gbk 编码问题，只打印关键字段
            key_fields = ['id', 'title', 'mode', 'at', 'runKind', 'intervalMinutes', 'timeFrom', 'timeTo', 'skipLunch', 'cwd', 'enabled', 'createdAt', 'lastRunAt']
            for k in key_fields:
                if k in t:
                    print(f"  {k}: {t[k]}")
            return

    print(f"[ERR] 哨兵任务表里找不到：{args.id}")


# ============ 任务组：交易时段自定义时间点 ============
# 命名规则：组名 + "·" + 时间点，如 "股票盘中行情监控·10:00"
GROUP_PREFIX = "股票盘中行情监控"
GROUP_CONFIG_FILE = Path(r"<WORKSPACE_ROOT>/管理/哨兵系统/盘中行情监控组配置.json")
DEFAULT_TIMES = ["10:00", "11:00", "13:30", "15:00"]
GROUP_CWD = r"<WORKSPACE_ROOT>\研究"
GROUP_PROMPT_TEMPLATE = """股票盘中行情监控（{time_point} 触发，仅交易日）。执行以下步骤：
1. 用 westock 拉取实时数据：
   - 主要指数：上证(sh000001)/深证(sz399001)/创业板(sz399006)/科创50(sh000688)/沪深300(sh000300)/中证500(sh000905)/中证1000(sh000852)
   - 热门板块排行：westock hot sector（看前20板块涨跌幅排名）
   - 热门个股：westock hot stock（看前20个股异动）
2. 判断当下市场情绪（进攻/防御/观望）和结构性方向（哪些板块强/弱、资金流向）。
3. 输出简明快照给boss：结论先行（一句话定调）-> 大盘/板块/资金三段 -> 机会与风险清单。
4. 极端情况（大盘单边跌超2%、涨停家数骤降、核心权重崩盘）单独标注需boss注意。

【本次触发时段：{time_point}】
- 10:00 开盘半小时：观察开盘后的真实成交与强弱，定调当日开局情绪
- 11:00 上午盘中：跟踪板块强弱变化与个股异动
- 13:30 午后盘中：对比上午收盘，看是否有变盘/板块切换/尾盘资金动向
- 15:00 收盘：全天完整复盘，开盘->上午->下午演变，板块强弱总结，明日展望

【注意】每次输出都要带时间戳，方便boss对比不同时点的变化。"""


def _group_task_id(time_point):
    return f"{GROUP_PREFIX}·{time_point}"


def _group_tasks_from_items(items):
    """从任务列表提取该组的实际任务，配置不再作为哨兵任务保存。
    兼容识别 `·` 和 `-` 两种分隔符，防止手动建 `-` 产生野任务。"""
    return [t for t in items if t.get('id', '').startswith(GROUP_PREFIX + "·")
                                      or t.get('id', '').startswith(GROUP_PREFIX + "-")]


def _get_group_meta(data):
    """读取独立组配置，不再向哨兵任务表写入配置条目。"""
    if not GROUP_CONFIG_FILE.exists():
        return DEFAULT_TIMES
    try:
        config = json.loads(GROUP_CONFIG_FILE.read_text(encoding='utf-8-sig'))
        times = config.get('times', DEFAULT_TIMES)
        return [str(t).strip() for t in times if str(t).strip()]
    except (OSError, ValueError, TypeError):
        return DEFAULT_TIMES


def _save_group_meta(data, time_points):
    """保存组配置到独立文件，不污染哨兵任务列表。"""
    old = _get_group_meta(data)
    if old == time_points and GROUP_CONFIG_FILE.exists():
        return False
    payload = {
        'group': GROUP_PREFIX,
        'times': time_points,
        'updatedAt': datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
    }
    GROUP_CONFIG_FILE.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    return True


def group_create(args):
    """创建/同步任务组：按给定时间点创建 trade 模式任务，并保存组配置"""
    times = args.times if args.times else _get_group_meta(load_tasks())
    if isinstance(times, str):
        times = [t.strip() for t in times.split(',') if t.strip()]

    data = load_tasks()
    items = data.get('items', [])

    created = 0
    updated = 0
    for tp in times:
        task_id = _group_task_id(tp)
        # 查找是否已存在
        existing = None
        for t in items:
            if t['id'] == task_id:
                existing = t
                break

        prompt = GROUP_PROMPT_TEMPLATE.format(time_point=tp)
        task_data = {
            "id": task_id,
            "title": task_id,
            "prompt": prompt,
            "at": tp,
            "runKind": "daily",
            "mode": "trade",          # 仅交易日触发
            "timeFrom": "",
            "timeTo": "",
            "intervalMinutes": 0,
            "skipLunch": False,
            "cwd": GROUP_CWD,
            "fromScript": "",
            "enabled": True,
            "createdAt": datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
            "lastRunDate": "",
            "lastRunAt": "",
            "lastSessionId": "",
            "needsCatchUp": False,
            "lastError": "",
            "lastSkip": "",
            "lastSkipSlot": "",
            "lastSlot": "",
            "lastDoneAt": "",
            "runs": [],
            "runningSessionId": "",
            "runningSince": "",
            "running": False,
            "lastUsedModel": "",
            "modelTried": [],
            "lastInterrupt": "",
            "lastInterruptAt": "",
            "lastInterruptNote": "",
            "lastDispatchAt": 0,
            "lastDispatchSid": "",
        }

        if existing:
            # 更新现有任务的关键字段
            for k, v in task_data.items():
                existing[k] = v
            updated += 1
        else:
            items.append(task_data)
            created += 1

    # 保存组配置（时间点列表）
    meta_changed = _save_group_meta(data, times)

    if created or updated or meta_changed:
        save_tasks(data)
        print(f"[OK] 任务组同步完成：新建 {created} 条，更新 {updated} 条，时间点：{times}")
    else:
        print("[OK] 任务组已是最新，无需变更")

    # 列出当前组内任务
    group_items = _group_tasks_from_items(data.get('items', []))
    print(f"\n当前组内 {len(group_items)} 条任务：")
    for t in sorted(group_items, key=lambda x: x['at']):
        print(f"  [ON] {t['id']}  trade {t['at']}")


def group_delete(args):
    """删除任务组的所有任务；组配置单独保存，不作为任务删除。"""
    data = load_tasks()
    items = data.get('items', [])

    group_items = _group_tasks_from_items(items)
    if not group_items:
        print("[OK] 任务组不存在，无需删除")
        return

    print(f"将删除任务组全部 {len(group_items)} 条任务：")
    for t in group_items:
        print(f"  - {t['id']}")

    if args.yes:
        confirm = 'y'
    else:
        confirm = input("确认删除整组？(y/N): ").strip().lower()

    if confirm == 'y':
        new_items = [t for t in items if not t.get('id', '').startswith(GROUP_PREFIX + "·")]
        data['items'] = new_items
        save_tasks(data)
        print("[OK] 任务组已整组删除")
    else:
        print("[CANCEL] 已取消")


def group_list(args):
    """列出任务组任务（含组配置）"""
    data = load_tasks()
    items = data.get('items', [])
    group_items = _group_tasks_from_items(items)
    meta_times = _get_group_meta(data)

    if not group_items:
        print("[EMPTY] 任务组为空")
        return

    print(f"[LIST] 任务组 {GROUP_PREFIX} 共 {len(group_items)} 条任务（组配置：{meta_times}）：\n")
    for t in sorted(group_items, key=lambda x: x['at']):
        status = "[ON]" if t.get('enabled') else "[OFF]"
        last = t.get('lastRunAt', '从未')
        print(f"  {status} {t['id']}  trade {t['at']}  最近运行: {last}")


def group_enable(args):
    """启用/禁用任务组"""
    if not args.enable:
        print("[ERR] 请指定 --enable true/false")
        return

    enable_bool = args.enable == 'true'

    data = load_tasks()
    items = data.get('items', [])
    group_items = _group_tasks_from_items(items)

    for t in group_items:
        t['enabled'] = enable_bool

    save_tasks(data)
    action = "启用" if enable_bool else "禁用"
    print(f"[OK] 已{action} 任务组全部 {len(group_items)} 条任务")


def group_rename(args):
    """改组名并迁移实际任务，保留运行记录，不生成配置任务。"""
    global GROUP_PREFIX

    new_name = args.new_name.strip()
    if not new_name or '·' in new_name:
        print("[ERR] 新组名不能包含 '·'")
        return

    data = load_tasks()
    items = data.get('items', [])
    old_prefix = GROUP_PREFIX
    # 兼容从旧组名迁移：保留已有任务的运行记录，不删除重建。
    if not any(t.get('id', '').startswith(old_prefix + '·') for t in items):
        for t in items:
            if t.get('id', '').startswith('盘中快照·'):
                old_prefix = '盘中快照'
                break
    migrated = 0

    for t in items:
        task_id = t.get('id', '')
        if task_id.startswith(old_prefix + '·'):
            suffix = task_id[len(old_prefix) + 1:]
            if suffix == '组配置':
                continue
            t['id'] = new_name + '·' + suffix
            t['title'] = t['id']
            t['prompt'] = GROUP_PROMPT_TEMPLATE.format(time_point=suffix)
            migrated += 1

    # 历史遗留的配置条目不再进入实际任务表。
    data['items'] = [t for t in items if t.get('id') not in {
        old_prefix + '·组配置', new_name + '·组配置'}]

    if not migrated:
        print("[WARN] 没有找到需要迁移的任务")
        return

    GROUP_PREFIX = new_name
    save_tasks(data)
    print(f"[OK] 已将 {migrated} 条任务从 {old_prefix} 迁移到 {new_name}，运行记录已保留")


def group_update_times(args):
    """更新任务组的时间点（增/删/改）"""
    if not args.times:
        print("[ERR] 请指定新的时间点列表，逗号分隔，如 10:30,11:30,14:00,15:00")
        return

    new_times = [t.strip() for t in args.times.split(',') if t.strip()]
    data = load_tasks()
    items = data.get('items', [])
    group_items = _group_tasks_from_items(items)

    # 找出要删除的（旧有但不在新列表）
    old_times = {t['at'] for t in group_items}
    new_time_set = set(new_times)

    to_delete_ids = [t['id'] for t in group_items if t['at'] not in new_time_set]
    to_create_times = [tp for tp in new_times if tp not in old_times]

    # 删除
    if to_delete_ids:
        items = [t for t in items if t['id'] not in to_delete_ids]
        print(f"[DEL] 删除 {len(to_delete_ids)} 条：{to_delete_ids}")

    # 新建/保留
    created = 0
    for tp in to_create_times:
        task_id = _group_task_id(tp)
        prompt = GROUP_PROMPT_TEMPLATE.format(time_point=tp)
        task_data = {
            "id": task_id,
            "title": task_id,
            "prompt": prompt,
            "at": tp,
            "runKind": "daily",
            "mode": "trade",
            "timeFrom": "",
            "timeTo": "",
            "intervalMinutes": 0,
            "skipLunch": False,
            "cwd": GROUP_CWD,
            "fromScript": "",
            "enabled": True,
            "createdAt": datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
            "lastRunDate": "",
            "lastRunAt": "",
            "lastSessionId": "",
            "needsCatchUp": False,
            "lastError": "",
            "lastSkip": "",
            "lastSkipSlot": "",
            "lastSlot": "",
            "lastDoneAt": "",
            "runs": [],
            "runningSessionId": "",
            "runningSince": "",
            "running": False,
            "lastUsedModel": "",
            "modelTried": [],
            "lastInterrupt": "",
            "lastInterruptAt": "",
            "lastInterruptNote": "",
            "lastDispatchAt": 0,
            "lastDispatchSid": "",
        }
        items.append(task_data)
        created += 1

    # 保存组配置（时间点列表）
    meta_changed = _save_group_meta(data, new_times)

    if created or to_delete_ids or meta_changed:
        data['items'] = items
        save_tasks(data)
        print(f"[OK] 任务组时间点已更新：新增 {created} 条，删除 {len(to_delete_ids)} 条")
    else:
        print("[OK] 时间点列表无变化")

    # 显示最新列表
    final_items = _group_tasks_from_items(data.get('items', []))
    print(f"\n当前组内 {len(final_items)} 条任务：")
    for t in sorted(final_items, key=lambda x: x['at']):
        print(f"  [ON] {t['id']}  trade {t['at']}")


def cleanup_merged(args):
    """清理旧的 4 条分时任务，保留合并版"""
    # 旧版 ID 模式
    old_patterns = [
        "盘中哨兵·10:30盘面快照",
        "盘中哨兵·11:30盘面快照",
        "盘中哨兵·14:00盘面快照",
        "盘中哨兵·15:00收盘快照",
    ]
    keep_id = "盘中哨兵·交易时段每小时快照"

    data = load_tasks()
    items = data.get('items', [])

    to_delete = [t for t in items if t['id'] in old_patterns]
    to_keep = [t for t in items if t['id'] == keep_id]

    if not to_delete:
        print("[OK] 旧版任务已不存在，无需清理")
        return

    if not to_keep:
        print("[WARN] 合并版任务不存在，不删除旧版以防万一")
        return

    print(f"将删除 {len(to_delete)} 条旧版任务：")
    for t in to_delete:
        print(f"  - {t['id']}")

    if args.yes:
        confirm = 'y'
    else:
        confirm = input("确认删除？(y/N): ").strip().lower()

    if confirm == 'y':
        new_items = [t for t in items if t['id'] not in old_patterns]
        data['items'] = new_items
        save_tasks(data)
        print("[OK] 清理完成，仅保留合并版")
    else:
        print("[CANCEL] 已取消")


def merge_to_single(args):
    """将任务组的多条分时任务合并为单条多时点任务。

    适用场景：业务逻辑相同、只是不同时间点触发的任务（如盘中监控），
    不应拆成 N 条独立任务，应合并为一条 runKind=times 的任务。

    用法：
        sentinel_task_manager.py merge-single --id "股票盘中行情监控"
        sentinel_task_manager.py merge-single --id "股票盘中行情监控" --prompt "自定义提示词"

    行为：
        1. 收集以 --id 为组前缀、带 ·/- 分隔符的全部组任务
        2. 提取所有时间点，删除组任务
        3. 新建一条 runKind=times、mode=trade 的单任务，继承首条组任务的 prompt（除非 --prompt 覆盖）
        4. 保留各组任务的历史运行记录（合并入 runs 列表）
    """
    group_prefix = args.id
    data = load_tasks()
    items = data.get('items', [])

    group_items = [t for t in items
                   if t.get('id', '').startswith(group_prefix + "·")
                   or t.get('id', '').startswith(group_prefix + "-")]

    if not group_items:
        print(f"[ERR] 未找到组任务（前缀：{group_prefix}· 或 {group_prefix}-）")
        return

    # 提取时间点（去重、排序）
    times = sorted({t['at'] for t in group_items})
    if len(times) < 2:
        print(f"[WARN] 组任务仅 {len(times)} 个时间点，无需合并。当前时间点：{times}")
        return

    # 取首条组任务的 prompt 作为合并任务的 prompt
    base_prompt = group_items[0]['prompt']
    if args.prompt:
        base_prompt = args.prompt

    # 合并历史运行记录
    merged_runs = []
    for t in sorted(group_items, key=lambda x: x.get('createdAt', '')):
        merged_runs.extend(t.get('runs', []))
    merged_runs.sort(key=lambda r: r.get('at', ''))

    # 删除组任务，插入合并后的单任务
    new_items = [t for t in items if t not in group_items]

    merged_task = {
        "id": group_prefix,
        "title": group_prefix,
        "prompt": base_prompt,
        "at": times[0],
        "runKind": "times",
        "mode": "trade",
        "times": times,
        "timeFrom": "",
        "timeTo": "",
        "intervalMinutes": 0,
        "skipLunch": False,
        "cwd": group_items[0].get('cwd', r"<WORKSPACE_ROOT>\研究"),
        "fromScript": "",
        "enabled": True,
        "createdAt": datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
        "lastRunDate": "",
        "lastRunAt": "",
        "lastSessionId": "",
        "needsCatchUp": False,
        "lastError": "",
        "lastSkip": "",
        "lastSkipSlot": "",
        "lastSlot": "",
        "lastDoneAt": "",
        "runs": merged_runs,
        "runningSessionId": "",
        "runningSince": "",
        "running": False,
        "lastUsedModel": "",
        "modelTried": [],
        "lastInterrupt": "",
        "lastInterruptAt": "",
        "lastInterruptNote": "",
        "lastDispatchAt": 0,
        "lastDispatchSid": "",
    }
    new_items.append(merged_task)

    data['items'] = new_items
    data['updatedAt'] = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    save_tasks(data)

    # 清理组配置文件（如果存在）
    if GROUP_CONFIG_FILE.exists():
        try:
            GROUP_CONFIG_FILE.unlink()
        except OSError:
            pass

    print(f"[OK] 已合并 {len(group_items)} 条组任务 → 单条多时点任务")
    print(f"  任务ID：{group_prefix}")
    print(f"  时间点：{times}")
    print(f"  历史记录：{len(merged_runs)} 条运行记录已保留")
    print(f"  已清理组配置：{GROUP_CONFIG_FILE}")


def create_task(args):
    """创建单条哨兵任务，频次根据参数自动推断（不一律写 daily）"""
    if not args.id or not args.prompt:
        print("[ERR] 需要 --id 和 --prompt")
        return

    mode, extra = infer_mode(
        explicit_mode=args.mode,
        on_date=args.on_date,
        weekdays=args.weekdays,
        months=args.months,
        month_days=args.month_days,
        trade=args.trade,
    )

    at = args.at or "09:00"
    cwd = args.cwd or r"<WORKSPACE_ROOT>\研究"

    task_data = {
        "id": args.id,
        "title": args.title or args.id,
        "prompt": args.prompt,
        "at": at,
        "runKind": "daily",
        "mode": mode,
        "timeFrom": "",
        "timeTo": "",
        "intervalMinutes": 0,
        "skipLunch": False,
        "cwd": cwd,
        "fromScript": "",
        "enabled": True,
        "createdAt": datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
        "lastRunDate": "",
        "lastRunAt": "",
        "lastSessionId": "",
        "needsCatchUp": False,
        "lastError": "",
        "lastSkip": "",
        "lastSkipSlot": "",
        "lastSlot": "",
        "lastDoneAt": "",
        "runs": [],
        "runningSessionId": "",
        "runningSince": "",
        "running": False,
        "lastUsedModel": "",
        "modelTried": [],
        "lastInterrupt": "",
        "lastInterruptAt": "",
        "lastInterruptNote": "",
        "lastDispatchAt": 0,
        "lastDispatchSid": "",
    }

    # 合并推断出的额外字段
    for k, v in extra.items():
        task_data[k] = v

    data = load_tasks()
    items = data.get('items', [])

    # 检查是否已存在
    existing = None
    for t in items:
        if t['id'] == args.id:
            existing = t
            break

    if existing:
        for k, v in task_data.items():
            existing[k] = v
        save_tasks(data)
        print(f"[OK] 任务已存在，已更新：{args.id}（mode={mode}）")
    else:
        items.append(task_data)
        save_tasks(data)
        print(f"[OK] 任务已创建：{args.id}（mode={mode}）")


def main():
    import argparse
    parser = argparse.ArgumentParser(description='哨兵任务管理工具')
    sub = parser.add_subparsers(dest='cmd', required=True)

    # list
    p_list = sub.add_parser('list', help='列出任务')
    p_list.add_argument('-k', '--keyword', help='按关键词过滤')
    p_list.set_defaults(func=list_tasks)

    # create
    p_cr = sub.add_parser('create', help='创建单条任务（频次自动推断，不一律写 daily）')
    p_cr.add_argument('--id', required=True, help='任务 ID')
    p_cr.add_argument('--title', help='任务标题（默认同 ID）')
    p_cr.add_argument('--prompt', required=True, help='提示词')
    p_cr.add_argument('--at', help='触发时间 HH:MM（默认 09:00）')
    p_cr.add_argument('--cwd', help='工作目录（默认 <WORKSPACE_ROOT>\\研究）')
    p_cr.add_argument('--mode', help='显式指定模式 daily/weekly/once/trade/monthly')
    p_cr.add_argument('--on-date', dest='on_date', help='指定日期 YYYY-MM-DD（=> once）')
    p_cr.add_argument('--weekdays', help='周几，逗号分隔如 1,2,3（=> weekly）')
    p_cr.add_argument('--months', help='月份，逗号分隔如 1,3,5（=> monthly）')
    p_cr.add_argument('--month-days', dest='month_days', help='月几，逗号分隔如 1,15（=> monthly）')
    p_cr.add_argument('--trade', action='store_true', help='仅交易日触发（=> trade）')
    p_cr.set_defaults(func=create_task)

    # delete
    p_del = sub.add_parser('delete', help='删除任务')
    p_del.add_argument('ids', help='任务 ID，逗号分隔')
    p_del.set_defaults(func=delete_tasks)

    # enable/disable
    p_en = sub.add_parser('enable', help='启用任务')
    p_en.add_argument('ids', help='任务 ID，逗号分隔')
    p_en.set_defaults(func=enable_tasks, enable=True)

    p_dis = sub.add_parser('disable', help='禁用任务')
    p_dis.add_argument('ids', help='任务 ID，逗号分隔')
    p_dis.set_defaults(func=enable_tasks, enable=False)

    # update
    p_up = sub.add_parser('update', help='更新任务字段')
    p_up.add_argument('id', help='任务 ID')
    p_up.add_argument('--at', help='触发时间 HH:MM')
    p_up.add_argument('--prompt', help='提示词')
    p_up.add_argument('--cwd', help='工作目录')
    p_up.add_argument('--enabled', type=lambda x: x.lower()=='true', help='true/false')
    p_up.add_argument('--mode', help='模式 daily/weekly/once/trade/monthly/range/interval')
    p_up.add_argument('--weekdays', help='周几，逗号分隔如 1,2,3')
    p_up.add_argument('--skip-lunch', dest='skipLunch', type=lambda x: x.lower()=='true')
    p_up.add_argument('--interval-minutes', dest='intervalMinutes', type=int, help='间隔分钟数')
    p_up.add_argument('--time-from', dest='timeFrom', help='区间开始 HH:MM')
    p_up.add_argument('--time-to', dest='timeTo', help='区间结束 HH:MM')
    p_up.add_argument('--run-kind', dest='runKind', help='运行类型 daily/weekly/trade/range/interval')
    p_up.set_defaults(func=update_task)

    # verify
    p_ver = sub.add_parser('verify', help='验证任务是否落盘')
    p_ver.add_argument('id', help='任务 ID 或标题关键词')
    p_ver.set_defaults(func=verify_task)

    # cleanup
    p_clean = sub.add_parser('cleanup-merged', help='清理旧版4条，保留合并版')
    p_clean.add_argument('-y', '--yes', action='store_true', help='不交互直接删')
    p_clean.set_defaults(func=cleanup_merged)

    # group (任务组)
    p_gc = sub.add_parser('group-create', help='创建/同步任务组（交易时段自定义时间点）')
    p_gc.add_argument('--times', help='时间点列表，逗号分隔，如 10:30,11:30,14:00,15:00')
    p_gc.set_defaults(func=group_create)

    p_gl = sub.add_parser('group-list', help='列出任务组任务')
    p_gl.set_defaults(func=group_list)

    p_gd = sub.add_parser('group-delete', help='删除任务组全部任务')
    p_gd.add_argument('-y', '--yes', action='store_true', help='不交互直接删')
    p_gd.set_defaults(func=group_delete)

    p_ge = sub.add_parser('group-enable', help='启用/禁用任务组')
    p_ge.add_argument('--enable', choices=['true', 'false'], required=True, help='true/false')
    p_ge.set_defaults(func=group_enable)

    p_gr = sub.add_parser('group-rename', help='修改任务组名称并保留运行记录')
    p_gr.add_argument('new_name', help='新的任务组名称，不包含间隔符')
    p_gr.set_defaults(func=group_rename)

    p_gu = sub.add_parser('group-update-times', help='更新任务组时间点（增/删/改）')
    p_gu.add_argument('times', help='新时间点列表，逗号分隔，如 10:30,11:30,14:00,15:00')
    p_gu.set_defaults(func=group_update_times)

    # merge-single（将组任务合并为单条多时点任务）
    p_ms = sub.add_parser('merge-single', help='将任务组合并为单条多时点任务（同业务多时点场景）')
    p_ms.add_argument('--id', required=True, help='任务组前缀（如 股票盘中行情监控）')
    p_ms.add_argument('--prompt', help='自定义提示词（默认继承首条组任务）')
    p_ms.set_defaults(func=merge_to_single)

    args = parser.parse_args()
    args.func(args)


if __name__ == '__main__':
    main()