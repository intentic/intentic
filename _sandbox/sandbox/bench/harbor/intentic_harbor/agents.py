"""Harbor external agents whose model and tools live outside the task container.

``IntenticAgent`` runs one turn of Intentic as shipped, in a throwaway box from the sandbox image, through
``intentic-turn.ts``. ``BareClaudeBridgedAgent`` runs Claude Code alone, headless, in a container of its own. Both reach
the task's environment the same way, through the trial's bridge (``bridge.py``) and the ``taskenv`` command, with the
same preamble ahead of the task's instruction. So the pair isolates what Intentic's layer adds, and either one beside
Harbor's own ``claude-code`` (installed in the task container) isolates what working through the bridge costs.

    harbor run -d terminal-bench/terminal-bench-2-1 --agent-import-path intentic_harbor.agents:IntenticAgent \
        -m anthropic/claude-opus-5-5 --ae CLAUDE_CODE_OAUTH_TOKEN=...

with ``bench/harbor`` on PYTHONPATH (``bench:harbor`` sets it). Every path handed to docker is under the system temp
folder, which the docker engine's machine shares with this one; a path under a conversation's own /work is not.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import secrets
import shutil
import signal
import tempfile
import time
from pathlib import Path
from typing import Any

from harbor.agents.base import BaseAgent
from harbor.agents.capabilities import AgentCapabilities
from harbor.agents.options import AgentOptions
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext
from pydantic import Field

from .bridge import Bridge

HARBOR_DIR = Path(__file__).resolve().parent.parent
SANDBOX_DIR = HARBOR_DIR.parent.parent
SHIM = HARBOR_DIR / "taskenv.mjs"
DEFAULT_MODEL = "claude-opus-5-5"
# The internal network and its one way out (egress-proxy.Dockerfile, started by harbor-bench.ts): an agent container for a
# task without internet joins it and reaches the model's API and nothing else, as Harbor's own Claude Code does there.
EGRESS_NETWORK = "harbor-egress"
EGRESS_PROXY = "http://harbor-egress-proxy:3128"
# The request capture (harbor-bench.ts --capture, capture.py), on EGRESS_NETWORK in front of EGRESS_PROXY.
CAPTURE_PROXY = "http://harbor-capture:8080"
PROXY_ENV = {"HTTPS_PROXY": EGRESS_PROXY, "https_proxy": EGRESS_PROXY, "HTTP_PROXY": EGRESS_PROXY, "http_proxy": EGRESS_PROXY, "NO_PROXY": "localhost,127.0.0.1,::1", "no_proxy": "localhost,127.0.0.1,::1"}
# Claude Code's managed settings, which outrank every other settings file and hold under bypassPermissions: what Harbor's
# own Claude Code gets as --disallowedTools when the task's network is restricted (WebSearch runs on the provider's side,
# so a closed network alone does not stop it).
MANAGED_SETTINGS = "/etc/claude-code/managed-settings.json"
NO_WEB_TOOLS = json.dumps({"permissions": {"deny": ["WebSearch", "WebFetch"]}})
# How long a trial Harbor stopped at its time limit has to say what it spent before its container goes.
HARVEST_SEC = 120

PREAMBLE = """You are solving a task on a separate machine: the task environment, a Linux container. Your own workspace is NOT that machine; use it only as scratch space. Everything the task asks for (files, installed packages, running services, build outputs) must end up in the task environment, because the grader runs its tests there after you finish.

