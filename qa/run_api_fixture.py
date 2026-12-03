"""启动真实后端模块的无模型夹具，执行 API 测试，退出时回收进程组。"""
import argparse
import os
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path

import httpx

parser = argparse.ArgumentParser()
parser.add_argument("--output", default="/tmp/cloud-agent-qa-api-run",
                    help="保存完整 server.log、pytest.log、junit.xml 的目录")
args, pytest_args = parser.parse_known_args()
qa = Path(__file__).resolve().parent
output = Path(args.output).resolve()
output.mkdir(parents=True, exist_ok=True)
with socket.socket() as sock:
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
env = {**os.environ, "QA_FIXTURE_PORT": str(port), "QA_BASE_URL": f"http://127.0.0.1:{port}"}
with (output / "server.log").open("w") as log:
    process = subprocess.Popen([str(qa / "node_modules/.bin/tsx"), "serve-fixture.ts"], cwd=qa,
                               env=env, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    try:
        deadline = time.monotonic() + 20
        with httpx.Client(trust_env=False, timeout=0.5) as client:
            while True:
                if process.poll() is not None:
                    raise RuntimeError(f"夹具启动失败：{output / 'server.log'}")
                try:
                    if client.get(env["QA_BASE_URL"] + "/api/health").status_code == 200:
                        break
                except httpx.HTTPError:
                    pass
                if time.monotonic() >= deadline:
                    raise RuntimeError(f"夹具启动超时：{output / 'server.log'}")
                time.sleep(0.05)
        with (output / "pytest.log").open("w") as test_log:
            result = subprocess.run([sys.executable, "-m", "pytest", "api", "-m", "not agent",
                                     "-q", f"--junitxml={output / 'junit.xml'}", *pytest_args],
                                    cwd=qa, env=env, stdout=test_log, stderr=subprocess.STDOUT)
        print((output / "pytest.log").read_text())
        print(f"完整证据目录：{output}")
        exit_code = result.returncode
    finally:
        try:
            os.killpg(process.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            process.wait(timeout=6)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait(timeout=2)
sys.exit(exit_code)
