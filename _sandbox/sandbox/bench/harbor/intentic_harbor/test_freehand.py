"""The freehand arm with Harbor and FreeHand imported but no docker:

    uvx --from harbor==0.27.0 --with "freehand-ai @ https://github.com/microsoft/FreeHand/archive/<FREEHAND_COMMIT>.tar.gz" \
        python -m unittest discover -s bench/harbor

(FREEHAND_COMMIT in harbor-arms.ts). Skipped where either is not installed."""

from __future__ import annotations

import asyncio
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from typing import Any

READY = importlib.util.find_spec("harbor") is not None and importlib.util.find_spec("freehand") is not None
SKIP = "needs Harbor and FreeHand (run under uvx --from harbor==0.27.0 --with freehand-ai @ ...)"
MODEL = "anthropic/claude-opus-5-5"
# What the runtime's meta.json holds after a run: input counts cache reads and writes, cost is at FreeHand's flat prices.
META = {"status": "done", "input_tokens": 1_000_000, "cached_tokens": 600_000, "cache_write_tokens": 100_000, "output_tokens": 10_000, "cost_usd": 4.2, "transcript_edits": 2}
# The same tokens at Opus 5.5's list price in FreeHand's table ($4 / $0.20 / $5 / $20 per million).
LIST_COST = 300_000 * 4e-6 + 600_000 * 0.2e-6 + 100_000 * 5e-6 + 10_000 * 20e-6


def _arm(logs: Path, env: dict[str, str] | None = None) -> Any:
    """The arm as Harbor builds it from the job config harbor-bench.ts writes (agentConfig in harbor-arms.ts)."""
    from harbor.agents.factory import AgentFactory
    from harbor.models.trial.config import AgentConfig

    config = AgentConfig.model_validate({
        "import_path": "intentic_harbor.freehand:FreehandArm",
        "model_name": MODEL,
        "override_timeout_sec": 5400,
        "extra_allowed_hosts": ["api.anthropic.com"],
        "kwargs": {"reasoning_effort": "high"},
        "env": {"ANTHROPIC_API_KEY": "sk-ant-test"} if env is None else env,
    })
    return AgentFactory.create_agent_from_config(config, logs_dir=logs)


class TaskContainer:
    """A task's container as the adapter sees it: run.sh runs until the stop script kills it, or ends at once."""

    def __init__(self, ends_by_itself: bool) -> None:
        self.ends_by_itself = ends_by_itself
        self.calls: list[str] = []
        self.envs: list[dict[str, str] | None] = []
        self.stopped = asyncio.Event()

    async def exec(self, command: str, cwd: str | None = None, env: dict[str, str] | None = None, timeout_sec: int | None = None, user: str | int | None = None) -> Any:
        if command.startswith("bash ") and command.endswith("/src/run.sh"):
            self.calls.append("run")
            self.envs.append(env)
            if not self.ends_by_itself:
                await self.stopped.wait()
            return SimpleNamespace(stdout="", stderr="", return_code=0 if self.ends_by_itself else 137)
        if "/proc" in command:
            self.calls.append("stop")
            self.stopped.set()
            return SimpleNamespace(stdout="2\n", stderr="", return_code=0)
        if command == "rm -rf /freehand/src/anthropic /freehand/src/certifi":
            self.calls.append("drop sdk")
            return SimpleNamespace(stdout="", stderr="", return_code=0)
        if command.startswith("cat ") and command.endswith("meta.json 2>/dev/null"):
            self.calls.append("meta")
            return SimpleNamespace(stdout=json.dumps({**META, "t0": 1.0}), stderr="", return_code=0)
        return SimpleNamespace(stdout="", stderr="", return_code=0)

    async def upload_dir(self, source_dir: Path | str, target_dir: str) -> None:
        pass

    async def upload_file(self, source_path: Path | str, target_path: str) -> None:
        pass

    async def download_dir(self, source_dir: str, target_dir: Path | str) -> None:
        self.calls.append("download")


