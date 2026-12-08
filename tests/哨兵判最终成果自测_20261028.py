# -*- coding: utf-8 -*-
"""
哨兵 · 判最终成果（产物足迹优先）自测 · Python 包装器（2026-10-28）

【为什么要有这个包装器】
自测总闸（哨兵自测总闸_20261025.py）只跑 **.py** 自测。
而这次的判据修复主体在 **JavaScript**（plugin/index.js）和一个 Python 工具里
⇒ 用 .js 写自测就进不了总闸 ⇒ 改了判据没法被闸门守住。
⇒ 这里用 Python 包一层：跑 node 跑那个 .js 自测，把退出码原样传出。

【本自测验什么（详见 .js 里的注释）】
  ① 产物齐 ⇒ 就算成功（哪怕模型没回话）—— boss 10-27 23:4x 定的口径
  ② 产物缺 ⇒ 判失败（假绿照样拦住）
  ③ 产物路径支持通配符（文件名带时间戳/随机号）
  ④ 库内证据判据（只写库不落文件的活）
  ⑤ 会话跑完判定：模型没回话但工具都返回 ⇒ 算干成了
  ⑥ 会话跑完判定：工具调了却没返回 ⇒ 仍算没干成
  ⑦ 生产代码真的接上了 + 变异验证（用例有牙齿）

退出码：0 = 全过；1 = 有失败
"""
import os
import sys
import subprocess

HERE = os.path.dirname(os.path.abspath(__file__))
JS = os.path.join(HERE, "哨兵判最终成果自测_20261028.js")


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if not os.path.isfile(JS):
        print("❌ 找不到 %s" % JS)
        return 1
    node = "node"
    try:
        p = subprocess.run([node, "--version"], capture_output=True, text=True,
                           timeout=30)
        if p.returncode != 0:
            print("❌ 这台机器上没有 node ⇒ 跑不了这个自测")
            return 1
    except Exception as e:
        print("❌ node 不可用：%s" % e)
        return 1
    env = dict(os.environ)
    env["PYTHONIOENCODING"] = "utf-8"
    r = subprocess.run([node, JS], capture_output=True, text=True,
                       encoding="utf-8", errors="replace",
                       timeout=280, env=env, cwd=HERE)
    sys.stdout.write(r.stdout or "")
    if r.stderr:
        sys.stderr.write(r.stderr[-800:])
    return r.returncode


if __name__ == "__main__":
    sys.exit(main())
