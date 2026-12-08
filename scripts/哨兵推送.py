# -*- coding: utf-8 -*-
"""
哨兵系统 · Python 侧推送通道（2026-12-01 建）
================================================
干什么：给「跑在哨兵会话之外的 Python 脚本」（Windows 计划任务那批）提供
        统一推送出口，规则与哨兵插件 push_channel.js **同口径**：
          ① 每次都报（无防重闸——任务推送就该每次都报）
          ② 脱敏（本机路径不外泄，标题+正文都过）
          ③ 严格判活（errcode 不等于 0 就是失败，不猜成功）
          ④ MD 文件＝挂企微文件附件（点开看全文），**绝不把 MD 内容拆成几段文字刷屏**
              （2026-12-01 boss定：摘要＝文字消息，MD＝文件消息，两者必须分清）
          ⑤ 通道表真源读数据台账那份，读不到/没填地址就报错退出，**不回落写死地址**
          ⑥ 留痕（推送台账 jsonl + 推送存档 md）

用法：
  python 哨兵推送.py <报告.md> [--channel p1] [--title 标题]   # 文件模式（挂文件附件，不拆段）
  python 哨兵推送.py --title 标题 --content 正文 [--channel p2]  # 直发模式（摘要文字，超长报错不拆）

退出码：0=全部发出；1=有失败（或通道没配）。

口径：管理 · 哨兵系统（boss 2026-12-01 定：以哨兵推送规则为主，旧规则逐步退役）
期权项目推送（push_wechat_monitor.py 等）不在本模块管辖内，不动。

⚠️ 2026-12-01 boss加（推送内容原则）：**推送正文只放人话要点，
详细技术细节（路径/参数/机制/命令）一律不进推送**——写本地交付物 MD，
boss要看细节时本地查。推送是「扫一眼知道发生了什么」，不是文档本体。
"""
import io
import json
import os
import re
import sys
import time
import urllib.request
from datetime import datetime

if sys.platform == "win32":
    sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding="utf-8", errors="replace")

SENTINEL_ROOT = r"<WORKSPACE_ROOT>\管理\哨兵系统"
CHANNEL_TABLE = r"<WORKSPACE_ROOT>/<工作区产物目录>\数据台账\push_channels.json"
LEDGER = os.path.join(SENTINEL_ROOT, "报告", "推送台账.jsonl")
ARCHIVE_DIR = os.path.join(SENTINEL_ROOT, "报告", "推送存档")

MAX_BYTES = 4000          # 每段字节上限（企微 markdown 上限 4096，留余量）
RATE_LIMIT_WAIT = 60      # 45009 限流时等 60 秒重试一次


def now_str():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def read_channel_table():
    """读通道表真源。读不到就显式报错（哨兵口径：不回落写死地址）。"""
    try:
        with open(CHANNEL_TABLE, "r", encoding="utf-8") as f:
            cfg = json.load(f)
    except Exception as e:
        print("❌ 通道表读不到（%s）：%s" % (CHANNEL_TABLE, e))
        sys.exit(1)
    return cfg


def resolve_url(cfg, channel):
    """按档位取地址。不带档位走 default；档位没填地址就报错退出。"""
    if channel:
        url = (cfg.get("channels") or {}).get(channel) or cfg.get(channel)
        if url:
            return url, channel
        print("❌ 通道 %s 还没填地址（先在哨兵面板「推送通道」里填）——不推，按哨兵口径显式失败" % channel.upper())
        sys.exit(1)
    url = cfg.get("default")
    if not url:
        print("❌ 通道表没有 default 兜底地址——不推")
        sys.exit(1)
    return url, "default"


# 脱敏（与 push_channel.js maskLocalPaths 同口径）：本机盘符路径一律替换
_PATH_RE = re.compile(r"[A-Za-z]:\\[^\s，。；、）)】」』\"']+")

def sanitize(text):
    return _PATH_RE.sub("[本机路径]", str(text or ""))


