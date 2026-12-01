"""The trial's bridge: HTTP over a Unix socket, answered with Harbor's own environment calls.

An external agent's model and tools live outside the task container, so every command and file it sends there goes
through here: ``POST /run`` is ``environment.exec``, ``POST /get`` and ``POST /put`` are ``download_file`` and
``upload_file``. The socket sits in a folder of its own that is bind-mounted into the agent's container and nowhere else,
so only this trial's agent can reach this trial's environment. Standard library only: Harbor's own environment is the
one this module is imported into.

Every call is logged as one JSON line (``bridge.jsonl`` in the trial's agent logs): what was asked, how it ended and how
long it took, so a run's tool traffic and the bridge's own share of the wall time can be read afterwards.
"""

from __future__ import annotations

import asyncio
import http.server
import json
import os
import socketserver
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Protocol, cast
from urllib.parse import parse_qs, urlparse

DEFAULT_TIMEOUT_SEC = 600
MAX_TIMEOUT_SEC = 3600
# Far more than an agent reads in one answer (Claude Code keeps 30,000 characters of a command's output); a runaway
# `cat` of a binary stays bounded.
MAX_OUTPUT_CHARS = 2_000_000
# What a log line keeps of a command.
LOGGED_COMMAND_CHARS = 2_000


class Environment(Protocol):
    """The part of Harbor's ``BaseEnvironment`` the bridge uses."""

    async def exec(self, command: str, cwd: str | None = None, env: dict[str, str] | None = None, timeout_sec: int | None = None, user: str | int | None = None) -> Any: ...

    async def upload_file(self, source_path: Path | str, target_path: str) -> Any: ...

    async def download_file(self, source_path: str, target_path: Path | str) -> Any: ...


def _clip(text: str | None) -> str:
    text = text or ""
    if len(text) <= MAX_OUTPUT_CHARS:
        return text
    return text[:MAX_OUTPUT_CHARS] + f"\n[taskenv: output cut at {MAX_OUTPUT_CHARS} characters]\n"


def _quote(path: str) -> str:
    return "'" + path.replace("'", "'\"'\"'") + "'"


class _Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True
    bridge: Bridge


class _Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    # A Unix socket has no client address for the default log line, and the bridge keeps its own log.
    def log_message(self, format: str, *args: Any) -> None:
        return

    def address_string(self) -> str:
        return "taskenv"

    def _answer(self, status: int, body: bytes, content_type: str) -> None:
        try:
            self.send_response(status)
            self.send_header("content-type", content_type)
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            # The caller went away before its answer (the agent's own shell timeout killed `taskenv`); the call is
            # already in the log, and there is nobody left to tell.
            return

    def _json(self, status: int, value: dict[str, Any]) -> None:
        self._answer(status, json.dumps(value).encode(), "application/json")

    def do_POST(self) -> None:
        url = urlparse(self.path)
        body = self.rfile.read(int(self.headers.get("content-length") or 0))
        bridge = cast(_Server, self.server).bridge
        try:
            if url.path == "/run":
                self._json(200, bridge.run(json.loads(body)))
            elif url.path == "/get":
                self._answer(200, bridge.get(json.loads(body)["path"]), "application/octet-stream")
            elif url.path == "/put":
                query = parse_qs(url.query)
                bridge.put(query["path"][0], query.get("mode", [None])[0], body)
                self._json(200, {"ok": True})
            else:
                self._json(404, {"error": f"no route {url.path}"})
        except BridgeError as error:
            self._json(400, {"error": str(error)})


class BridgeError(Exception):
    """A call the bridge refuses or the environment could not serve, said back to the agent as it is."""


