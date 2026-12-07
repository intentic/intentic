"""FreeHand (github.com/microsoft/FreeHand) on Claude, through its own Harbor adapter, as the bench's ``freehand`` arm.

FreeHand's ``FreehandAgent`` copies its standard-library runtime into the task's container and runs it there, so the
model's one tool, bash, runs where the grader looks, as Harbor's own Claude Code does. ``FreehandArm`` keeps that whole
and adds what running it on Claude, beside the other arms, needs:

- FreeHand's Anthropic provider (``--provider anthropic``), at the Messages API, signed with ``ANTHROPIC_API_KEY``. The
  provider hands the key to the ``anthropic`` SDK as ``api_key`` (``x-api-key``) and has no path for an OAuth token, so
  the subscription token the other arms run on (``CLAUDE_CODE_OAUTH_TOKEN``) cannot stand in for it.
- ``reasoning_effort`` declared as supported. The runtime takes it (``--ak reasoning_effort=high``, as FreeHand's own
  docs run it), but the adapter declares no capabilities, and Harbor 0.27.0 refuses the kwarg for such an agent before
  any trial starts.
- The ``anthropic`` SDK in the container, beside the runtime (``<session>/src``, the directory ``agent.py`` runs from,
  so the task's own python never sees it). The runtime itself is standard library only, but its Anthropic provider
  imports the SDK, and the adapter installs nothing past python3. The SDK is installed here, by uv, for the container's
  python and platform, and copied in, so a task without internet gets it too.
- A CA bundle for the runtime where the image has none (``ubuntu:24.04`` as it ships, hello-world's image): the SDK
  trusts the system's store, and without one every call failed certificate verification. The runtime gets certifi's
  bundle as ``SSL_CERT_FILE``, kept out of the commands it runs, so the task's own tools see the image as it was.
- At Harbor's time limit, the runtime and every command it started are stopped before the adapter collects its logs,
  instead of working on while the verifier grades. The bridged arms stop theirs the same way.
- The SDK left out of the receipts: the adapter downloads the whole session folder into the trial's ``agent/harness/``,
  and the SDK would add 25 MB to every trial, downloaded inside the agent's time limit.
- Its cost at list prices. The adapter prices every call at a flat $10 / $1 / $50 per million input / cached / output
  tokens, which is what the model sees in its status line and stays so; the trial's cost is its tokens at the list
  price FreeHand's own table holds for the model, like the cost the other arms report. The flat figure stays in the
  trial's metadata as ``cost_usd``.

    harbor run -d terminal-bench/terminal-bench-2-1 --agent-import-path intentic_harbor.freehand:FreehandArm \
        -m anthropic/claude-opus-5-5 --ak reasoning_effort=high --ae ANTHROPIC_API_KEY=...

with ``bench/harbor`` on PYTHONPATH and FreeHand installed beside Harbor (``bench:harbor --arms freehand`` does both).
"""

from __future__ import annotations

import asyncio
import shlex
import shutil
import tempfile
import time
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from freehand.integrations.harbor import FreehandAgent
from freehand.runtime.agent import PRICING, base_model
from harbor.agents.capabilities import AgentCapabilities
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

# The provider settings that point FreeHand at Claude; an agent kwarg of the same name still wins.
CLAUDE = {"provider": "anthropic", "api_base": "https://api.anthropic.com", "api_key_env": "ANTHROPIC_API_KEY"}
# The SDK as FreeHand's own lockfile has it at the pinned commit (uv.lock), and certifi for an image with no CA store,
# their dependencies resolved as they stood on the commit's date, so a rerun installs the same set.
SDK = ("anthropic==1.13.0", "certifi")
SDK_AS_OF = "2026-12-07T12:07:34Z"
# The container's python as uv names a target, and whether it has a CA store the SDK would find (truststore's own test,
# truststore/_openssl.py): "3.11 x86_64 glibc ca".
PYTHON_PROBE = """
import glob, os, platform, re, ssl, sys
paths = ssl.get_default_verify_paths()
hashed = paths.capath and os.path.isdir(paths.capath) and any(re.match(r"^[0-9a-fA-F]{8}[.][0-9]$", name) for name in os.listdir(paths.capath))
known = ("/etc/ssl/cert.pem", "/etc/pki/ca-trust/extracted/pem/tls-ca-bundle.pem", "/etc/pki/tls/cert.pem", "/etc/ssl/certs/ca-certificates.crt", "/etc/ssl/ca-bundle.pem")
ca = bool(paths.cafile or hashed or any(os.path.isfile(name) for name in known))
print("%d.%d" % sys.version_info[:2], platform.machine(), "musl" if glob.glob("/lib/ld-musl-*") else "glibc", "ca" if ca else "no-ca")
"""
# Stops the runtime rooted at argv[1] and everything it started (each bash command runs in a session of its own, so a
# signal to the runtime alone would leave them running). From /proc, since python3 is the one tool every image here has.
STOP_SCRIPT = """
import os, signal, sys
root = os.path.realpath(sys.argv[1])
parents, runtimes = {}, set()
for pid in filter(str.isdigit, os.listdir("/proc")):
    try:
        with open("/proc/%s/stat" % pid) as stat:
            parents[int(pid)] = int(stat.read().rsplit(")", 1)[1].split()[1])
        with open("/proc/%s/cmdline" % pid, "rb") as cmdline:
            args = cmdline.read().split(b"\\0")
        if b"src/agent.py" in args and os.path.realpath(os.readlink("/proc/%s/cwd" % pid)) == root:
            runtimes.add(int(pid))
    except (OSError, IndexError, ValueError):
        pass
doomed, grew = set(runtimes), True
while grew:
    grew = False
    for pid, parent in parents.items():
        if parent in doomed and pid not in doomed:
            doomed.add(pid)
            grew = True
for pid in doomed:
    try:
        os.kill(pid, signal.SIGKILL)
    except OSError:
        pass
print(len(doomed))
"""
# How long the stop and the adapter's own collection may take once Harbor's limit is reached.
HARVEST_SEC = 120


