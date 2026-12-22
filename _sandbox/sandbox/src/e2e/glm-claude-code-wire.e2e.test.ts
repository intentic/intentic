import { rm } from "node:fs/promises";
import { startFakeModel } from "@intentic/fake-model";
import { mintedVariant } from "@intentic/sandbox-contract/models/provider-specs";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { e2eTier } from "@intentic/testing/e2e";
import { runAgent } from "../agent/run/harness/claude-code-runner.js";
import { rootExecution } from "../workload/agent-execution.testing.js";
import { conformanceCards, conformanceFleet, turnDirectory } from "./runtime-conformance/kit.testing.js";

// A Z.ai turn on the bundled Claude Code CLI, set up as Z.ai's guide says (agent/providers/routes/glm-models.ts), against a
// scripted model: the window the CLI then works in, and what reaches the wire. The credential names Z.ai's host and the
// fake stands in as its gateway, so nothing leaves this machine. Gated with the other wire suites.

const tier = e2eTier("Z.ai on Claude Code wire", { enabledBy: "INTENTIC_E2E_PROVIDERS" });

const KEY = "intentic-glm";
const TURN_TIMEOUT_MS = 180_000;

const turnOn = async (model: string) => {
    const cwd = await turnDirectory({});
    const fake = await startFakeModel({ requireKey: KEY, script: [{ text: "done" }] });
    const lease = rootExecution({ localCwd: cwd });
    const events: AgentEvent[] = [];
    try {
        for await (const event of runAgent(conformanceFleet, {
            execution: lease.context,
            spec: { prompt: "say done", cwd, model },
            policy: {},
            tools: {},
            credential: { kind: "routed", baseUrl: mintedVariant("zai")?.anthropicBase ?? "", gateway: fake.baseUrl, authToken: KEY },
            hooks: { cards: conformanceCards },
            signal: new AbortController().signal,
        })) {
            events.push(event);
        }
        return {
            window: events.flatMap((event) => (event.kind === "context_usage" ? [event.contextWindow] : [])).at(-1),
            named: events.flatMap((event) => (event.kind === "init" ? [event.model] : [])),
            sent: [...new Set(fake.requests.map((request) => request["model"]))],
            wide: fake.betas.map((beta) => beta?.includes("context-1m") === true),
        };
    } finally {
        lease.release();
        await fake.close();
        await rm(cwd, { recursive: true, force: true });
    }
};

describe.skipIf(!tier.runs)(tier.title, () => {
    test(
        "a 1M model runs in its whole window and asks Z.ai for it, under its own name everywhere but in the CLI",
        async () => {
            expect(await turnOn("glm-5.4")).toEqual({ window: 1_000_000, named: ["glm-5.4"], sent: ["glm-5.4"], wide: [true] });
        },
        TURN_TIMEOUT_MS,
    );

    // The CLI takes a model it does not know for a 1M one, so without its window said this turn would report 1,000,000.
    test(
        "a 200k model is held to 200k",
        async () => {
            expect(await turnOn("glm-4.7")).toEqual({ window: 200_000, named: ["glm-4.7"], sent: ["glm-4.7"], wide: [false] });
        },
        TURN_TIMEOUT_MS,
    );
});
