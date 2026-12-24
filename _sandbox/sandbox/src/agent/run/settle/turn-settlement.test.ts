import { WORKSPACE_ROOT } from "@intentic/constants";
import { unstubbed } from "@intentic/testing";
import { CAPABILITY_FAMILIES } from "@intentic/agent-context/capability-use";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { TurnProof } from "@intentic/sandbox-contract/schemas/agents";
import { CapabilityUseSchema } from "@intentic/sandbox-contract/schemas/providers/usage";
import type { AgentRequest } from "../../providers/agent-request.js";
import { createTurnFrames } from "../frames/frame-reducers.js";
import { createTurnClock } from "@intentic/sandbox-contract/time/turn-clock";
import type { RoutedTurn } from "../../../seams/turn-starter.js";
import type { HeldTurn } from "../turn/holds/held-turn.js";
import { costOf, settleTurn, type TurnEnd } from "./turn-settlement.js";
import { sumUsage } from "../turn/turn-usage.js";
import { parkedCards } from "../../../conversations/actor/parked-cards.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";

// Where a turn here parks its cards: one fleet's actors.
const cards = parkedCards(memoryFleet().conversations);

const request: AgentRequest = {
    execution: unstubbed("execution", {}),
    spec: { prompt: "ship the parser", cwd: WORKSPACE_ROOT },
    policy: {},
    tools: {},
    credential: { kind: "container" },
    hooks: { cards },
    signal: new AbortController().signal,
};
const input: RoutedTurn = { agent: "claude", harness: "native", prompt: "ship the parser", conversationId: "c-1" };
const noCode = { state: "no-code", paths: [], check: undefined } as const;
// When each turn here started its runtime, so a settlement handed a later instant has a wall clock to read.
const STARTED = 1_000_000;

// A turn that walked `stream`, held as classification left it; each case names what it is about.
const ended = (stream: readonly AgentEvent[], change: Partial<Omit<TurnEnd, "frames">> = {}, held?: HeldTurn): TurnEnd => {
    const frames = createTurnFrames(WORKSPACE_ROOT, undefined);
    for (const event of stream) {
        frames.note(event);
    }
    frames.hold(held);
    return {
        input,
        provider: "claude",
        attribution: { account: "acct" },
        request,
        spawnedChild: false,
        aborted: false,
        isolated: false,
        isolation: undefined,
        experiments: { turnIndex: 3, mapArm: true },
        frames,
        startedAt: STARTED,
        ...change,
    };
};

const edit: AgentEvent = {
    kind: "tool_call",
    id: "e",
    name: "Edit",
    category: "edit",
    status: "completed",
    locations: [{ path: "/work/src/parser.ts" }],
};
const check: AgentEvent = {
    kind: "tool_call",
    id: "t",
    name: "Bash",
    category: "execute",
    status: "in_progress",
    target: `pnpm test ${"x".repeat(250)}`,
};
const passed: AgentEvent = { kind: "tool_call_update", id: "t", status: "completed", content: [{ type: "text", text: "--- [exit 0, 1s]" }] };