def upload_media_file(url, abs_path):
    """上传文件到企微临时素材（拿 media_id）。≤20MB，普通文件。"""
    try:
        size = os.path.getsize(abs_path)
    except Exception as e:
        return (False, "", "文件读不到：%s" % e)
    if size > 20 * 1024 * 1024:
        return (False, "", "文件超过 20MB（%.1fMB），企微机器人传不了" % (size / 1048576.0))
    name = os.path.basename(abs_path)
    try:
        with open(abs_path, "rb") as f:
            buf = f.read()
        boundary = "----sentinel" + str(int(time.time() * 1000))
        body = (("--%s\r\nContent-Disposition: form-data; name=\"media\"; "
                 "filename=\"%s\"\r\nContent-Type: application/octet-stream\r\n\r\n"
                 % (boundary, name)).encode("utf-8") + buf + ("\r\n--%s--\r\n" % boundary).encode("utf-8"))
        up_url = url.replace("/cgi-bin/webhook/send", "/cgi-bin/webhook/upload_media") + "&type=file"
        req = urllib.request.Request(up_url, data=body, headers={
            "Content-Type": "multipart/form-data; boundary=%s" % boundary})
        with urllib.request.urlopen(req, timeout=30) as resp:
            parsed = json.loads(resp.read().decode("utf-8"))
        if parsed.get("errcode") == 0 and parsed.get("media_id"):
            return (True, parsed["media_id"], "已上传（%s）" % name)
        return (False, "", "上传失败：%s" % str(parsed.get("errmsg") or parsed)[:150])
    except Exception as e:
        return (False, "", "上传异常：%s" % str(e)[:150])


def send_file_message(url, media_id):
    """发一条文件消息（点开就是完整文档）。"""
    payload = json.dumps({"msgtype": "file", "file": {"media_id": media_id}},
                         ensure_ascii=False).encode("utf-8")
    try:
        req = urllib.request.Request(url, data=payload, headers={
            "Content-Type": "application/json; charset=utf-8"})
        with urllib.request.urlopen(req, timeout=15) as resp:
            body = json.loads(resp.read().decode("utf-8"))
        return (body.get("errcode") == 0, body.get("errcode"), str(body.get("errmsg") or ""))
    except Exception as e:
        return (False, -1, str(e))


def send_markdown(url, content):
    """发一条 markdown。返回 (ok, errcode, errmsg)。45009 限流等 60 秒重试一次。"""
    payload = json.dumps({"msgtype": "markdown", "markdown": {"content": content}},
                         ensure_ascii=False).encode("utf-8")
    last = (None, -1, "unreachable")
    for attempt in range(2):
        try:
            req = urllib.request.Request(url, data=payload, headers={
                "Content-Type": "application/json; charset=utf-8"})
            with urllib.request.urlopen(req, timeout=15) as resp:
                body = json.loads(resp.read().decode("utf-8"))
            if body.get("errcode") == 45009 and attempt == 0:
                print("  限流(45009)，等 %d 秒重试一次..." % RATE_LIMIT_WAIT)
                time.sleep(RATE_LIMIT_WAIT)
                continue
            return (body.get("errcode") == 0, body.get("errcode"), str(body.get("errmsg") or ""))
        except Exception as e:
            last = (False, -1, str(e))
            if attempt == 0:
                time.sleep(10)
    return last


def ledger_append(rec):
    try:
        os.makedirs(os.path.dirname(LEDGER), exist_ok=True)
        with open(LEDGER, "a", encoding="utf-8") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
    except Exception as e:
        print("WARNING: 推送台账写失败：%s" % e)


def archive(title, channel, text):
    try:
        os.makedirs(ARCHIVE_DIR, exist_ok=True)
        stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
        path = os.path.join(ARCHIVE_DIR, "推送_%s.md" % stamp)
        with open(path, "w", encoding="utf-8") as f:
            f.write("## %s\n\n%s\n\n> 来自哨兵系统 · 通道 %s · %s\n"
                    % (title, text, channel.upper(), now_str()))
    except Exception as e:
        print("WARNING: 推送存档写失败：%s" % e)


