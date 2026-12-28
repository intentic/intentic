import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { type FakeModel, startFakeModel } from "@intentic/fake-model";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { changedParts } from "@intentic/sandbox-contract/schemas/keep-warm";
import { unstubbed } from "@intentic/testing";
import { e2eTier } from "@intentic/testing/e2e";
import { SteeringQueue } from "../agent/checkpoints/agent-steering.js";
import { type HarnessRequest, runAgent } from "../agent/run/harness/claude-code-runner.js";
import { claudeKeepable, type ClaudeWarmDeps } from "../runtimes/claude/claude-warm.js";
import { createAgentExecutionService } from "../workload/agent-execution.js";
import { conformanceCards, conformanceFleet, framesOf, turnDirectory } from "./runtime-conformance/kit.testing.js";

// A cache refresh (runtimes/claude/claude-warm.ts) as the model receives it: the Agent SDK's bundled Claude Code CLI runs
// a turn, then that turn's refresh, against a scripted model. The refresh has to be the turn's own prefix (or it warms
// nothing), be read as such by the fingerprint keep-warm judges it by, and bill what it alone spent. All three failed
// unseen by 2026-12-22, each on a turn field the refresh left out. It runs on another date than the turn, since a hold is
// kept past midnight on the CLI saying a new date after what it already sent. Gated with the other wire suites (INTENTIC_E2E_PROVIDERS).

const tier = e2eTier("keep-warm wire", { enabledBy: "INTENTIC_E2E_PROVIDERS" });

// A model id the pinned CLI knows and prices: an unknown one changes which request fields it sends.
const MODEL = "claude-opus-4-6";
const TURN_TIMEOUT_MS = 120_000;
// The CLI dates its prompt by its zone, and these two are twenty-five hours apart: never on one date.
const TURN_ZONE = "Pacific/Niue";
const REFRESH_ZONE = "Pacific/Kiritimati";
const OWN_ZONE = process.env["TZ"];

const collect = async (frames: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> => {
    const seen: AgentEvent[] = [];
    for await (const event of frames) {
        seen.push(event);
    }
    return seen;
};

describe.skipIf(!tier.runs)(tier.title, () => {
    let model: FakeModel;
    let cwd: string;
    let turn: readonly AgentEvent[];
    let refresh: readonly AgentEvent[];

    beforeAll(async () => {
        cwd = await turnDirectory();
        model = await startFakeModel({ script: [{ text: "OK", usage: { inputTokens: 1_000, outputTokens: 4 } }] });
        const service = createAgentExecutionService(async () => ({ agentDomain: "root" }));
        const admission = await service.admit();
        const lease = service.acquire(admission, { localCwd: cwd });
        // Sent to the scripted model whatever the credential, as a turn's gateway would send it on.
        const run: ClaudeWarmDeps["agent"] = (request) =>
            runAgent(conformanceFleet, { ...request, credential: { kind: "routed", baseUrl: model.baseUrl, authToken: "intentic-keep-warm" } });
        const request: HarnessRequest = {
            execution: lease.context,
            // Every experiment's fields on: each of them shapes the prompt or the tools of the turn that carries it.
            spec: {
                prompt: "say OK", cwd, model: MODEL, effort: "high", conversationId: "keep-warm-wire", steering: new SteeringQueue(),
                sessionStore: join(homedir(), ".claude"), systemAppend: "the delegation note", stablePrompt: true, guidanceOnDemand: true,
            },
            policy: { permissionMode: "bypassPermissions", toolSearch: true },
            tools: { contextPrune: true },
            hooks: { cards: conformanceCards },
            credential: { kind: "claude-oauth", token: "stored" },
            signal: new AbortController().signal,
        };
        process.env["TZ"] = TURN_ZONE;
        turn = await collect(run(request));
        const deps = unstubbed<ClaudeWarmDeps>("warm", {
            agentExecution: service,
            agent: run,
            privacyShield: unstubbed<ClaudeWarmDeps["privacyShield"]>("privacyShield", { baseUrlFor: async () => undefined, gatewayUrl: async () => model.baseUrl }),
            claudeStore: unstubbed<ClaudeWarmDeps["claudeStore"]>("claudeStore", {
                read: async () => ({ id: "acct", label: "acct", connectedAt: 0, accessToken: "fresh" }),
            }),
            // Not a runner: the account is this sandbox's own.
            runnerParent: {},
        });
        const sessionId = framesOf(turn, "session").at(-1)?.sessionId ?? "";
        const anchor = async (): Promise<never> => {
            throw new Error("a plain turn has no anchor");
        };
        const replay = claudeKeepable(deps, { request, account: "acct", sessionId, anchor });
        lease.release();
        service.close(admission);
        process.env["TZ"] = REFRESH_ZONE;
        refresh = replay === undefined ? [] : await collect(replay.send(new AbortController().signal));
    }, TURN_TIMEOUT_MS);

    afterAll(async () => {
        if (OWN_ZONE === undefined) {
            delete process.env["TZ"];
        } else {
            process.env["TZ"] = OWN_ZONE;
        }
        await model.close();
        await rm(cwd, { recursive: true, force: true });
    });

    test("the refresh sends the turn's own system prompt and tools, with its conversation in front of the refresh's words", () => {
        const [first, second] = [model.requests[0], model.requests.at(-1)];
        expect(model.requests).toHaveLength(2);
        expect(second?.["instructions"]).toEqual(first?.["instructions"]);
        expect(second?.["tools"]).toEqual(first?.["tools"]);
        expect(JSON.stringify(second?.input)).toContain("say OK");
        expect(framesOf(refresh, "error")).toEqual([]);
    });

    test("a new date is said after everything the turn sent, and moves none of it", () => {
        const [first, second] = [model.requests[0]?.input ?? [], model.requests.at(-1)?.input ?? []];
        expect(first.length).toBeGreaterThan(0);
        expect(second.slice(0, first.length)).toEqual([...first]);
        expect(JSON.stringify(second.slice(first.length))).toContain("The date has changed");
    });

    test("the fingerprint reads no part of it as moved", () => {
        const [before, after] = [framesOf(turn, "init")[0]?.prompt, framesOf(refresh, "init")[0]?.prompt];
        expect(before === undefined || after === undefined ? undefined : changedParts(before, after)).toEqual([]);
    });

    test("it bills its own spend, not the session's so far again", () => {
        const [turnCost, refreshCost] = [framesOf(turn, "usage")[0]?.costUsd, framesOf(refresh, "usage")[0]?.costUsd];
        expect(turnCost).toBeGreaterThan(0);
        expect(refreshCost).toBeCloseTo(turnCost ?? 0, 8);
    });
});