Reach the task environment only with the `taskenv` command:
- `taskenv run <<'EOF'` ... `EOF` runs a bash script there, prints its output and exits with its exit code. `--cwd DIR` sets the directory, `--timeout SEC` the time limit (default 600, at most 3600). `taskenv run COMMAND...` works for a one-liner.
- `taskenv get REMOTE_FILE LOCAL_FILE` and `taskenv put LOCAL_FILE REMOTE_FILE` copy one file each way (put keeps the file's mode). To edit a file there, get it, edit your copy, and put it back, or write it with a heredoc inside `taskenv run`.
Each `taskenv run` starts a fresh shell: nothing carries over between calls except what is on disk, and a service that must keep running has to be started detached (nohup or setsid) so it outlives the call.

The task:

"""


class BridgedOptions(AgentOptions):
    image: str | None = Field(default=None, description="The agent container's image.")
    dev: str | None = Field(default=None, description="Intentic only: a dev snapshot whose dists replace the image's own.")
    cap_minutes: int = Field(default=240, description="Longest the turn may run before the agent gives up on it.")
    ask_on_flag: bool = Field(
        default=False,
        description="Hold a turn the provider's safety classifier stops, instead of going on with the CLI's fallback model as a bare Claude Code does.",
    )
    capture_ca: str | None = Field(
        default=None,
        description="Intentic only: the request capture's certificate (harbor-bench.ts --capture). The box sends its model requests through the capture and reaches nothing else, whatever the task's network.",
    )
    settings: dict[str, str | int | float | bool] | None = Field(
        default=None,
        description="Intentic only: sandbox settings the box pins before the turn, over every experiment held at its switch (harbor-bench.ts --settings).",
    )


def _model_id(model_name: str | None) -> str:
    """``anthropic/claude-opus-5-5`` as Harbor names it, ``claude-opus-5-5`` as Claude Code does."""
    return (model_name or DEFAULT_MODEL).split("/")[-1]


def _family(model: str) -> str:
    """A model id without its version: ``claude-opus-5-5`` and ``claude-opus-4-8`` are both ``claude-opus``."""
    return re.sub(r"(-\d+)+$", "", re.sub(r"-\d{8}$", "", model))


def _fallback_models(requested: str, models: dict[str, int]) -> list[str]:
    """The models of the requested one's family that answered instead of it: a safety stop's fallback."""
    return sorted(model for model in models if model != requested and _family(model) == _family(requested))


async def _docker(*args: str, stdin: bytes | None = None, check: bool = True) -> tuple[int, bytes]:
    process = await asyncio.create_subprocess_exec(
        "docker", *args, stdin=asyncio.subprocess.PIPE if stdin is not None else asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
    )
    stdout, stderr = await process.communicate(stdin)
    if check and process.returncode != 0:
        raise RuntimeError(f"docker {' '.join(args[:2])} exited {process.returncode}: {stderr.decode(errors='replace')[-2000:]}")
    return process.returncode or 0, stdout


class _BridgedAgent(BaseAgent):
    """What both arms share: the bridge, the prompt, the token, and leaving nothing behind.

    The agent's container is made ready in Harbor's setup phase (``_prepare``) and given the prompt in its run phase
    (``_run_bridged``), so the task's time limit covers the work, as it covers Harbor's own ``claude-code`` run and not its
    install. A cancel in either phase (Harbor's time limits) removes the container (``_discard``).
    """

    options_model = BridgedOptions
    # native_web_tools: Harbor turns them off (options.disable_web_search) for a task whose network is restricted, as it
    # does for its own Claude Code; run() applies that before the prompt goes.
    capabilities = AgentCapabilities(reasoning_effort=True, native_web_tools=True)
    # Booting an Intentic box takes one to three minutes on a loaded machine.
    DEFAULT_SETUP_TIMEOUT_SEC = 900.0

    _folder: Path | None = None
    _bridge: Bridge | None = None
    # The task's environment has no internet: the agent's container joins EGRESS_NETWORK (decided at setup, when the
    # container is made; the environment's baseline policy is the one its phases run under for every task that ships).
    _offline: bool = False

    def version(self) -> str | None:
        return None

    def _token(self) -> str:
        token = self._get_env("CLAUDE_CODE_OAUTH_TOKEN")
        if not token:
            raise RuntimeError("CLAUDE_CODE_OAUTH_TOKEN is not set (pass it with --ae)")
        return token

    def _container_name(self, arm: str) -> str:
        return f"harbor-{arm}-{secrets.token_hex(4)}"

    def _close_bridge(self) -> None:
        if self._bridge is not None:
            self.bridge_calls, self.bridge_ms = self._bridge.calls, self._bridge.busy_ms
            self._bridge.close()
            self._bridge = None
        if self._folder is not None:
            shutil.rmtree(self._folder, ignore_errors=True)
            self._folder = None

    async def setup(self, environment: BaseEnvironment) -> None:
        self.logs_dir.mkdir(parents=True, exist_ok=True)
        self._offline = _offline(environment)
        self._folder = Path(tempfile.mkdtemp(prefix="harbor-taskenv-"))
        # `--ae http_proxy=…` reaches Harbor's own agents' commands in the task container; the bridge passes it on the same
        # way, so every arm's commands see the same network. Read from --ae alone, never from this process's environment.
        task_env = {name: self._extra_env[name] for name in ("http_proxy",) if self._extra_env.get(name)}
        self._bridge = Bridge(environment, asyncio.get_running_loop(), self._folder / "bridge", self.logs_dir / "bridge.jsonl", task_env)
        self._bridge.start()
        try:
            await self._prepare(self._folder)
        except BaseException:
            await self._discard()
            self._close_bridge()
            raise

    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        started = time.monotonic()
        wall_ms: int | None = None
        options: BridgedOptions = self.options  # type: ignore[assignment]
        try:
            if options.disable_web_search:
                await self._deny_web_tools()
            await self._run_bridged(PREAMBLE + instruction, context)
        except asyncio.CancelledError:
            # Harbor's time limit (a task that runs until it, or a turn that overran): the work in the task's environment
            # stands and is graded, so what the agent spent is read before its container goes, not lost with it.
            wall_ms = int((time.monotonic() - started) * 1000)
            self._close_bridge()
            try:
                await asyncio.wait_for(self._harvest(context), HARVEST_SEC)
            except Exception as error:  # noqa: BLE001 - a timeout or any failure: the stop itself must still go through
                self.logger.warning("could not read what the stopped agent spent: %r", error)
            context.metadata = {**(context.metadata or {}), "stopped_at_limit": True}
            await self._discard()
            raise
        except BaseException:
            await self._discard()
            raise
        finally:
            self._close_bridge()
            context.metadata = {
                **(context.metadata or {}),
                "bridge_calls": getattr(self, "bridge_calls", 0),
                "bridge_ms": getattr(self, "bridge_ms", 0),
                "agent_wall_ms": wall_ms if wall_ms is not None else int((time.monotonic() - started) * 1000),
                "offline": self._offline,
                "web_tools": not options.disable_web_search,
            }

    async def _prepare(self, folder: Path) -> None:
        raise NotImplementedError

    async def _run_bridged(self, prompt: str, context: AgentContext) -> None:
        raise NotImplementedError

    async def _deny_web_tools(self) -> None:
        raise NotImplementedError

    async def _harvest(self, context: AgentContext) -> None:
        """Stops the agent at Harbor's time limit and fills ``context`` with what it spent."""
        raise NotImplementedError

    async def _discard(self) -> None:
        raise NotImplementedError


class IntenticAgent(_BridgedAgent):
    _process: asyncio.subprocess.Process | None = None
    _name: str = ""

    @staticmethod
    def name() -> str:
        return "intentic"

    async def _prepare(self, folder: Path) -> None:
        self._name = self._container_name("intentic")
        args = self._turn_args(folder)
        self._stderr = (self.logs_dir / "intentic-turn.stderr.log").open("wb")
        self._process = await asyncio.create_subprocess_exec(
            *args, cwd=SANDBOX_DIR, env={**os.environ, "CLAUDE_CODE_OAUTH_TOKEN": self._token()},
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=self._stderr,
        )
        assert self._process.stdout is not None
        while True:
            line = await self._process.stdout.readline()
            if not line:
                raise RuntimeError(f"intentic-turn.ts ended before its box was ready (see {self._stderr.name})")
            if _json_line(line.decode(errors="replace")).get("ready") is True:
                return
            # Anything else it prints before the box is ready is a report of a failed boot.
            report = _json_line(line.decode(errors="replace"))
            if "error" in report:
                raise RuntimeError(f"intentic-turn.ts: {report['error']}")

    def _turn_args(self, folder: Path) -> list[str]:
        """The intentic-turn.ts command line for this trial's box."""
        options: BridgedOptions = self.options  # type: ignore[assignment]
        args = [
            "bun", str(HARBOR_DIR / "intentic-turn.ts"),
            "--name", self._name,
            "--socket-dir", str(folder / "bridge"),
            "--logs", str(self.logs_dir / "intentic"),
            "--model", _model_id(self.model_name),
            "--effort", options.reasoning_effort or "high",
            "--cap-ms", str(options.cap_minutes * 60_000),
        ]
        if options.image:
            args += ["--image", options.image]
        if options.dev:
            args += ["--dev", options.dev]
        if options.ask_on_flag:
            args += ["--ask-on-flag"]
        if options.capture_ca:
            args += ["--network", EGRESS_NETWORK, "--proxy", CAPTURE_PROXY, "--ca", options.capture_ca]
        elif self._offline:
            args += ["--network", EGRESS_NETWORK, "--proxy", EGRESS_PROXY]
        if options.settings:
            args += ["--settings", json.dumps(options.settings)]
        return args

    async def _deny_web_tools(self) -> None:
        await _docker("exec", "-i", self._name, "sh", "-c", f"mkdir -p {os.path.dirname(MANAGED_SETTINGS)} && cat > {MANAGED_SETTINGS}", stdin=NO_WEB_TOOLS.encode())

    async def _read_report(self) -> dict[str, Any]:
        process = self._process
        assert process is not None and process.stdout is not None
        report: dict[str, Any] = {}
        while not report:
            line = await process.stdout.readline()
            if not line:
                raise RuntimeError(f"intentic-turn.ts printed no result (see {self._stderr.name})")
            report = _json_line(line.decode(errors="replace"))
        return report

    async def _run_bridged(self, prompt: str, context: AgentContext) -> None:
        process = self._process
        assert process is not None and process.stdin is not None and process.stdout is not None
        process.stdin.write(prompt.encode())
        await process.stdin.drain()
        process.stdin.close()
        # The result line comes as soon as the work has settled; the CLI then copies the box's records into the trial's
        # logs and removes the box by itself, while Harbor grades, so that cleanup is not counted as the agent's time.
        report = await self._read_report()
        self._reaper = asyncio.ensure_future(self._reap())
        if "error" in report:
            raise RuntimeError(f"intentic-turn.ts: {report['error']}")
        self._fill(report, context)

    async def _harvest(self, context: AgentContext) -> None:
        # SIGTERM tells intentic-turn.ts to stop the turn and every child in the box, then report as it would have at the
        # end, copy the box's records and remove the box; it is waited for, so the records land before the box goes.
        process = self._process
        if process is None or process.returncode is not None:
            return
        process.send_signal(signal.SIGTERM)
        report = await self._read_report()
        if "error" not in report:
            self._fill(report, context)
        await process.wait()
        self._stderr.close()

    def _fill(self, report: dict[str, Any], context: AgentContext) -> None:
        usage = report.get("usage") or {}
        # A turn stopped at the limit ended without the CLI's result, the only thing that prices a turn: the daemon counts
        # its tokens but files no cost for it ("unpriced"), so a cost read then would be the part before the stop, or 0.
        context.cost_usd = None if report.get("stoppedAtLimit") else report.get("costUsd")
        if usage:
            context.n_input_tokens = usage["input"] + usage["cacheWrite"] + usage["cacheRead"]
            context.n_cache_tokens = usage["cacheRead"]
            context.n_output_tokens = usage["output"]
        context.metadata = {
            **(context.metadata or {}),
            "intentic_version": report.get("version"),
            "experiments": report.get("experiments"),
            "turn_done": report.get("done"),
            "turn_wall_ms": report.get("wallMs"),
            "conversations": report.get("conversations"),
            "cache_write_tokens": usage.get("cacheWrite"),
            "sessions": usage.get("sessions"),
            "models": usage.get("models"),
            "fell_back_to": _fallback_models(_model_id(self.model_name), usage.get("models") or {}),
            "flagged": report.get("flagged"),
            "compactions": usage.get("compactions"),
        }

    async def _reap(self) -> None:
        assert self._process is not None
        await self._process.wait()
        self._stderr.close()

    async def _discard(self) -> None:
        # The CLI removes its box when it ends by itself; a cancel kills it first, so the box and its volumes go here.
        if self._process is not None and self._process.returncode is None:
            self._process.kill()
            await self._process.wait()
        if self._name:
            await _docker("rm", "-f", self._name, check=False)
            await _docker("volume", "rm", "-f", f"{self._name}-work", f"{self._name}-history", f"{self._name}-docker", check=False)


class BareClaudeBridgedAgent(_BridgedAgent):
    """Claude Code alone, ``claude -p`` as an ordinary user (it refuses to bypass permissions as root)."""

    _name: str = ""

    @staticmethod
    def name() -> str:
        return "claude-code-bridged"

    def _image(self) -> str:
        options: BridgedOptions = self.options  # type: ignore[assignment]
        # harbor-arms.ts names the image for the CLI the sandbox image bundles; a default here would run another version.
        if not options.image:
            raise ValueError("claude-code-bridged needs its image (harbor-arms.ts passes ademark-bare-cli:<version>)")
        return options.image

    async def _prepare(self, folder: Path) -> None:
        options: BridgedOptions = self.options  # type: ignore[assignment]
        self._name = self._container_name("bare")
        command = [
            "claude", "-p", "--output-format", "stream-json", "--verbose",
            "--model", _model_id(self.model_name), "--effort", options.reasoning_effort or "high",
            "--dangerously-skip-permissions",
        ]
        refusal = ["-e", "CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK=1"] if options.ask_on_flag else []
        network = ["--network", EGRESS_NETWORK, *[arg for name, value in PROXY_ENV.items() for arg in ("-e", f"{name}={value}")]] if self._offline else []
        await _docker(
            "create", "-i", "--name", self._name, "--init", "-u", "node", "-w", "/home/node", *network,
            "-v", f"{folder / 'bridge'}:/run/taskenv", "-e", f"CLAUDE_CODE_OAUTH_TOKEN={self._token()}", *refusal, self._image(), *command,
        )
        # docker cp keeps the source's mode, and the checkout's copy is not executable: a 0644 shim answered the agent
        # "Permission denied" until it thought to run it through node.
        shim = folder / "taskenv"
        shutil.copyfile(SHIM, shim)
        os.chmod(shim, 0o755)
        await _docker("cp", str(shim), f"{self._name}:/usr/local/bin/taskenv")

    async def _deny_web_tools(self) -> None:
        # The container is made but not started yet: the settings folder is copied in whole, which creates it.
        assert self._folder is not None
        settings = self._folder / "claude-code"
        settings.mkdir(exist_ok=True)
        (settings / os.path.basename(MANAGED_SETTINGS)).write_text(NO_WEB_TOOLS)
        await _docker("cp", str(settings), f"{self._name}:{os.path.dirname(os.path.dirname(MANAGED_SETTINGS))}/")

    async def _run_bridged(self, prompt: str, context: AgentContext) -> None:
        _, stdout = await _docker("start", "-a", "-i", self._name, stdin=prompt.encode(), check=False)
        await self._fill(stdout, context, require_result=True)

    async def _harvest(self, context: AgentContext) -> None:
        # The CLI is stopped as a person's Ctrl+C would; its stream so far is in the container's log.
        await _docker("stop", "-t", "20", self._name, check=False)
        _, stdout = await _docker("logs", self._name, check=False)
        await self._fill(stdout, context, require_result=False)

    async def _fill(self, stdout: bytes, context: AgentContext, require_result: bool) -> None:
        (self.logs_dir / "claude-stream.jsonl").write_bytes(stdout)
        await _docker("cp", f"{self._name}:/home/node/.claude/projects", str(self.logs_dir / "claude-projects"), check=False)
        await self._discard()
        events = [_json_line(line) for line in stdout.decode(errors="replace").splitlines()]
        result = next((event for event in reversed(events) if event.get("type") == "result"), None)
        if result is None and require_result:
            raise RuntimeError("claude -p ended without a result event")
        if result is not None:
            context.cost_usd = result.get("total_cost_usd")
            models = list((result.get("modelUsage") or {}).values())
            usage = {
                "input": sum(model.get("inputTokens", 0) for model in models),
                "cacheRead": sum(model.get("cacheReadInputTokens", 0) for model in models),
                "cacheWrite": sum(model.get("cacheCreationInputTokens", 0) for model in models),
                "output": sum(model.get("outputTokens", 0) for model in models),
            }
        else:
            # Stopped before its result: each message's usage from the session log. The stream carries a message's usage as
            # its first block stood, before the output was counted: 0.6K output tokens for 90 minutes of 2048 (2026-12-02).
            usage = _session_usage(self.logs_dir / "claude-projects") or _stream_usage(events)
        context.n_input_tokens = usage["input"] + usage["cacheRead"] + usage["cacheWrite"]
        context.n_cache_tokens = usage["cacheRead"]
        context.n_output_tokens = usage["output"]
        context.metadata = {
            **(context.metadata or {}),
            "fell_back_to": sorted({str(event["fallback_model"]) for event in events if event.get("subtype") == "model_refusal_fallback" and event.get("fallback_model")}),
            "flagged": sum(1 for event in events if event.get("subtype") == "model_refusal_no_fallback"),
            "claude_version": (await _docker("run", "--rm", "--entrypoint", "claude", self._image(), "--version", check=False))[1].decode().strip(),
            "num_turns": result.get("num_turns") if result else None,
            "is_error": result.get("is_error") if result else None,
            "cache_write_tokens": usage["cacheWrite"],
            "compactions": sum(1 for event in events if event.get("type") == "system" and event.get("subtype") == "compact_boundary"),
            "subagents": sum(1 for event in events if event.get("type") == "assistant" and any(block.get("type") == "tool_use" and block.get("name") in ("Task", "Agent") for block in (event.get("message") or {}).get("content") or [] if isinstance(block, dict))),
        }

    async def _discard(self) -> None:
        if self._name:
            await _docker("rm", "-f", self._name, check=False)


def _offline(environment: object) -> bool:
    """Whether the task's environment runs without the open internet: its network policy is anything but ``public``."""
    policy = getattr(environment, "network_policy", None)
    mode = getattr(policy, "network_mode", "public")
    return str(getattr(mode, "value", mode)) != "public"


def _session_usage(root: Path) -> dict[str, int] | None:
    """Token totals from Claude Code's session logs under ``root``: each assistant message by id, at the most each kind reached."""
    if not root.is_dir():
        return None
    most: dict[str, dict[str, int]] = {}
    kinds = {"input": "input_tokens", "cacheRead": "cache_read_input_tokens", "cacheWrite": "cache_creation_input_tokens", "output": "output_tokens"}
    for log in root.rglob("*.jsonl"):
        with log.open(encoding="utf-8", errors="replace") as lines:
            for line in lines:
                record = _json_line(line) if '"usage"' in line else {}
                message = record.get("message")
                if record.get("type") != "assistant" or not isinstance(message, dict) or not isinstance(message.get("usage"), dict):
                    continue
                seen = most.setdefault(str(message.get("id")), dict.fromkeys(kinds, 0))
                for kind, field in kinds.items():
                    seen[kind] = max(seen[kind], message["usage"].get(field) or 0)
    if not most:
        return None
    return {kind: sum(seen[kind] for seen in most.values()) for kind in kinds}


def _stream_usage(events: list[dict[str, Any]]) -> dict[str, int]:
    """Token totals of a ``stream-json`` run that ended before its result event: each assistant message once by id."""
    seen: set[str] = set()
    usage = {"input": 0, "cacheRead": 0, "cacheWrite": 0, "output": 0}
    for event in events:
        message = event.get("message")
        if event.get("type") != "assistant" or not isinstance(message, dict):
            continue
        counts, message_id = message.get("usage"), str(message.get("id"))
        if not isinstance(counts, dict) or message_id in seen:
            continue
        seen.add(message_id)
        usage["input"] += counts.get("input_tokens") or 0
        usage["cacheRead"] += counts.get("cache_read_input_tokens") or 0
        usage["cacheWrite"] += counts.get("cache_creation_input_tokens") or 0
        usage["output"] += counts.get("output_tokens") or 0
    return usage


def _json_line(line: str) -> dict[str, Any]:
    try:
        value = json.loads(line)
    except json.JSONDecodeError:
        return {}
    return value if isinstance(value, dict) else {}