describe("a finished turn", () => {
    test("lands one ledger row with its summed cost, how it ended, and every stamp planning took", () => {
        const end = ended([
            { kind: "session", sessionId: "s-1" },
            { kind: "delta", text: "on it" },
            edit,
            check,
            passed,
            {
                kind: "todos",
                items: [
                    { content: "a", status: "completed" },
                    { content: "b", status: "pending" },
                ],
            },
            { kind: "compact", trigger: "auto" },
            { kind: "context_usage", tokens: 1_000, contextWindow: 200_000 },
            { kind: "usage", costUsd: 0.25, inputTokens: 100, numTurns: 1 },
            { kind: "usage", costUsd: 0.5, outputTokens: 7, cacheCreationTokens: 3, durationMs: 40, numTurns: 1 },
        ]);

        // Settled long after it started: the provider's own duration is what the row keeps, not the wall clock.
        expect(
            settleTurn(
                {
                    ...end,
                    request: { ...request, spec: { ...request.spec, model: "opus" } },
                    input: { ...input, model: "opus-4-6", autoPicked: true },
                    turnId: "t-1",
                    run: "run-1",
                },
                STARTED + 9_000,
            ).usage,
        ).toStrictEqual({
            provider: "claude",
            account: "acct",
            model: "opus",
            modelRequested: "opus-4-6",
            harness: "native",
            runtime: "claude-code",
            outcome: "ok",
            conversationId: "c-1",
            // The ids it is followed by elsewhere: the activity log's turn, the transcript's run, the provider's session.
            turnId: "t-1",
            run: "run-1",
            sessionId: "s-1",
            turns: 2,
            inputTokens: 100,
            outputTokens: 7,
            cacheReadTokens: 0,
            cacheCreationTokens: 3,
            costUsd: 0.75,
            durationMs: 40,
            verification: "verified",
            // The check that spoke, cut to a line.
            check: `pnpm test ${"x".repeat(190)}`,
            filesEdited: 1,
            toolCalls: 2,
            compactions: 1,
            checklistTotal: 2,
            checklistOpen: 1,
            contextTokens: 1_000,
            contextWindow: 200_000,
            searchCalls: 0,
            openingSearches: 0,
            openingListings: 0,
            failedCalls: 0,
            toolLookups: 0,
            callsBeforeTarget: 0,
            turnIndex: 3,
            mapArm: true,
            autoPicked: true,
            // Its frames came before its runtime's clock started, so the whole of its nine seconds reads as the model's.
            time: { wallMs: 9_000, parts: { model: 9_000 } },
        });
    });

    test("that failed before the provider answered is filed unbilled, with its code and sentence and no verdict", () => {
        const end = ended([{ kind: "error", code: "claude-not-entitled", message: `not enabled ${"y".repeat(500)}` }], {
            input: { ...input, model: "" },
        });
        // No usage frame came, so the time it took is the turn's own clock rather than a zero.
        expect(settleTurn(end, STARTED + 2_500).usage).toStrictEqual({
            provider: "claude",
            account: "acct",
            harness: "native",
            runtime: "claude-code",
            outcome: "error",
            errorCode: "claude-not-entitled",
            errorMessage: `not enabled ${"y".repeat(388)}`,
            conversationId: "c-1",
            turns: 0,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheCreationTokens: 0,
            costUsd: 0,
            durationMs: 2_500,
            turnIndex: 3,
            mapArm: true,
            autoPicked: undefined,
            time: { wallMs: 2_500, parts: { model: 2_500 } },
        });
    });

    test("splits its wall time by what held it, and says so at the foot of a long one", () => {
        const end = ended([], {
            preparedAt: STARTED - 5_000,
            waits: { memory: 20_000, callHooks: 1_000, turnHooks: 4_000 },
        });
        const build = { kind: "tool_call", id: "b", name: "Bash", category: "execute", status: "in_progress", target: "cargo build" } as const;
        // The clock reads the moment each frame is folded, so each frame is folded at its own instant.
        let instant = STARTED;
        const frames = createTurnFrames(WORKSPACE_ROOT, undefined);
        const clock = createTurnClock(() => instant);
        const at = (ms: number, event: AgentEvent): void => {
            instant = STARTED + ms;
            frames.note(event);
            clock.note(event);
        };
        at(10_000, { kind: "delta", text: "building" });
        at(10_000, build);
        at(70_000, { kind: "tool_call_update", id: "b", status: "completed" });
        const plan = settleTurn({ ...end, frames: { ...frames, clock } }, STARTED + 90_000);
        expect(plan.usage.time).toStrictEqual({
            wallMs: 95_000,
            parts: { model: 26_000, commands: 39_000, memory: 20_000, sandbox: 10_000 },
            slowest: [{ name: "Bash", target: "cargo build", ms: 60_000 }],
        });
        expect(plan.timeNotice).toStrictEqual({
            conversationId: "c-1",
            row: {
                role: "notice",
                text: "Took 2m: commands 41%, model 27%, waiting for memory 21%, sandbox 11%",
                noticeCode: { code: "timeSpent", params: { model: 26_000, commands: 39_000, memory: 20_000, sandbox: 10_000, wallMs: 95_000 } },
            },
        });
        // A short turn says nothing in its transcript; its ledger row still splits it.
        expect(settleTurn(ended([{ kind: "delta", text: "done" }]), STARTED + 30_000).timeNotice).toBeUndefined();
    });

    test("names the job it ran, any job's id winning over the closed list, and the extension it was spent for", () => {
        const usage = (change: Partial<Omit<TurnEnd, "frames">>) => settleTurn(ended([{ kind: "usage", costUsd: 1 }], change)).usage;
        expect(usage({ input: { ...input, job: "nightly-audit", runRole: "pipeline-fix" }, extension: "acme.audit" })).toMatchObject({
            job: "nightly-audit",
            extension: "acme.audit",
        });
        expect(usage({ input: { ...input, runRole: "loop-iteration" } })).toMatchObject({ job: "loop-iteration" });
        // A person's turn is no job's and no extension's: the row carries neither key.
        const person = usage({});
        expect("job" in person || "extension" in person).toBe(false);
    });

    test("that was stopped is cancelled, whatever its frames said", () => {
        const plan = settleTurn(
            ended(
                [
                    { kind: "delta", text: "x" },
                    { kind: "error", message: "aborted" },
                ],
                { aborted: true, provider: "codex" },
            ),
        );
        expect(plan.usage.outcome).toBe("cancelled");
        // It changed nothing a check could speak to, so the card's last record stands.
        expect(plan.proof).toBeUndefined();
    });

    test("closes its activity with the summed cost, or with nothing when it billed nothing", () => {
        const billed = ended([
            { kind: "usage", costUsd: 0.25, account: "acct" },
            { kind: "usage", costUsd: 0.5 },
        ]);
        expect(settleTurn(billed).completion).toStrictEqual({ type: "turn.completed", extra: { account: "acct", costUsd: 0.75 } });
        expect(settleTurn(ended([])).completion).toStrictEqual({ type: "turn.completed" });
    });

    test("on the main tree snapshots it under the prompt; in a worktree it never touches the main tree", () => {
        expect(settleTurn(ended([])).snapshot).toBe("ship the parser");
        expect(settleTurn(ended([], { isolated: true })).snapshot).toBeUndefined();
    });

    // A routed turn never learns which auth file served it; a minted provider's account is one the sweep can ask, and the
    // only one the turn spent; a native turn's is read off the turn itself.
    test.each([
        ["routed", { provider: "codex" }, { providers: ["codex"] }],
        ["minted", { provider: "zai", account: "zai-1" }, { providers: ["zai"], account: "zai-1" }],
        ["minted, naming no account", { provider: "zai", account: undefined }, undefined],
        ["native", {}, undefined],
    ] as const)("re-reads the allowance of the accounts it can have spent: %s", (_kind, change, scope) => {
        expect(settleTurn(ended([], change)).headroomRefresh).toEqual(scope === undefined ? undefined : { scope, maxAgeMs: 10_000 });
    });

    // A devices call is spelled under the computer it went to, so only the servers planning mounted under a card's id say
    // which of the turn's calls were the owner's computers (the on-demand guidance is read on them).
    test("stamps the capabilities it reached for, placing a computer's calls by the peers planning named", () => {
        const stream: AgentEvent[] = [
            { kind: "tool_call", id: "l", name: "ToolSearch", category: "other", status: "in_progress", target: "+mcp__devices__" },
            { kind: "tool_call", id: "d", name: "mcp__rog__run_command", category: "execute", status: "in_progress", target: "ls", server: "rog" },
            { kind: "tool_call_update", id: "d", status: "completed" },
            { kind: "usage", costUsd: 0.25 },
        ];
        const placed = settleTurn(ended(stream, { peers: { devices: ["rog"], ownBrowsers: [] } })).usage;
        expect(placed.capabilityUse).toStrictEqual({ devices: { calls: 1, failedCalls: 0, lookups: 1 } });
        // Unplaced, `rog` is any server; the lookup still named the devices server.
        expect(settleTurn(ended(stream)).usage.capabilityUse).toStrictEqual({ devices: { calls: 0, failedCalls: 0, lookups: 1 } });
    });

    test("stamps every capability family the ledger row has a field for, and no other", () => {
        expect(CapabilityUseSchema.keyof().options).toEqual([...CAPABILITY_FAMILIES]);
    });
});

