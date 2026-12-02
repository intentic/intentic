"""The agents' own logic, with Harbor imported but no docker: uvx --from harbor==0.27.0 python -m unittest discover -s bench/harbor.

Skipped where Harbor is not installed (the bridge's tests need none and run anywhere)."""

from __future__ import annotations

import asyncio
import importlib.util
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from typing import Any

HARBOR = importlib.util.find_spec("harbor") is not None


@unittest.skipUnless(HARBOR, "needs Harbor (run under uvx --from harbor==0.27.0)")
class StreamUsageTest(unittest.TestCase):
    def test_counts_each_message_once_and_skips_other_events(self) -> None:
        from .agents import _stream_usage

        usage = {"input_tokens": 3, "cache_read_input_tokens": 100, "cache_creation_input_tokens": 20, "output_tokens": 7}
        events: list[dict[str, Any]] = [
            {"type": "system", "subtype": "init"},
            {"type": "assistant", "message": {"id": "m1", "usage": usage}},
            # A message with two content blocks is streamed twice under one id.
            {"type": "assistant", "message": {"id": "m1", "usage": usage}},
            {"type": "assistant", "message": {"id": "m2", "usage": {"output_tokens": 5}}},
            {"type": "user", "message": {"id": "u1", "usage": usage}},
        ]
        self.assertEqual(_stream_usage(events), {"input": 3, "cacheRead": 100, "cacheWrite": 20, "output": 12})


@unittest.skipUnless(HARBOR, "needs Harbor (run under uvx --from harbor==0.27.0)")
class OfflineTest(unittest.TestCase):
    def test_reads_the_environment_network_mode(self) -> None:
        from harbor.models.task.config import NetworkMode

        from .agents import _offline

        self.assertTrue(_offline(SimpleNamespace(network_policy=SimpleNamespace(network_mode=NetworkMode.NO_NETWORK))))
        self.assertTrue(_offline(SimpleNamespace(network_policy=SimpleNamespace(network_mode=NetworkMode.ALLOWLIST))))
        self.assertFalse(_offline(SimpleNamespace(network_policy=SimpleNamespace(network_mode=NetworkMode.PUBLIC))))
        # An environment that says nothing of its network is taken as Harbor's default, the open internet.
        self.assertFalse(_offline(SimpleNamespace()))


@unittest.skipUnless(HARBOR, "needs Harbor (run under uvx --from harbor==0.27.0)")
class LimitTest(unittest.TestCase):
    """What run() does when Harbor's time limit cancels it: the spend is read, then the container goes."""

    def _agent(self, logs: Path, disable_web_search: bool = False) -> Any:
        from .agents import _BridgedAgent

        class Stub(_BridgedAgent):
            calls: list[str]

            @staticmethod
            def name() -> str:
                return "stub"

            async def _deny_web_tools(self) -> None:
                self.calls.append("deny")

            async def _run_bridged(self, prompt: str, context: Any) -> None:
                self.calls.append("run")
                await asyncio.sleep(3600)

            async def _harvest(self, context: Any) -> None:
                self.calls.append("harvest")
                context.cost_usd = 1.5

            async def _discard(self) -> None:
                self.calls.append("discard")

        agent = Stub(logs_dir=logs, model_name="anthropic/claude-opus-5-5", disable_web_search=disable_web_search)
        agent.calls = []
        return agent

    def test_a_cancelled_run_reports_its_spend_before_discarding(self) -> None:
        from harbor.models.agent.context import AgentContext

        with tempfile.TemporaryDirectory() as logs:
            agent = self._agent(Path(logs))
            context = AgentContext()

            async def limited() -> None:
                await asyncio.wait_for(agent.run("task", SimpleNamespace(), context), 0.2)

            with self.assertRaises(asyncio.TimeoutError):
                asyncio.run(limited())
            self.assertEqual(agent.calls, ["run", "harvest", "discard"])
            self.assertEqual(context.cost_usd, 1.5)
            self.assertTrue(context.metadata["stopped_at_limit"])
            self.assertLess(context.metadata["agent_wall_ms"], 2000)

    def test_web_tools_are_denied_before_the_prompt_when_harbor_turns_them_off(self) -> None:
        from harbor.models.agent.context import AgentContext

        with tempfile.TemporaryDirectory() as logs:
            agent = self._agent(Path(logs), disable_web_search=True)

            async def limited() -> None:
                await asyncio.wait_for(agent.run("task", SimpleNamespace(), AgentContext()), 0.2)

            with self.assertRaises(asyncio.TimeoutError):
                asyncio.run(limited())
            self.assertEqual(agent.calls[:2], ["deny", "run"])


if __name__ == "__main__":
    unittest.main()
