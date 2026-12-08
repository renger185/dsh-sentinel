# -*- coding: utf-8 -*-
"""
哨兵派发心跳看门狗（2026-12-01 建）
====================================
干什么：盯「派发心跳.json」的新鲜度——哨兵派发循环每 20 秒刷一次它，
        超过 10 分钟没更新 = 派发循环死了/停了 ⇒ 推企微 p2 告警（去重，恢复也推一条）。

为什么建：2026-11-27 午后 ~ 11-30 21:04 派发停了约 3 天，巡检照跑、面板不报，
        全程静默没人知道「活没人派」。心跳 + 看门狗把它变成「10 分钟内必有人喊」。

用法：Windows 计划任务每 10 分钟调一次：
  "<PY_INSTALL>\\python.exe" "<WORKSPACE_ROOT>\\管理\\哨兵系统\\scripts\\哨兵派发心跳看门狗_20261201.py"
只读心跳文件、写自己的状态文件与日志，不碰任务表。

口径：管理 · 哨兵系统
"""
import json
import sys
import io
import urllib.request
from datetime import datetime, timezone, timedelta
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')

SENTINEL_ROOT = Path(r"<WORKSPACE_ROOT>\管理\哨兵系统")
HEARTBEAT = SENTINEL_ROOT / "派发心跳.json"
STATE = SENTINEL_ROOT / "派发心跳告警状态.json"
PUSH = Path(r"<WORKSPACE_ROOT>/<工作区产物目录>\数据台账\push_channels.json")

STALE_MIN = 10          # 心跳超过 10 分钟没更新 = 派发循环死了（派发轮询 20 秒，10 分钟 = 30 倍余量）
REALERT_MIN = 60        # 同一故障每小时最多重推一条，防刷屏
TZ = timezone(timedelta(hours=8))  # Asia/Shanghai


def now_local():
    return datetime.now(TZ)


def fmt(dt):
    return dt.strftime("%Y-%m-%d %H:%M:%S")


def push(text):
    """推企微 p2（告警档）。失败只记日志，不抛——看门狗自己不能挂。"""
    try:
        url = json.loads(PUSH.read_text(encoding="utf-8"))["p2"]
        payload = json.dumps({"msgtype": "text", "text": {"content": text}}).encode("utf-8")
        req = urllib.request.Request(url, data=payload, headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=10) as resp:
            body = json.loads(resp.read().decode("utf-8"))
        ok = body.get("errcode") == 0
        print(f"[push] p2 errcode={body.get('errcode')} errmsg={body.get('errmsg')}")
        return ok
    except Exception as e:
        print(f"[push] 失败（不影响看门狗继续）：{e}")
        return False


def load_state():
    try:
        return json.loads(STATE.read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_state(st):
    STATE.write_text(json.dumps(st, ensure_ascii=False, indent=2), encoding="utf-8")


def main():
    st = load_state()
    now = now_local()
    age_min = None
    missing = not HEARTBEAT.exists()
    detail = "心跳文件不存在（派发循环可能没起来）"

    if not missing:
        try:
            hb = json.loads(HEARTBEAT.read_text(encoding="utf-8"))
            ts = hb.get("lastTickMs")
            if ts:
                hb_dt = datetime.fromtimestamp(ts / 1000, TZ)
                age_min = (now - hb_dt).total_seconds() / 60
                detail = f"心跳最后更新 {fmt(hb_dt)}（{age_min:.1f} 分钟前）"
            else:
                missing = True
                detail = "心跳文件里没有时间戳（格式坏了）"
        except Exception as e:
            missing = True
            detail = f"心跳文件读不出来（{e}）"

    alerting = bool(st.get("alerting"))
    last_alert_ms = st.get("lastAlertAtMs")
    # 冷启动：第一次运行（状态文件里没有 everSeen）⇒ 只记基线不报，防开机即误报。
    #   无论心跳文件在不在都算冷启动：文件在 = 插件活着只是没重启过新代码；
    #   文件不在 = 插件还没写过心跳（刚装/刚重启中）。两种都不该第一轮就喊。
    #   第二轮起文件还不在 ⇒ 才是真故障（插件根本没在跑）。
    never_seen = not st.get("everSeen")
    if not missing:
        st["everSeen"] = True

    # 判定：文件丢了 / 超时 ⇒ 故障
    fault = missing or (age_min is not None and age_min > STALE_MIN)

    if fault and not never_seen:
        should_alert = (not alerting) or (last_alert_ms is None) or \
            (now.timestamp() * 1000 - last_alert_ms >= REALERT_MIN * 60000)
        if should_alert:
            msg = (f"【哨兵告警·派发心跳】{detail}\n"
                   f"⇒ 派发循环疑似停了/死了（心跳应每 20 秒刷一次，{STALE_MIN} 分钟没更新即判故障）。\n"
                   f"该到点的任务没人派，去面板看「哨兵任务」最近运行时间是否集体不动。\n"
                   f"时间：{fmt(now)}")
            push(msg)
            st["alerting"] = True
            st["lastAlertAtMs"] = int(now.timestamp() * 1000)
            print(f"[alert] 已推企微：{detail}")
        else:
            print(f"[alert] 故障持续中（{detail}），未到重推间隔，跳过")
    elif fault and never_seen:
        st["everSeen"] = True  # 基线记完：从下一轮起，文件还不在/还超时 = 真故障
        print(f"[baseline] 首次运行即异常（{detail}）：只记基线不报警（防冷启动误报）")
    elif not fault and alerting:
        # 恢复：推一条，让人知道「夜里死过、现在活了」
        msg = (f"【哨兵恢复】派发心跳已恢复刷新（{detail}）。\n"
               f"刚才是派发循环停了，已自愈/恢复。时间：{fmt(now)}")
        push(msg)
        st["alerting"] = False
        st["lastAlertAt"] = None
        print(f"[recover] 已推恢复消息")
    else:
        print(f"[ok] {detail}")

    save_state(st)
    return 0


if __name__ == "__main__":
    sys.exit(main())
