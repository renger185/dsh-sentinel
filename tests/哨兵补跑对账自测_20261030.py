# -*- coding: utf-8 -*-
"""哨兵 · 「补跑对账闸」自测的 Python 外壳（2026-10-30）

为什么要有这个外壳：
    判据本体在 `哨兵补跑对账自测_20261030.mjs`（**node** 跑，因为判据是 JS 源码）。
    而 `哨兵自测总闸_20261025.py` 的白名单是用 **python** 逐个调的 ⇒ 需要一个外壳。

这个外壳只做一件事：调 node、把它退出码**原样**带出来 ⇒ 能进自测总闸白名单。

⚠️ 只读：判据本体不派发任务、不写任务表、不动 DSH。
"""
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
MJS = os.path.join(HERE, "哨兵补跑对账自测_20261030.mjs")
NODE = r"C:\Program Files\nodejs\node.exe"


def main():
    if not os.path.isfile(MJS):
        print("❌ 找不到判据本体：" + MJS)
        return 2
    node = NODE if os.path.isfile(NODE) else "node"
    env = dict(os.environ)
    env["PYTHONIOENCODING"] = "utf-8"
    try:
        p = subprocess.run([node, MJS], capture_output=True, text=True,
                           encoding="utf-8", errors="replace",
                           timeout=120, env=env, cwd=HERE)
    except Exception as e:
        print("❌ 调 node 失败：" + str(e))
        return 2
    sys.stdout.write(p.stdout or "")
    sys.stderr.write(p.stderr or "")
    return p.returncode


if __name__ == "__main__":
    raise SystemExit(main())
