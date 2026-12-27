"""Integration checks for the installed-format CLI against a disposable same-UID socket fixture."""
import json
import os
from pathlib import Path
import socket
import stat
import subprocess
import sys
import tempfile
import time

SERVER, CLI = map(os.path.abspath, sys.argv[1:3])


def launch(directory):
    proc = subprocess.Popen([SERVER, str(directory)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    assert proc.stdout.readline().strip() == "READY", proc.stderr.read()
    return proc


def invoke(path, *args, data=None, success=True):
    proc = subprocess.run([CLI, "--socket", str(path), *args], input=data, capture_output=True, text=True, timeout=12)
    result = json.loads(proc.stdout)
    assert result["ok"] is success and proc.returncode == (0 if success else 1), (result, proc.stderr)
    return result


def exchange(path, raw):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
        connection.settimeout(8)
        connection.connect(str(path))
        connection.sendall(raw)
        return json.loads(connection.makefile("rb").readline())


with tempfile.TemporaryDirectory(prefix="virtue-agent-test-", dir="/private/tmp") as temp:
    folder = Path(temp, "owned")
    path = folder / "agent.sock"
    server = launch(folder)
    try:
        assert stat.S_IMODE(folder.stat().st_mode) == 0o700 and stat.S_IMODE(path.stat().st_mode) == 0o600
        assert invoke(path, "list-tools")["result"]["tools"] == ["echo"]
        private = {"text": "line one\nprivate test 🪴", "options": {"limit": 4}}
        assert invoke(path, "echo", "--stdin", data=json.dumps(private))["result"] == private
        assert invoke(path, "echo", "--json", '{"id":7}')["result"] == {"id": 7}
        assert invoke(path, "double_fixture")["result"] == "first"
        assert invoke(path, "bad.name", success=False)["error"]["code"] == "invalid_request"
        assert invoke(path, "echo", "--stdin", data='[false]', success=False)["error"]["code"] == "invalid_request"
        assert invoke(path, "echo", "--stdin", data='x' * (1024 * 1024 + 1), success=False)["error"]["code"] == "invalid_request"
        assert exchange(path, b"garbage\n")["error"]["code"] == "invalid_request"
        assert exchange(path, b'{"tool":"echo","args":[]}\n')["error"]["code"] == "invalid_request"
        assert invoke(path, "oversized_fixture", success=False)["error"]["code"] == "response_too_large"
        # An unrelated slow reader cannot block another client or the main-thread handler.
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as partial:
            partial.connect(str(path)); partial.sendall(b'{"tool":')
            assert invoke(path, "echo")["ok"]
        invoke(path, "lock_fixture")
        assert invoke(path, "echo", "--json", json.dumps(private), success=False)["error"]["code"] == "locked"
        invoke(path, "unlock_fixture")
        original = path.stat().st_ino
        competing = subprocess.run([SERVER, str(folder)], capture_output=True, timeout=6)
        assert competing.returncode != 0 and original == path.stat().st_ino and invoke(path, "echo")["ok"]
        os.chmod(path, 0o666)
        assert invoke(path, "echo", success=False)["error"]["code"] == "unsafe_endpoint"
        os.chmod(path, 0o600)
        read = subprocess.Popen([CLI, "--socket", str(path), "hold_fixture"], stdout=subprocess.PIPE, text=True)
        until = time.monotonic() + 6
        while not invoke(path, "pending_fixture")["result"]:
            assert time.monotonic() < until
        invoke(path, "cycle_fixture", success=False)
        out, _ = read.communicate(timeout=5)
        assert not json.loads(out)["ok"] and "private late result" not in out
        assert invoke(path, "echo")["ok"]
        # Simulate a process crash leaving a socket inode behind. The new holder verifies the stale listener.
        server.kill(); server.wait(timeout=5)
        assert path.exists()
        server = launch(folder)
        assert invoke(path, "echo")["ok"]
        # Shutdown must not remove another file moved into the public socket name.
        renamed = path.with_name("moved.sock")
        path.rename(renamed)
        path.write_text("replacement")
        invoke(renamed, "stop_fixture")
        assert server.wait(timeout=5) == 0 and path.read_text() == "replacement"
        assert subprocess.run([SERVER, str(folder)], capture_output=True, timeout=5).returncode != 0
        assert path.read_text() == "replacement"
        insecure = Path(temp, "unsafe")
        insecure.mkdir(); insecure.chmod(0o755)
        assert subprocess.run([SERVER, str(insecure)], capture_output=True, timeout=5).returncode != 0
    finally:
        if server.poll() is None:
            server.terminate(); server.wait(timeout=5)
print("PASS private Unix transport and CLI, real same-UID peer checks, two concurrent clients, protected-file checks, result limits, lock denial, stale socket recovery and revocation.")