@unittest.skipUnless(READY, SKIP)
class JobConfigTest(unittest.TestCase):
    def test_the_bench_job_config_runs_freehand_on_claude_at_high_effort(self) -> None:
        with tempfile.TemporaryDirectory() as logs:
            arm = _arm(Path(logs))
            config = arm._config()
        self.assertEqual(arm.name(), "freehand")
        self.assertEqual(
            {key: config[key] for key in ("model", "provider", "api_base", "api_key_env", "auth", "reasoning_effort")},
            {"model": "claude-opus-5-5", "provider": "anthropic", "api_base": "https://api.anthropic.com", "api_key_env": "ANTHROPIC_API_KEY", "auth": "api_key", "reasoning_effort": "high"},
        )
        # The adapter's own benchmark transport and prices stand: they are what FreeHand measured itself with.
        self.assertEqual((config["stream"], config["prompt_cache_key"]), (False, False))
        self.assertEqual(config["pricing_per_token"], {"input": 1e-5, "cached_input": 1e-6, "output": 5e-5})

    def test_a_kwarg_still_overrides_the_claude_defaults(self) -> None:
        from .freehand import FreehandArm

        with tempfile.TemporaryDirectory() as logs:
            arm = FreehandArm(logs_dir=Path(logs), model_name=MODEL, extra_env={"GATEWAY_KEY": "k"}, api_key_env="GATEWAY_KEY")
            self.assertEqual(arm._config()["api_key_env"], "GATEWAY_KEY")

    def test_harbor_preflight_takes_the_job_config_and_refuses_it_without_the_api_key(self) -> None:
        from harbor.agents.factory import AgentFactory
        from harbor.models.trial.config import AgentConfig

        job = {"import_path": "intentic_harbor.freehand:FreehandArm", "model_name": MODEL, "kwargs": {"reasoning_effort": "high"}}
        # skip_credential_checks: Harbor's own model-credential check knows nothing of an imported agent's provider.
        AgentFactory.run_preflight(AgentConfig.model_validate({**job, "env": {"ANTHROPIC_API_KEY": "sk-ant-test"}}), skip_credential_checks=True)
        with self.assertRaisesRegex(ValueError, "ANTHROPIC_API_KEY is not set"):
            AgentFactory.run_preflight(AgentConfig.model_validate({**job, "env": {"CLAUDE_CODE_OAUTH_TOKEN": "sk-ant-oat01-test"}}), skip_credential_checks=True)

    def test_setup_refuses_without_the_api_key_before_touching_the_container(self) -> None:
        container = TaskContainer(ends_by_itself=True)
        with tempfile.TemporaryDirectory() as logs:
            arm = _arm(Path(logs), env={"CLAUDE_CODE_OAUTH_TOKEN": "sk-ant-oat01-test"})
            with self.assertRaisesRegex(RuntimeError, "ANTHROPIC_API_KEY is not set .*CLAUDE_CODE_OAUTH_TOKEN cannot stand in"):
                asyncio.run(arm.setup(container))
        self.assertEqual(container.calls, [])


@unittest.skipUnless(READY, SKIP)
class ProbeTest(unittest.TestCase):
    def test_names_the_wheel_platform_for_the_container_python_and_whether_it_has_a_ca_store(self) -> None:
        from .freehand import read_probe

        self.assertEqual(read_probe("3.11 x86_64 glibc ca"), ("3.11", "x86_64-manylinux_2_17", True))
        self.assertEqual(read_probe("3.12 aarch64 musl no-ca"), ("3.12", "aarch64-unknown-linux-musl", False))
        self.assertEqual(read_probe("3.10 arm64 glibc ca"), ("3.10", "aarch64-manylinux_2_17", True))
        with self.assertRaisesRegex(RuntimeError, "riscv64"):
            read_probe("3.12 riscv64 glibc ca")
        with self.assertRaisesRegex(RuntimeError, "could not read"):
            read_probe("")

    def test_the_probe_runs_on_this_python(self) -> None:
        from .freehand import PYTHON_PROBE, read_probe

        printed = subprocess.run([sys.executable, "-c", PYTHON_PROBE], capture_output=True, text=True, check=True).stdout
        self.assertEqual(read_probe(printed.strip())[0], f"{sys.version_info[0]}.{sys.version_info[1]}")

    def test_without_a_ca_store_the_bundle_is_kept_out_of_the_commands(self) -> None:
        from .freehand import FreehandArm

        with tempfile.TemporaryDirectory() as logs:
            arm = FreehandArm(logs_dir=Path(logs), model_name=MODEL, extra_env={"ANTHROPIC_API_KEY": "k"})
            self.assertIsNone(arm._config()["shell_environment_policy"])
            arm._ca_file = "/freehand/src/certifi/cacert.pem"
            self.assertEqual(arm._config()["shell_environment_policy"], {"exclude": ["SSL_CERT_FILE"]})


@unittest.skipUnless(READY, SKIP)
class ListCostTest(unittest.TestCase):
    def test_prices_the_token_totals_at_the_model_list_price(self) -> None:
        from .freehand import list_cost

        cost = list_cost(META, "claude-opus-5-5")
        assert cost is not None
        self.assertAlmostEqual(cost, LIST_COST)
        self.assertIsNone(list_cost(META, "a-model-nobody-prices"))
        self.assertIsNone(list_cost({}, "claude-opus-5-5"))


