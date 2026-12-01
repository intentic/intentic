"""The bridge against a stand-in environment: python3 -m unittest discover -s bench/harbor (no Harbor needed)."""

from __future__ import annotations

import asyncio
import http.client
import json
import socket
import tempfile
import threading
import unittest
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from .bridge import Bridge


class FakeEnvironment:
    """Files in a dict, commands answered from a table; a command named `slow` times out the way Harbor's docker does."""

    def __init__(self) -> None:
        self.files: dict[str, bytes] = {}
        self.commands: list[tuple[str, str | None, int | None]] = []
        self.envs: list[dict[str, str] | None] = []

    async def exec(self, command: str, cwd: str | None = None, env: dict[str, str] | None = None, timeout_sec: int | None = None, user: str | int | None = None) -> Any:
        self.commands.append((command, cwd, timeout_sec))
        self.envs.append(env)
        if command == "slow":
            raise RuntimeError(f"Command timed out after {timeout_sec} seconds")
        if command.startswith("echo "):
            return SimpleNamespace(stdout=command[5:] + "\n", stderr="", return_code=0)
        return SimpleNamespace(stdout="", stderr="", return_code=0 if command.startswith(("mkdir", "chmod")) else 3)

    async def upload_file(self, source_path: Path | str, target_path: str) -> None:
        self.files[target_path] = Path(source_path).read_bytes()

    async def download_file(self, source_path: str, target_path: Path | str) -> None:
        if source_path not in self.files:
            raise FileNotFoundError(source_path)
        Path(target_path).write_bytes(self.files[source_path])


class UnixConnection(http.client.HTTPConnection):
    def __init__(self, path: str) -> None:
        super().__init__("taskenv")
        self.path = path

    def connect(self) -> None:
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.connect(self.path)


class BridgeTest(unittest.TestCase):
    def setUp(self) -> None:
        self.loop = asyncio.new_event_loop()
        self.loop_thread = threading.Thread(target=self.loop.run_forever, daemon=True)
        self.loop_thread.start()
        self.scratch = Path(tempfile.mkdtemp(prefix="bridge-test-"))
        self.environment = FakeEnvironment()
        self.bridge = Bridge(self.environment, self.loop, self.scratch / "bridge", self.scratch / "bridge.jsonl", {"http_proxy": "http://cache:3142"})
        self.bridge.start()

    def tearDown(self) -> None:
        self.bridge.close()
        self.loop.call_soon_threadsafe(self.loop.stop)
        self.loop_thread.join()
        self.loop.close()

    def post(self, path: str, body: bytes) -> tuple[int, bytes]:
        connection = UnixConnection(str(self.bridge.socket_path))
        connection.request("POST", path, body)
        response = connection.getresponse()
        answer = response.status, response.read()
        connection.close()
        return answer

    def test_run_passes_output_and_exit_code_through(self) -> None:
        status, body = self.post("/run", json.dumps({"command": "echo hi", "cwd": "/app", "timeout": 30}).encode())
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), {"stdout": "hi\n", "stderr": "", "return_code": 0})
        self.assertEqual(self.environment.commands[-1], ("echo hi", "/app", 30))
        status, body = self.post("/run", json.dumps({"command": "false"}).encode())
        self.assertEqual(json.loads(body)["return_code"], 3)

    def test_every_command_gets_the_bridge_env(self) -> None:
        self.post("/run", json.dumps({"command": "echo hi"}).encode())
        self.assertEqual(self.environment.envs[-1], {"http_proxy": "http://cache:3142"})

    def test_timeout_is_an_answer_with_exit_code_124_and_the_limit_is_capped(self) -> None:
        status, body = self.post("/run", json.dumps({"command": "slow", "timeout": 99999}).encode())
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["return_code"], 124)
        self.assertEqual(self.environment.commands[-1][2], 3600)

    def test_put_then_get_round_trips_bytes_and_keeps_the_mode(self) -> None:
        payload = bytes(range(256)) * 10
        status, _ = self.post("/put?path=/app/bin/tool&mode=755", payload)
        self.assertEqual(status, 200)
        self.assertEqual(self.environment.files["/app/bin/tool"], payload)
        self.assertIn(("chmod 755 '/app/bin/tool'", None, 60), self.environment.commands)
        status, body = self.post("/get", json.dumps({"path": "/app/bin/tool"}).encode())
        self.assertEqual((status, body), (200, payload))

    def test_a_missing_file_is_refused_with_its_reason(self) -> None:
        status, body = self.post("/get", json.dumps({"path": "/nope"}).encode())
        self.assertEqual(status, 400)
        self.assertIn("/nope", json.loads(body)["error"])

    def test_a_caller_that_hangs_up_before_its_answer_is_not_an_error(self) -> None:
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.connect(str(self.bridge.socket_path))
        body = json.dumps({"command": "echo gone"}).encode()
        sock.sendall(b"POST /run HTTP/1.1\r\nhost: taskenv\r\ncontent-length: " + str(len(body)).encode() + b"\r\n\r\n" + body)
        sock.close()
        status, answer = self.post("/run", json.dumps({"command": "echo still"}).encode())
        self.assertEqual((status, json.loads(answer)["stdout"]), (200, "still\n"))

    def test_every_call_is_logged_and_counted(self) -> None:
        self.post("/run", json.dumps({"command": "echo a"}).encode())
        self.post("/run", json.dumps({"command": "echo b"}).encode())
        lines = [json.loads(line) for line in (self.scratch / "bridge.jsonl").read_text().splitlines()]
        self.assertEqual([line["command"] for line in lines], ["echo a", "echo b"])
        self.assertEqual(self.bridge.calls, 2)

    def test_the_socket_is_open_to_any_user_in_a_folder_only_its_owner_writes(self) -> None:
        self.assertEqual(self.bridge.socket_path.stat().st_mode & 0o777, 0o666)
        self.assertEqual((self.scratch / "bridge").stat().st_mode & 0o777, 0o755)


if __name__ == "__main__":
    unittest.main()
