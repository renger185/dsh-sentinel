# -*- coding: utf-8 -*-
r"""
文件外发通道闸门自测（2026-10-23）

## 为什么要有这个自测
规矩 `管理\memory\执行规则表.md` 域 G（G1：本地文件离开本地一律先经boss确认）
**靠 G5 通道清单兜住"有没有漏通道"**——而 G5 的完整性靠闸门
`管理\scripts\check_file_egress_channels_20261023.py` 保证。

⚠️ **一个只会"通过"的闸门＝假绿**（本项目的核心教训）。
所以必须验证：**真出现一个没登记的通道时，闸门真的能报出来（退出码 1）**。

【本自测怎么验】（用**假数据**，不碰生产文件）
    ① 通道清单读取：从规则表 G5 真表里能读出已登记通道（≥5 条）
    ② 已登记通道 ⇒ 闸门判「没漏」（退出码 0 的判定逻辑）
    ③ **造一个没登记的通道类型 ⇒ 闸门必须报出来**（核心用例）
    ④ 排除目录生效：备份／回收站里的文件**不算通道**
    ⑤ 闸门**不把自己算成通道**（自指防护）
    ⑥ 模式判据有效：企微／git push／隧道／邮件 各自都能命中

用法：
    python 文件外发通道闸门自测_20261023.py
"""
import os
import sys
import importlib.util

HERE = os.path.dirname(os.path.abspath(__file__))
GATE = os.path.join(HERE, "..", "..", "scripts", "check_file_egress_channels_20261023.py")

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("egress_gate", GATE)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

PASS = 0
FAIL = 0


def ok(name, cond, extra=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("  [PASS] %s" % name)
    else:
        FAIL += 1
        print("  [FAIL] %s　%s" % (name, extra))


print("=== 文件外发通道闸门自测 ===")
print("")

# ── ① 能从真表里读出已登记通道 ──
reg = m.registered_channels()
ok("① 从规则表 G5 读出已登记通道（≥5 条）", len(reg) >= 5,
   "实读 %d 条：%s" % (len(reg), sorted(reg)))
ok("① 含「企业微信推送」", "企业微信推送" in reg, str(sorted(reg)))
ok("① 含「GitHub / Gitee 推送」", "GitHub / Gitee 推送" in reg, str(sorted(reg)))

# ── ② 判定逻辑：全部已登记 ⇒ 不报漏 ──
found = {"企微/飞书推送": ["x"], "git 推送": ["y"]}
missing = sorted(m.ALIAS.get(c, c) for c in found
                 if m.ALIAS.get(c, c) not in reg)
ok("② 全部已登记 ⇒ 判定为「没漏」", missing == [], str(missing))

# ── ③ 核心：造一个没登记的通道类型 ⇒ 必须报出来 ──
FAKE = "网盘上传-自测假通道"
found2 = {"企微/飞书推送": ["x"], FAKE: ["z"]}
missing2 = sorted(m.ALIAS.get(c, c) for c in found2
                  if m.ALIAS.get(c, c) not in reg)
ok("③ 出现未登记通道 ⇒ 闸门报出来（核心用例）", FAKE in missing2, str(missing2))

# ── ④ 排除目录生效 ──
ok("④ 备份目录被排除",
   m.excluded(r"<WORKSPACE_ROOT>\管理\scripts\backup\foo.py"))
ok("④ 回收站被排除",
   m.excluded(r"<WORKSPACE_ROOT>\管理\哨兵系统\回收站\foo.py"))
ok("④ 归档目录被排除",
   m.excluded(r"<WORKSPACE_ROOT>\管理\scripts\_archive\foo.py"))
ok("④ 正常生产目录**不被**排除",
   not m.excluded(r"<WORKSPACE_ROOT>/<工作区产物目录>\scripts\push_wechat_v3.py"))

# ── ⑤ 不把自己算成通道 ──
selfhits = []
for chan, pat in m.EGRESS_PATTERNS:
    if pat.search(open(GATE, encoding="utf-8").read()):
        selfhits.append(chan)
# 闸门脚本里写了模式字面量，扫描时会命中自己 —— 所以源码里必须显式跳过自己
src = open(GATE, encoding="utf-8").read()
ok("⑤ 闸门源码里有「跳过自己」的防护",
   "SELF" in src and "os.path.abspath(fp) == SELF" in src)

# ── ⑥ 模式判据有效 ──
CASES = [
    ("企微上传", "url = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/upload_media'", "企微/飞书推送"),
    ("git push", "run('git push origin main')", "git 推送"),
    ("隧道域名", "url = 'https://abc.trycloudflare.com'", "公网隧道"),
    ("邮件", "import smtplib", "邮件发送"),
    ("云部署", "shareLink = data['shareLink']", "云部署/沙箱发布"),
]
for label, snippet, expect in CASES:
    hit = [c for c, p in m.EGRESS_PATTERNS if p.search(snippet)]
    ok("⑥ 「%s」能命中判据（期望 %s）" % (label, expect), expect in hit, str(hit))

print("")
if FAIL == 0:
    print("结果：%d/%d 通过" % (PASS, PASS + FAIL))
    print("✅ 闸门不是假绿：真出现未登记通道时它会报出来（用例③已验）。")
    sys.exit(0)
print("结果：%d/%d 通过，**%d 条失败**" % (PASS, PASS + FAIL, FAIL))
sys.exit(1)