def read_probe(probe: str) -> tuple[str, str, bool]:
    """What PYTHON_PROBE printed: ``uv pip install``'s ``--python-version`` and ``--python-platform``, and whether the
    container has a CA store."""
    try:
        version, machine, libc, ca = probe.split()
    except ValueError:
        raise RuntimeError(f"freehand: could not read the task's python (probe printed {probe!r})") from None
    arch = {"x86_64": "x86_64", "amd64": "x86_64", "aarch64": "aarch64", "arm64": "aarch64"}.get(machine.lower())
    if arch is None:
        raise RuntimeError(f"freehand: no Anthropic SDK build for the task's {machine} python")
    return version, f"{arch}-unknown-linux-musl" if libc == "musl" else f"{arch}-manylinux_2_17", ca == "ca"


def list_cost(meta: dict[str, Any], model: str) -> float | None:
    """What FreeHand's token totals (its meta.json) cost at the list price its own table holds for ``model``."""
    rate = PRICING.get(base_model(model))
    if not rate or meta.get("input_tokens") is None:
        return None
    cached, written = int(meta.get("cached_tokens") or 0), int(meta.get("cache_write_tokens") or 0)
    # FreeHand counts cache reads and writes inside input_tokens, as Harbor does.
    plain = max(int(meta["input_tokens"]) - cached - written, 0)
    cost = plain * rate["input"] + cached * rate["cached_input"] + written * rate.get("cache_write", rate["input"]) + int(meta.get("output_tokens") or 0) * rate["output"]
    return round(cost, 6)


def missing_key(kwargs: Mapping[str, Any] | None, env: Mapping[str, str] | None) -> str | None:
    """Why the runtime would have no key to sign with, or None. It reads the key from its own environment, which Harbor
    fills from --ae alone."""
    name = str((kwargs or {}).get("api_key_env") or CLAUDE["api_key_env"])
    if (env or {}).get(name):
        return None
    return f"{name} is not set (pass it with --ae): FreeHand's Anthropic provider signs its requests with an API key, and a subscription's CLAUDE_CODE_OAUTH_TOKEN cannot stand in for one"


class _Session:
    """The task's environment as the adapter's run() sees it. The adapter downloads the session folder once the runtime
    has ended: first the SDK this arm put in it is removed, and the time is noted, as the end of the agent's own work."""

    def __init__(self, environment: BaseEnvironment, sdk: list[str]) -> None:
        self._environment = environment
        self._sdk = sdk
        self.collecting_since: float | None = None

    def __getattr__(self, name: str) -> Any:
        return getattr(self._environment, name)

    async def download_dir(self, source_dir: str, target_dir: Path | str) -> None:
        self.collecting_since = self.collecting_since or time.monotonic()
        if self._sdk:
            await self._environment.exec("rm -rf " + " ".join(shlex.quote(path) for path in self._sdk))
        await self._environment.download_dir(source_dir, target_dir)