describe("the resume record", () => {
    test("is the hold the last failure's classification left, as it stands", () => {
        const held: HeldTurn = { input, reason: "stopped", sessionId: "s-1", ran: true, standing: noCode };
        expect(settleTurn(ended([{ kind: "error", message: "died" }], {}, held)).hold).toStrictEqual({ kind: "held", held });
    });

    test("is proof the run got somewhere when nothing is held", () => {
        expect(settleTurn(ended([{ kind: "delta", text: "done" }])).hold).toStrictEqual({ kind: "got-somewhere", conversationId: "c-1" });
    });
});

// What the card records of the turn's own proof (AgentSummary.proof): read off its tool calls, never asked of the model,
// and never a reason to send the turn back. Checks run after the work lands.
describe("the proof it records", () => {
    const failed: AgentEvent = {
        kind: "tool_call_update",
        id: "t",
        status: "completed",
        content: [{ type: "text", text: "1 failed\n--- [exit 1, 4s]" }],
    };
    const surface: AgentEvent = { ...edit, id: "v", locations: [{ path: `${WORKSPACE_ROOT}/src/Card.vue` }] };
    const looked: AgentEvent = { kind: "tool_call", id: "l", name: "mcp__web__browser_take_screenshot", category: "other", status: "completed" };

    const CHECK = `pnpm test ${"x".repeat(190)}`;

    test.each<[string, readonly AgentEvent[], Partial<Omit<TurnEnd, "frames">>, Omit<TurnProof, "at"> | undefined]>([
        ["the check that passed after the last edit, cut to a line", [edit, check, passed], {}, { verification: "verified", check: CHECK }],
        ["the check that failed", [edit, check, failed], { provider: "codex", isolated: true }, { verification: "failing", check: CHECK }],
        ["code changed and nothing checked", [edit], {}, { verification: "unproven" }],
        ["a rendered file changed and not looked at since", [surface], {}, { verification: "unproven", unviewed: 1 }],
        ["a rendered file looked at since", [surface, looked], {}, { verification: "unproven" }],
        ["nothing for a turn that touched no code, so the last record stands", [{ kind: "delta", text: "nothing to change" }], {}, undefined],
        ["nothing for a spawned child, whose parent's report carries its proof", [edit, check, passed], { spawnedChild: true }, undefined],
    ])("is %s", (_what, stream, change, proof) => {
        const { proof: noted } = settleTurn(ended(stream, change), 5_000);
        expect(noted).toStrictEqual(proof === undefined ? undefined : { conversationId: "c-1", proof: { at: 5_000, ...proof } });
    });
});

test("a cost is unpriced when usage carried none, which is not the same as free or as never having run", () => {
    expect(costOf({ kind: "usage", costUsd: 0.5, inputTokens: 100 })).toMatchObject({ costUsd: 0.5, turns: 1 });
    expect(costOf({ kind: "usage", costUsd: 0 })).not.toHaveProperty("costKnown");
    expect(costOf({ kind: "usage", inputTokens: 500 })).toMatchObject({ costUsd: 0, costKnown: false });
    expect(costOf(undefined)).toMatchObject({ costUsd: 0, turns: 0 });
    expect(costOf(undefined)).not.toHaveProperty("costKnown");
});

test("the output repairs of every frame reach the row, summed counter by counter", () => {
    const first = sumUsage(undefined, { kind: "usage", outputRepairs: { toolNameFixed: 1 } });
    const turn = sumUsage(first, { kind: "usage", outputRepairs: { toolNameFixed: 2, emptyNudged: 1 } });
    expect(costOf(turn).outputRepairs).toEqual({ toolNameFixed: 3, emptyNudged: 1 });
});