class Bridge:
    """Serves one environment on ``<folder>/sock`` until ``close()``."""

    def __init__(self, environment: Environment, loop: asyncio.AbstractEventLoop, folder: Path, log_path: Path, env: dict[str, str] | None = None) -> None:
        self.environment = environment
        # Variables every command in the environment gets, as Harbor's own agents get theirs (an apt cache's http_proxy).
        self.env = env or None
        self.loop = loop
        self.folder = folder
        self.log_path = log_path
        self.socket_path = folder / "sock"
        self.calls = 0
        self.busy_ms = 0
        self._log_lock = threading.Lock()
        folder.mkdir(parents=True, exist_ok=True)
        os.chmod(folder, 0o755)
        if self.socket_path.exists():
            self.socket_path.unlink()
        self._server = _Server(str(self.socket_path), _Handler)
        self._server.bridge = self
        # The agent's container runs as whoever its image says (Claude Code refuses to bypass permissions as root).
        os.chmod(self.socket_path, 0o666)
        self._thread = threading.Thread(target=self._server.serve_forever, name="taskenv-bridge", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        self.socket_path.unlink(missing_ok=True)

    # Each call runs Harbor's coroutine on the trial's own loop, which the agent's run() leaves free while it waits.
    def _await(self, coroutine: Any, timeout: float) -> Any:
        return asyncio.run_coroutine_threadsafe(coroutine, self.loop).result(timeout=timeout)

    def _log(self, entry: dict[str, Any]) -> None:
        with self._log_lock:
            self.calls += 1
            self.busy_ms += entry["ms"]
            with self.log_path.open("a") as log:
                log.write(json.dumps(entry) + "\n")

    def run(self, request: dict[str, Any]) -> dict[str, Any]:
        command = request.get("command")
        if not isinstance(command, str) or command.strip() == "":
            raise BridgeError("nothing to run")
        timeout = max(1, min(int(request.get("timeout") or DEFAULT_TIMEOUT_SEC), MAX_TIMEOUT_SEC))
        cwd = request.get("cwd") or None
        started = time.monotonic()
        try:
            result = self._await(self.environment.exec(command, cwd=cwd, env=self.env, timeout_sec=timeout), timeout + 60)
            answer = {"stdout": _clip(result.stdout), "stderr": _clip(result.stderr), "return_code": result.return_code}
        except Exception as error:  # A timeout or a failed exec is an answer the agent reads, as a shell's would be.
            answer = {"stdout": "", "stderr": f"taskenv: {error}\n", "return_code": 124 if "timed out" in str(error) else 125}
        ms = int((time.monotonic() - started) * 1000)
        self._log({"op": "run", "command": command[:LOGGED_COMMAND_CHARS], "cwd": cwd, "return_code": answer["return_code"], "ms": ms})
        return answer

    def get(self, path: str) -> bytes:
        started = time.monotonic()
        with tempfile.TemporaryDirectory(prefix="taskenv-get-") as scratch:
            target = Path(scratch) / "file"
            try:
                self._await(self.environment.download_file(path, target), 600)
                data = target.read_bytes()
            except Exception as error:
                self._log({"op": "get", "path": path, "error": str(error), "ms": int((time.monotonic() - started) * 1000)})
                raise BridgeError(f"could not get {path}: {error}") from error
        self._log({"op": "get", "path": path, "bytes": len(data), "ms": int((time.monotonic() - started) * 1000)})
        return data

    def put(self, path: str, mode: str | None, data: bytes) -> None:
        started = time.monotonic()
        with tempfile.TemporaryDirectory(prefix="taskenv-put-") as scratch:
            source = Path(scratch) / "file"
            source.write_bytes(data)
            try:
                parent = os.path.dirname(path) or "."
                self._await(self.environment.exec(f"mkdir -p {_quote(parent)}", timeout_sec=60), 120)
                self._await(self.environment.upload_file(source, path), 600)
                if mode is not None and mode.isdigit():
                    self._await(self.environment.exec(f"chmod {mode} {_quote(path)}", timeout_sec=60), 120)
            except Exception as error:
                self._log({"op": "put", "path": path, "error": str(error), "ms": int((time.monotonic() - started) * 1000)})
                raise BridgeError(f"could not put {path}: {error}") from error
        self._log({"op": "put", "path": path, "bytes": len(data), "ms": int((time.monotonic() - started) * 1000)})