@unittest.skipUnless(READY, SKIP)
class RunTest(unittest.TestCase):
    """FreeHand's own run() under the arm, against a stand-in container."""

    def _run(self, ends_by_itself: bool, limit: float) -> tuple[TaskContainer, Any, BaseException | None]:
        from harbor.models.agent.context import AgentContext

        container = TaskContainer(ends_by_itself)
        context = AgentContext()
        with tempfile.TemporaryDirectory() as logs:
            arm = _arm(Path(logs))
            # As setup leaves it once the SDK is in.
            arm._sdk_names = ("anthropic", "certifi")

            async def limited() -> None:
                await asyncio.wait_for(arm.run("Print hello.", container, context), limit)

            try:
                asyncio.run(limited())
            except BaseException as error:  # noqa: BLE001 - the limit's TimeoutError is what one case expects
                return container, context, error
        return container, context, None

    def test_a_run_that_ends_by_itself_reports_its_spend_at_list_price(self) -> None:
        container, context, error = self._run(ends_by_itself=True, limit=30)
        self.assertIsNone(error)
        self.assertNotIn("stop", container.calls)
        self.assertEqual(container.calls[-3:], ["meta", "drop sdk", "download"])
        self.assertEqual(container.envs, [{"FREEHAND_SESSION": "/freehand"}])
        self.assertAlmostEqual(context.cost_usd, LIST_COST)
        self.assertEqual(context.metadata["cost_usd"], 4.2)
        self.assertEqual(context.metadata["harness"], "freehand")
        self.assertEqual(context.metadata["transcript_edits"], 2)
        self.assertNotIn("stopped_at_limit", context.metadata)
        self.assertLess(context.metadata["agent_wall_ms"], 5000)

    def test_at_the_limit_the_runtime_is_stopped_before_its_session_is_collected(self) -> None:
        started = time.monotonic()
        container, context, error = self._run(ends_by_itself=False, limit=0.3)
        self.assertIsInstance(error, asyncio.TimeoutError)
        self.assertEqual(container.calls[container.calls.index("run"):], ["run", "stop", "meta", "drop sdk", "download"])
        self.assertTrue(context.metadata["stopped_at_limit"])
        self.assertAlmostEqual(context.cost_usd, LIST_COST)
        self.assertLess(context.metadata["agent_wall_ms"], 2000)
        self.assertLess(time.monotonic() - started, 10)


@unittest.skipUnless(READY and os.path.isdir("/proc"), SKIP)
class StopScriptTest(unittest.TestCase):
    def test_kills_the_runtime_and_the_commands_it_started_in_their_own_sessions(self) -> None:
        from .freehand import STOP_SCRIPT

        with tempfile.TemporaryDirectory() as root:
            (Path(root) / "src").mkdir()
            # A runtime whose command runs in a session of its own, as agent.py starts each bash command.
            (Path(root) / "src" / "agent.py").write_text(
                "import subprocess, sys, time\n"
                "child = subprocess.Popen(['sleep', '60'], start_new_session=True)\n"
                "print(child.pid, flush=True)\n"
                "time.sleep(60)\n"
            )
            runtime = subprocess.Popen([sys.executable, "src/agent.py"], cwd=root, stdout=subprocess.PIPE, text=True)
            assert runtime.stdout is not None
            command = int(runtime.stdout.readline())
            # Another python running a script of the same name elsewhere is left alone.
            with tempfile.TemporaryDirectory() as other:
                (Path(other) / "src").mkdir()
                (Path(other) / "src" / "agent.py").write_text("import time\ntime.sleep(60)\n")
                bystander = subprocess.Popen([sys.executable, "src/agent.py"], cwd=other)
                try:
                    stopped = subprocess.run([sys.executable, "-c", STOP_SCRIPT, root], capture_output=True, text=True, check=True)
                    self.assertEqual(stopped.stdout.strip(), "2")
                    self.assertEqual(runtime.wait(5), -9)
                    self.assertFalse(_alive(command))
                    self.assertIsNone(bystander.poll())
                finally:
                    bystander.kill()
                    bystander.wait()
                    runtime.stdout.close()


def _alive(pid: int) -> bool:
    """Whether ``pid`` still runs (a zombie waiting for its reaper counts as gone)."""
    try:
        with open(f"/proc/{pid}/stat") as stat:
            return stat.read().rsplit(")", 1)[1].split()[0] != "Z"
    except OSError:
        return False


if __name__ == "__main__":
    unittest.main()