class FreehandArm(FreehandAgent):
    capabilities = AgentCapabilities(reasoning_effort=True)
    # The CA bundle the runtime is given, where the image has none.
    _ca_file: str | None = None
    # What the SDK's install put in the runtime's src/, by name.
    _sdk_names: tuple[str, ...] = ()

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **{**CLAUDE, **kwargs})

    @staticmethod
    def name() -> str:
        return "freehand"

    @classmethod
    def preflight(cls, kwargs: dict[str, Any] | None = None, env: Mapping[str, str] | None = None) -> None:
        """Harbor's check of the job config, once before any trial is queued."""
        super().preflight(kwargs, env)
        if (why := missing_key(kwargs, env)) is not None:
            raise ValueError(why)

    async def setup(self, environment: BaseEnvironment) -> None:
        if (why := missing_key(self.overrides, self._extra_env)) is not None:
            raise RuntimeError(why)
        await super().setup(environment)
        await self._install_sdk(environment)

    def _config(self) -> dict[str, Any]:
        config = super()._config()
        if self._ca_file is not None:
            config["shell_environment_policy"] = {"exclude": ["SSL_CERT_FILE"]}
        return config

    async def _install_sdk(self, environment: BaseEnvironment) -> None:
        probe = await environment.exec(f"python3 -c {shlex.quote(PYTHON_PROBE)}")
        version, platform, has_ca = read_probe((probe.stdout or "").strip())
        uv = shutil.which("uv")
        if uv is None:
            raise RuntimeError("freehand: uv is not on PATH; it installs the Anthropic SDK for the task's python")
        stage = f"{self.root}.sdk"
        with tempfile.TemporaryDirectory(prefix="harbor-freehand-sdk-") as folder:
            target = Path(folder) / "sdk"
            process = await asyncio.create_subprocess_exec(
                uv, "pip", "install", "--quiet", "--target", str(target), "--python-version", version, "--python-platform", platform,
                "--only-binary", ":all:", "--exclude-newer", SDK_AS_OF, *SDK,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
            )
            _, stderr = await process.communicate()
            if process.returncode != 0:
                raise RuntimeError(f"freehand: could not install {SDK} for python {version} on {platform}: {stderr.decode(errors='replace')[-1500:]}")
            shutil.rmtree(target / "bin", ignore_errors=True)
            self._sdk_names = tuple(sorted(path.name for path in target.iterdir()))
            # docker cp keeps the host's modes, and a non-root agent user must read what it copies.
            for path in [target, *target.rglob("*")]:
                path.chmod(0o755 if path.is_dir() else 0o644)
            # Staged beside the session and copied into place as the agent user, as the adapter does with the runtime.
            await environment.exec(f"rm -rf {shlex.quote(stage)} && mkdir -p {shlex.quote(stage)}")
            await environment.upload_dir(target, stage)
        src = f"{self.root}/src"
        ca_file = None if has_ca else f"{src}/certifi/cacert.pem"
        check = "import anthropic" if ca_file is None else f"import anthropic, ssl; ssl.create_default_context(cafile={ca_file!r})"
        install = f"cp -r {shlex.quote(stage)}/. {shlex.quote(src)}/ && {{ rm -rf {shlex.quote(stage)} 2>/dev/null || true; }} && cd {shlex.quote(src)} && python3 -c {shlex.quote(check)}"
        result = await environment.exec(f"sh -c {shlex.quote(install)} 2>&1")
        if result.return_code != 0:
            raise RuntimeError(f"freehand: the Anthropic SDK does not import in the task's container: {((result.stdout or '') + (result.stderr or ''))[-1500:]}")
        if ca_file is not None:
            # Harbor lays the agent's env over every command of its run phase, run.sh's among them, from here on.
            self._ca_file = ca_file
            self._extra_env["SSL_CERT_FILE"] = ca_file

    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        started = time.monotonic()
        session = _Session(environment, [f"{self.root}/src/{name}" for name in self._sdk_names])
        # Shielded, so Harbor's cancel at the limit reaches this method and not the adapter's run: the runtime is stopped
        # first, and the adapter then reads its final state and downloads its session as it does after any run.
        work = asyncio.ensure_future(super().run(instruction, session, context))  # type: ignore[arg-type]
        try:
            await asyncio.shield(work)
        except asyncio.CancelledError:
            # A runtime that had ended by itself, its session being collected when the limit came, was not stopped by it.
            stopped = session.collecting_since is None
            stopped_at = time.monotonic()
            try:
                await asyncio.wait_for(self._stop(environment), HARVEST_SEC)
                await asyncio.wait_for(work, HARVEST_SEC)
            except BaseException as error:
                work.cancel()
                if not isinstance(error, Exception):
                    raise
                self.logger.warning("freehand: the stopped run did not finish collecting its logs: %r", error)
            if stopped:
                context.metadata = {**(context.metadata or {}), "stopped_at_limit": True}
                session.collecting_since = stopped_at
            raise
        finally:
            self._fill(context, int(((session.collecting_since or time.monotonic()) - started) * 1000))

    async def _stop(self, environment: BaseEnvironment) -> None:
        await environment.exec(f"python3 -c {shlex.quote(STOP_SCRIPT)} {shlex.quote(self.root)}")

    def _fill(self, context: AgentContext, wall_ms: int) -> None:
        meta = context.metadata or {}
        context.metadata = {**meta, "agent_wall_ms": wall_ms}
        cost = list_cost(meta, self._config()["model"])
        if cost is not None:
            context.cost_usd = cost