def main():
    argv = sys.argv[1:]
    channel = None
    title = "哨兵系统 · 任务推送"
    content = None
    file_path = None
    args = argv[:]
    if "--channel" in args:
        i = args.index("--channel")
        channel = args[i + 1] if i + 1 < len(args) else None
        del args[i:i + 2]
    if "--title" in args:
        i = args.index("--title")
        title = args[i + 1] if i + 1 < len(args) else title
        del args[i:i + 2]
    if "--content" in args:
        i = args.index("--content")
        content = args[i + 1] if i + 1 < len(args) else None
        del args[i:i + 2]
    if args:
        file_path = args[0]

    if not content and not file_path:
        print("用法：python 哨兵推送.py <报告.md> [--channel p1]  或  "
              "python 哨兵推送.py --title X --content Y [--channel p2]")
        sys.exit(1)
    if content and file_path:
        print("❌ 文件模式和直发模式只能选一个")
        sys.exit(1)

    if file_path:
        if not os.path.isfile(file_path):
            print("❌ 报告文件不存在：%s" % file_path)
            sys.exit(1)
    else:
        # ⚠️ 2026-12-01 改：摘要超长＝**报错不拆段**（拆多发多条＝刷屏，正是要根除的病）
        if len(content.encode("utf-8")) > MAX_BYTES:
            print("❌ 摘要太长（%d 字节 > %d）：推送正文只放人话要点，细节落本地 MD"
                  % (len(content.encode("utf-8")), MAX_BYTES))
            sys.exit(1)

    cfg = read_channel_table()
    url, used_channel = resolve_url(cfg, channel)
    title = sanitize(title)

    all_ok = True
    if file_path:
        # ── 文件模式：一条简短文字说明 ＋ 文件附件（MD＝文件消息，不拆内容）──
        notice = "**%s**\n报告已生成，完整文档见附件（%s）" % (
            title, os.path.basename(file_path))
        ok, errcode, errmsg = send_markdown(url, sanitize(notice))
        entry = {
            "time": now_str(), "kind": "文件推送", "channel": used_channel,
            "title": title, "errcode": errcode, "errmsg": errmsg[:200],
            "file": os.path.basename(file_path), "pushed": bool(ok),
        }
        ledger_append(entry)
        print("  说明消息 errcode=%s %s" % (errcode, errmsg[:60]))
        if not ok:
            all_ok = False
        up_ok, media_id, up_msg = upload_media_file(url, file_path)
        if up_ok:
            f_ok, f_errcode, f_errmsg = send_file_message(url, media_id)
            entry["file_errcode"] = f_errcode
            entry["file_errmsg"] = f_errmsg[:200]
            entry["pushed"] = bool(f_ok)
            ledger_append(entry)
            print("  文件消息 errcode=%s %s" % (f_errcode, f_errmsg[:60]))
            if not f_ok:
                all_ok = False
        else:
            print("  ❌ 文件没挂上：%s" % up_msg)
            entry["file_errmsg"] = up_msg[:200]
            entry["pushed"] = False
            ledger_append(entry)
            all_ok = False
        try:
            _raw = open(file_path, "r", encoding="utf-8", errors="replace").read()
        except Exception:
            _raw = ""
        archive(title, used_channel, _raw)
    else:
        # ── 直发模式：一条摘要文字 ──
        ok, errcode, errmsg = send_markdown(url, sanitize(content))
        entry = {
            "time": now_str(), "kind": "摘要推送", "channel": used_channel,
            "title": title, "errcode": errcode, "errmsg": errmsg[:200],
            "bytes": len(content.encode("utf-8")), "pushed": bool(ok),
        }
        ledger_append(entry)
        print("  errcode=%s %s (%d 字节)" % (errcode, errmsg[:60], entry["bytes"]))
        if not ok:
            all_ok = False
        archive(title, used_channel, content)

    if all_ok:
        print("✅ 发出（通道 %s）" % used_channel.upper())
        sys.exit(0)
    print("❌ 有失败（详见推送台账）")
    sys.exit(1)


if __name__ == "__main__":
    main()
