#!/usr/bin/env python3
"""把一個長時間的工作（例如跑測試）包起來，開始、進行中、結束時通知 3D 虛擬辦公室。

用法：
    python office_job.py "CT Copilot 回歸測試" -- pytest tests -q
    python office_job.py "冒煙測試" -- robot tests/smoke

- 權杖讀環境變數 OFFICE_HOOK_TOKEN（和 Claude Code hook 用同一把）；
  要回報成別位成員，加 --token-env OFFICE_HOOK_TOKEN_OP。
- 辦公室網址讀 OFFICE_URL，預設 https://srv2248411.hstgr.cloud
- 只送出「工作名稱」和「結束代碼」，不送測試輸出、指令內容或路徑。
- 辦公室連不上時只會安靜略過，絕不影響測試本身；結束代碼原樣傳回。
"""
import json
import shutil
import os
import subprocess
import sys
import threading
import urllib.request
import uuid

DEFAULT_URL = "https://srv2248411.hstgr.cloud"
HEARTBEAT_SECONDS = 240


def usage():
    print(__doc__.strip(), file=sys.stderr)
    sys.exit(2)


def parse_args(argv):
    token_env = "OFFICE_HOOK_TOKEN"
    args = list(argv)
    if len(args) >= 2 and args[0] == "--token-env":
        token_env, args = args[1], args[2:]
    if "--" not in args:
        usage()
    i = args.index("--")
    name, cmd = " ".join(args[:i]).strip(), args[i + 1:]
    if not name or not cmd:
        usage()
    return token_env, name, cmd


class Office:
    def __init__(self, token_env, name):
        self.token = os.environ.get(token_env, "").strip()
        self.url = os.environ.get("OFFICE_URL", DEFAULT_URL).rstrip("/") + "/hooks/claude-code"
        self.name = name[:30]
        self.job_id = uuid.uuid4().hex[:16]
        self.warned = False
        if not self.token:
            print(f"[office] 沒有設定 {token_env}，這次不通知辦公室。", file=sys.stderr)

    def send(self, phase, exit_code=None):
        if not self.token:
            return
        body = {"hook_event_name": "OfficeJob", "phase": phase, "job": self.name, "job_id": self.job_id}
        if exit_code is not None:
            body["exit_code"] = exit_code
        req = urllib.request.Request(
            self.url,
            data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json", "Authorization": "Bearer " + self.token},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                r.read()
        except Exception as e:  # 通知失敗不影響工作
            if not self.warned:
                self.warned = True
                code = getattr(e, "code", None)
                print(f"[office] 通知辦公室失敗（{code or type(e).__name__}），工作照常進行。", file=sys.stderr)


def main():
    token_env, name, cmd = parse_args(sys.argv[1:])
    office = Office(token_env, name)
    office.send("start")

    stop = threading.Event()

    def beat():
        while not stop.wait(HEARTBEAT_SECONDS):
            office.send("heartbeat")

    threading.Thread(target=beat, daemon=True).start()

    code = 1
    try:
        # Windows 上 npm、robot 這類 .cmd/.exe 指令要先找到完整位置
        exe = shutil.which(cmd[0]) or cmd[0]
        code = subprocess.call([exe] + cmd[1:])
    except KeyboardInterrupt:
        code = 130
    except FileNotFoundError:
        print(f"[office] 找不到指令：{cmd[0]}", file=sys.stderr)
        code = 127
    finally:
        stop.set()
        office.send("end", code)
    sys.exit(code)


if __name__ == "__main__":
    main()
