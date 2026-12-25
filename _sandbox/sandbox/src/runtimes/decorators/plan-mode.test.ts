import { type AgentCapabilities, CLAUDE_CODE } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { PermissionMode } from "@intentic/sandbox-contract/schemas/agent";
import type { AgentRequest } from "../../agent/providers/agent-request.js";
import { type EmulatedPlan, type PlanPhaseResult, planMode } from "./plan-mode.js";
import { parkedCards } from "../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../conversations/registry/agents-registry.testing.js";

// A runtime whose row holds no approval modes, made up rather than borrowed: the real ones gain modes as their seams
// are wired, and a test pinned to one of them stops testing the emulation the day it does.
const PLAN_ONLY: Pick<AgentCapabilities, "permissions"> = { permissions: "plan" };

// Where a turn here parks its plan card: one fleet's actors.
const cards = parkedCards(memoryFleet().conversations);

/* Which runtimes plan through the emulation, and what the emulation shows and runs, driven by a scripted runtime. */

const request = (
    permissionMode: PermissionMode | undefined,
    signal: AbortSignal = new AbortController().signal,
): Pick<AgentRequest, "spec" | "policy" | "signal" | "hooks"> => ({
    spec: { prompt: "tidy the parser", cwd: "/w", sessionId: "s-0" },
    policy: permissionMode === undefined ? {} : { permissionMode },
    hooks: { cards },
    signal,
});

// A runtime that records every phase it is asked to run and plans the scripted results in order.
const scripted = (plans: readonly PlanPhaseResult[]) => {
    const phases: string[] = [];
    let next = 0;
    const emulated: EmulatedPlan = {
        prompt: "PLAN FIRST: tidy the parser",
        async *plan(prompt, sessionId) {
            phases.push(`plan ${sessionId ?? "-"}: ${prompt}`);
            yield { kind: "thinking", text: "reading" };
            const result = plans[next] ?? plans.at(-1)!;
            next += 1;
            return result;
        },
        async *execute(sessionId, prompt) {
            phases.push(`execute ${sessionId ?? "-"}: ${prompt}`);
            yield { kind: "delta", text: "done" };
        },
    };
    const direct = async function* (): AsyncGenerator<AgentEvent> {
        phases.push("direct");
        yield { kind: "delta", text: "ran" };
    };
    return { phases, emulated, direct };
};

// Drains a turn, answering each plan card with the next scripted decision once the turn is waiting on it: the card is
// only listened for after its frame has gone out.
const run = async (turn: AsyncGenerator<AgentEvent>, decisions: readonly { approve: boolean; feedback?: string }[] = []): Promise<AgentEvent[]> => {
    const frames: AgentEvent[] = [];
    let answered = 0;
    for await (const frame of turn) {
        frames.push(frame);
        if (frame.kind === "plan") {
            const decision = decisions[answered]!;
            answered += 1;
            setTimeout(() => cards.resolve({ kind: "plan", requestId: frame.requestId, ...decision }), 0);
        }
    }
    return frames;
};

const planned = (text: string, sessionId = "s-9"): PlanPhaseResult => ({ sessionId, planText: text, errored: false });

test("the emulation is built only for a plan turn on a runtime that cannot plan on its own", async () => {
    const turns: readonly [Pick<AgentCapabilities, "permissions">, PermissionMode | undefined][] = [
        [CLAUDE_CODE, "plan"],
        [PLAN_ONLY, undefined],
        [PLAN_ONLY, "bypassPermissions"],
        [PLAN_ONLY, "default"],
    ];
    for (const [capabilities, mode] of turns) {
        const runtime = scripted([planned("1. edit")]);
        const unused = (): EmulatedPlan => {
            throw new Error("built");
        };
        expect(await run(planMode(capabilities, request(mode), unused, runtime.direct)), String(mode)).toEqual([{ kind: "delta", text: "ran" }]);
        expect(runtime.phases).toEqual(["direct"]);
    }
});

test("asked to plan, the plan phase's text is the card, and approval executes on the session the plan ran in", async () => {
    const runtime = scripted([planned("1. split the lexer")]);
    const frames = await run(planMode(PLAN_ONLY, request("plan"), () => runtime.emulated, runtime.direct), [{ approve: true, feedback: "Keep the API" }]);

    expect(runtime.phases).toEqual(["plan s-0: PLAN FIRST: tidy the parser", "execute s-9: The user approved the plan with these instructions:\nKeep the API"]);
    expect(frames).toMatchObject([
        { kind: "thinking" },
        { kind: "plan", text: "1. split the lexer" },
        { kind: "resolved", reply: { kind: "plan", approve: true } },
        { kind: "delta", text: "done" },
    ]);
});

test("a rejection plans again on the same session, told what the user said; a phase that reports no session keeps the one before it", async () => {
    const runtime = scripted([planned("1. rewrite everything"), { sessionId: undefined, planText: "1. rename one function", errored: false }]);
    await run(planMode(PLAN_ONLY, request("plan"), () => runtime.emulated, runtime.direct), [{ approve: false, feedback: "  smaller, please  " }, { approve: true }]);

    expect(runtime.phases).toEqual([
        "plan s-0: PLAN FIRST: tidy the parser",
        "plan s-9: The user rejected the plan. It is not approved for execution. Feedback:\nsmaller, please",
        "execute s-9: The user approved the plan.",
    ]);
});

test("a planning phase that errored, proposed nothing or was stopped shows no card and runs nothing after it", async () => {
    const stopped = AbortSignal.abort();
    const phases: readonly [PlanPhaseResult, AbortSignal?][] = [
        [{ sessionId: "s-9", planText: "1. half a plan", errored: true }],
        [{ sessionId: "s-9", planText: undefined, errored: false }],
        [{ sessionId: "s-9", planText: "  \n ", errored: false }],
        [planned("1. edit"), stopped],
    ];
    for (const [result, signal] of phases) {
        const runtime = scripted([result]);
        const frames = await run(planMode(PLAN_ONLY, request("plan", signal), () => runtime.emulated, runtime.direct));

        expect(runtime.phases, JSON.stringify(result)).toEqual(["plan s-0: PLAN FIRST: tidy the parser"]);
        expect(frames, JSON.stringify(result)).toEqual([{ kind: "thinking", text: "reading" }]);
    }
});
