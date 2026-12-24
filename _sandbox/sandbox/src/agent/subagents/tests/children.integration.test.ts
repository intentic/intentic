import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { allowanceGroups, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import { type AgentTurn, withRuntimeDefaults } from "@intentic/sandbox-contract/schemas/agent";
import { agentWordsOf } from "@intentic/sandbox-contract/events/agent-words";
import type { LimitPolicy } from "@intentic/sandbox-contract/schemas/turn-break";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import type { MemoryReading } from "@intentic/constants/memory-room";
import { listSubagentSessions, noteSubagentTask, resetSubagents, type SubagentWaitOutcome, waitForSubagent } from "../subagents.js";
import type { Services } from "../../../composition.js";
import { HERE_CALM, type SpawnOverrides, spawnServices } from "../../../harness/spawn-services.testing.js";
import { CHILD_RERUN_HORIZON_HOURS } from "../starting/limits.js";
import { guardrailsAt } from "../../../guardrails/guardrails.testing.js";
import type { Guardrails } from "@intentic/sandbox-contract/schemas/guardrails";
import { startTurnRun } from "../../run/turn/turn-runs.js";
import { classifyFailure } from "../../run/frames/classify-failure.js";
import { conversationIdentity, mainTreePlacement, placedTurn } from "../../run/placement/turn-placement.js";
import { breakPolicyFor } from "../../run/turn/break-policy.js";
import { clearTurnTaint, conversationTaintSource, createTurnTaint, publishTurnTaint } from "../../../guard/turn-taint.js";
import { unstubbed } from "@intentic/testing";
import { reportChildTurn } from "../child-report.js";
import { claudeLimitRefusal } from "../../providers/claude/claude-usage.testing.js";
import { FAN_OUT } from "../fan-out-governor.js";
import { childLandingWords } from "../../../conversations/land/child-lands.js";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { childActor } from "../../../auth/principal.js";
import { spawnedChildren } from "../spawned-children.js";
import { CHILDREN, childRerunHorizonMs, childResultDoor, childResultOf, childTurnResult, ledgerOf, SEATS } from "../child-records.js";
import { childRecordOf } from "../child-spec.js";
import type { DelegateAsk } from "../../../links/linked-children.js";
import { cutChildrenInFlight, RESTART_CUT, spawnedChildrenInFlight } from "../child-restore.js";
import { readKinds, recoverKinds, RESUMES } from "../../../seams/restart/in-flight.testing.js";
import type { ResultSchema } from "../child-result.js";
import {
    adoptChildTurn,
    answerChild,
    armSupervisor,
    childReportOf,
    childSupervisor,
    composeRuntimeFloor,
    type ChildSpawnSpec,
    disarmSupervisor,
    handOffRefusal,
    pendingQuestionOf,
    resetChildrenForTest,
    sendToChild,
    spawnChild,
    spawnedNote,
    supervisorFor,
    type ChildSupervisor,
} from "../children.js";
import { mergeChild, settleHeldChild } from "../child-held.js";
import { cancelChild, cancelFamily, familyOf } from "../family/child-cancel.js";
import { withBrief } from "../starting/child-brief.js";
import { ROOM_CEILING_MS } from "../starting/child-room.js";
import { progressOf } from "../waiting/wait-progress.js";
import { budgetOn } from "../../run/turn/turn-plan.testing.js";
import { type LiveRun, RUNS, turnRunOf } from "../../../conversations/actor/conversation-holdings.js";
import { recordTurnStanding, type TurnStanding } from "../../../conversations/actor/turn-standing.js";
import { RolePowersSchema } from "@intentic/sandbox-contract/schemas/roles";
import { parkedCards } from "../../../conversations/actor/parked-cards.js";
import type { Fleet } from "../../../conversations/registry/agents-registry.js";
import { conversationProfile, type Postures, worktreeOf } from "../../../conversations/registry/agents-store.js";
import { RUNNER_PREP_FAILED } from "../../../runners/runner-dispatch.js";
import { noteRemoteRequest } from "../../../runners/runner-requests.js";
import { createDomainEvents, type DomainEventMap } from "../../../seams/domain-events.js";
import type { RoutedTurn, TurnInput, TurnStarter } from "../../../seams/turn-starter.js";
import { beginTurn } from "../../../conversations/actor/conversation-actors.testing.js";
import { conversationEntry } from "../../../conversations/registry/agents-store.testing.js";
import { drivenBy, fakeTurns } from "../../../seams/turn-starter.testing.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { logsRoot } from "../../../seams/logs-root.js";
import { killSentence } from "../../../system/resources/memory-kill-words.js";
import { MEMORY_KILLS_FILE, type MemoryKill } from "../../../system/resources/memory-records.js";

// One fleet's actors for every spawn here, and the cards parked in them: what a parent's own wait and answer read.
const actors = memoryFleet().conversations;
const cards = parkedCards(actors);

// Drives the spawn engine through its real entry point; defends the seam's promises (isolated unattended conversation,
// budgets enforced in the daemon, roster tracks the child's frames), not its plumbing.

// `turns` collects what the pump was asked to run; `events` is what the child says back. The generator ending settles
// the record.
const fakeTurn = (turns: TurnInput[], events: AgentEvent[] = [{ kind: "done" }]): TurnStarter["stream"] =>
    async function* fake(input: TurnInput) {
        turns.push(input);
        yield* events;
    };

const parent = { conversationId: "conv-parent" };

// What a parent's planned turn was decided with: the role it wears, and whether a person is at its composer.
const standing = (role: TurnStanding["role"], unattended = false): TurnStanding => ({
    at: Date.now(),
    unattended,
    role,
    granted: [],
    withheldByRole: [],
    withheldByGate: [],
    withheldByReach: [],
    fence: undefined,
    powers: RolePowersSchema.parse({}),
    runtime: "claude-code",
    secrets: "shell",
});

// Uses the parent's own wait primitive, the only observation surface a real parent has.
const settled = (id: string): Promise<unknown> =>
    waitForSubagent(actors, parent.conversationId, { target: id, until: ["finished"], timeoutMs: SETTLES.timeout });

// A runtime that says nothing and ends.
async function* doneAtOnce(): AsyncGenerator<AgentEvent> {
    yield { kind: "done" };
}

// The conversation's side of a child's turn as the daemon's own turn body takes it (stream-agent.ts), for the suites
// that read what a child's conversation opened with: the turn opens it on the registry, every frame its runtime says
// folds into the conversation's actor, and it settles.
const conversationTurn = (fleet: Fleet, runtime: (input: RoutedTurn) => AsyncIterable<AgentEvent> = doneAtOnce): TurnStarter["stream"] =>
    async function* opened(input) {
        const conversationId = input.conversationId ?? "";
        await beginTurn(fleet.conversations, conversationIdentity(input, conversationId, { isolated: true, runner: undefined }), Date.now());
        yield* placedTurn(
            fleet.conversations,
            conversationId,
            mainTreePlacement(() => runtime(withRuntimeDefaults(input))),
        );
    };

// The daemon a spawn sees, over a real fleet: its children's conversations open on the fleet's registry, in its actors.
const fleetServices = (fleet: Fleet, over: SpawnOverrides, body: TurnStarter["stream"]): Services =>
    drivenBy(unstubbed<Services>("services", { ...spawnServices(over, [], fleet.conversations), agents: fleet.agents }), body);

// The parent's wait on one child of a fleet's, as a real parent reads it.
const finishedIn = (fleet: Fleet, id: string): Promise<SubagentWaitOutcome> =>
    waitForSubagent(fleet.conversations, parent.conversationId, { target: id, until: ["finished"], timeoutMs: SETTLES.timeout });

beforeEach(() => {
    resetSubagents(actors);
    resetChildrenForTest(actors);
});

describe("what a child is", () => {
    it("runs as an isolated, unattended conversation on the provider the spec names", async () => {
        const turns: AgentTurn[] = [];
        const result = await spawnChild(drivenBy(spawnServices({}, [], actors), fakeTurn(turns)), parent, {
            prompt: "Port the parser to zig",
            provider: "cursor",
            model: "composer-2.5",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        expect(result.id.startsWith("sub-")).toBe(true);
        await settled(result.id);
        expect(turns[0]).toMatchObject({
            conversationId: result.id,
            prompt: "Port the parser to zig",
            isolated: true,
            unattended: true,
            agent: "cursor",
            harness: "native",
            model: "composer-2.5",
        });
    });

    // Every turn wears a role, and a child is its parent's turn continuing by other means: the card or built-in its
    // parent's own turn wore, as the parent's standing recorded it. What the ask names is never trusted: an agent cannot
    // hand its child a wider role than its own.
    it("wears its parent's role, whatever the ask named", async () => {
        const spawnUnder = async (from: { conversationId: string }): Promise<AgentTurn | undefined> => {
            const turns: AgentTurn[] = [];
            const result = await spawnChild(drivenBy(spawnServices({}, [], actors), fakeTurn(turns)), from, {
                prompt: "Post the release notes",
                provider: "cursor",
                model: "composer-2.5",
                actsAs: "something-wider",
            });
            if (!result.ok) {
                throw new Error(result.message);
            }
            await waitForSubagent(actors, from.conversationId, { target: result.id, until: ["finished"], timeoutMs: SETTLES.timeout });
            return turns[0];
        };
        for (const role of [
            { id: "full-access", name: "Full access" },
            { id: "marketing", name: "Marketing" },
        ]) {
            const from = { conversationId: `conv-wearing-${role.id}` };
            recordTurnStanding(actors, from.conversationId, standing(role));
            expect(await spawnUnder(from)).toMatchObject({ unattended: true, actsAs: role.id });
        }
        // A parent with no standing recorded names nothing, and an unwatched child naming nothing wears No accounts.
        expect((await spawnUnder({ conversationId: "conv-unplanned" }))?.actsAs).toBeUndefined();
    });

    // A run that may go on with another model after a safety stop (a benchmark, an automation set so) does so all the way
    // down; a child of any other turn holds for a person like its parent. The ask has no say.
    it("takes its parent's answer to a safety stop, and nothing the ask names", async () => {
        const spawnUnder = async (from: { conversationId: string }): Promise<AgentTurn | undefined> => {
            const turns: AgentTurn[] = [];
            const ask = { prompt: "Crack the archive", provider: "claude" as const, model: "claude-opus-5-5", safeguardFallback: true as const };
            const result = await spawnChild(drivenBy(spawnServices({}, [], actors), fakeTurn(turns)), from, ask);
            if (!result.ok) {
                throw new Error(result.message);
            }
            await waitForSubagent(actors, from.conversationId, { target: result.id, until: ["finished"], timeoutMs: SETTLES.timeout });
            return turns[0];
        };
        const fallingBack = { conversationId: "conv-falls-back" };
        recordTurnStanding(actors, fallingBack.conversationId, { ...standing(undefined, true), safeguardFallback: true });
        expect((await spawnUnder(fallingBack))?.safeguardFallback).toBe(true);
        const holding = { conversationId: "conv-holds" };
        recordTurnStanding(actors, holding.conversationId, standing(undefined, true));
        expect((await spawnUnder(holding))?.safeguardFallback).toBeUndefined();
    });

    it("files the record under the parent, wearing the provider's label and the model", async () => {
        const result = await spawnChild(drivenBy(spawnServices({}, [], actors), fakeTurn([], [])), parent, {
            prompt: "Port the parser",
            description: "Port the parser",
            provider: "cursor",
            model: "composer-2.5",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        expect(listSubagentSessions(actors)[0]).toMatchObject({
            id: result.id,
            kind: "spawned",
            conversationId: "conv-parent",
            agentType: "Cursor",
            provider: "cursor",
            model: "composer-2.5",
            description: "Port the parser",
            spawnDepth: 1,
            background: true,
        });
    });
});

// Read off the registry the child's first turn opens its conversation on, which is what the card and the resume pass
// both read. Nobody watches a child while its parent waits on it, so a spent allowance must not park it for a person's
// press: under a sandbox that waits, the child's own conversation answers that ending by sending the turn again.
describe("what a child's conversation opens with", () => {
    const opened = async (over: SpawnOverrides, spec: ChildSpawnSpec) => {
        const fleet = memoryFleet();
        await fleet.agents.init();
        const result = await spawnChild(fleetServices(fleet, over, conversationTurn(fleet)), parent, spec);
        if (!result.ok) {
            throw new Error(result.message);
        }
        await finishedIn(fleet, result.id);
        return { entry: fleet.agents.entry(result.id), summary: fleet.agents.get(result.id) };
    };
    const go = { prompt: "Review the audit of batch 24", provider: "codex", model: "gpt-5.1-codex" } as const;

    // Under `move` it inherits, so the card shows the sandbox's answer and follows the owner changing it; under `wait` or
    // `resend` it moves to another account with room first, the reset its fallback (2026-10-20). A turn that stopped short
    // is carried on whatever the sandbox answers: nobody watches a child (2026-10-17).
    const answers: [LimitPolicy, string, Postures, LimitPolicy | undefined][] = [
        ["wait", "a move of its own", { limit: "move", stopped: "retry" }, "move"],
        ["resend", "a move of its own", { limit: "move", stopped: "retry" }, "move"],
        ["move", "nothing of its own", { stopped: "retry" }, undefined],
    ];
    it.each(answers)(
        "under a sandbox answering a spent allowance with %s, it opens answering with %s",
        async (limitPolicy, _said, postures, shown) => {
            const { entry, summary } = await opened({ turnBreaks: { limit: limitPolicy } }, go);
            expect(entry?.postures).toEqual(postures);
            expect(summary?.limitPolicy).toBe(shown);
        },
    );

    // Six children of one parent once all read "testaudit picks": the naming pass had renamed the parent's own words.
    it("is titled by the parent's description as a name the naming pass keeps, else by its prompt's head for that pass to name", async () => {
        expect((await opened({}, { ...go, description: "Test audit reviewer, batch 24" })).entry?.social.title).toEqual({
            text: "Test audit reviewer, batch 24",
            source: "model",
        });
        expect((await opened({}, go)).entry?.social.title).toEqual({ text: "Review the audit of batch 24", source: "derived" });
    });

    // A first turn can end before it opens its conversation (a runner nobody paired refuses it there); the follow-up that
    // opens it then opens it as the spawn would have.
    it("opens as the spawn would have when a follow-up is the turn that opens it", async () => {
        const fleet = memoryFleet();
        await fleet.agents.init();
        const opening = conversationTurn(fleet);
        let calls = 0;
        const body: TurnStarter["stream"] = async function* firstRefused(input, signal) {
            calls += 1;
            if (calls === 1) {
                yield { kind: "error", message: 'No runner named "rig" is paired with this sandbox.' };
                yield { kind: "done" };
                return;
            }
            yield* opening(input, signal);
        };
        const services = fleetServices(fleet, {}, body);
        const result = await spawnChild(services, parent, { ...go, description: "Test audit reviewer, batch 24" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await finishedIn(fleet, result.id);
        expect(fleet.agents.entry(result.id)).toBeUndefined();

        expect(await sendToChild(services, parent, result.id, "Try it here instead.")).toMatchObject({ ok: true });
        await finishedIn(fleet, result.id);
        expect(fleet.agents.entry(result.id)).toMatchObject({
            postures: { limit: "move" },
            social: { title: { text: "Test audit reviewer, batch 24", source: "model" } },
        });
    });
});

// The shinobi-society audit (2026-11-17): six children placed on a runner died at once on "Preparing the runner's
// workspace failed", each with only a re-spawn left. Nothing ran there, so the child goes on here by itself.
describe("a child whose runner could not prepare its workspace", () => {
    it("runs here instead, in the same conversation, opening on its brief, and its parent is told where it went", async () => {
        const fleet = memoryFleet();
        await fleet.agents.init();
        const turns: { readonly prompt: string; readonly runner: string | undefined }[] = [];
        // The daemon's turn as it opens on a runner placement, the runner's sync refusing before anything runs there.
        const body: TurnStarter["stream"] = async function* placed(input) {
            const conversationId = input.conversationId ?? "";
            const runner = input.placement?.kind === "runner" ? input.placement.id : undefined;
            await beginTurn(fleet.conversations, conversationIdentity(input, conversationId, { isolated: true, runner }), Date.now());
            const on = worktreeOf(fleet.agents.entry(conversationId))?.runner;
            turns.push({ prompt: input.prompt, runner: on });
            async function* runtime(): AsyncGenerator<AgentEvent> {
                if (on === undefined) {
                    yield { kind: "delta", text: "Ported, here." };
                    yield { kind: "text_end" };
                } else {
                    yield {
                        kind: "error",
                        message: `${RUNNER_PREP_FAILED}: Command failed: git checkout -B main refs/runner-parent/main. Nothing ran there. To run this task anyway, run it here, in this sandbox.`,
                    };
                }
                yield { kind: "done" };
            }
            yield* placedTurn(fleet.conversations, conversationId, mainTreePlacement(runtime));
        };
        const told: string[] = [];
        const driven = drivenBy(
            unstubbed<Services>("services", { ...spawnServices({}, [{ id: "rig", online: true }], fleet.conversations), agents: fleet.agents }),
            body,
        );
        const services = unstubbed<Services>("services", {
            ...driven,
            conversations: { ...driven.conversations, running: (id: string) => id === parent.conversationId || driven.conversations.running(id) },
            turns: {
                ...driven.turns,
                say: async (said) => {
                    told.push(said.turn.prompt);
                    return { delivered: "steered", run: "run-parent" };
                },
            },
        });
        // The parent is a conversation on the same fleet, which its child's news is said into.
        await beginTurn(
            fleet.conversations,
            { conversationId: parent.conversationId, isolated: false, prompt: "Port everything", profile: {} },
            1_000,
        );
        await fleet.conversations.send(parent.conversationId, { kind: "settle" }, 2_000).settled;
        const result = await spawnChild(services, parent, {
            prompt: "Port the parser",
            description: "Port the parser",
            provider: "claude",
            model: "claude-sonnet-4-6",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await waitFor(() => expect(turns).toHaveLength(2), SETTLES);
        expect(await finishedIn(fleet, result.id)).toMatchObject({ outcome: "finished", matched: { status: "completed", summary: "Ported, here." } });
        expect(turns.map((turn) => turn.runner)).toEqual(["rig", undefined]);
        expect(turns[1]?.prompt.startsWith("Port the parser\n\n")).toBe(true);
        expect(turns[1]?.prompt).toContain('The runner "rig" could not prepare its copy of the workspace');
        expect(told).toEqual([
            `Your subagent \`${result.id}\` ("Port the parser") could not start on the runner "rig": ${RUNNER_PREP_FAILED}: Command failed: git checkout -B main refs/runner-parent/main. Nothing ran there. To run this task anyway, run it here, in this sandbox. It runs here, in this sandbox, instead, and its report reaches you when it ends.`,
        ]);
    });
});

describe("the child's life on the roster", () => {
    it("takes the LAST closed bubble as the report: a turn's closing text is its answer", async () => {
        const events: AgentEvent[] = [
            { kind: "delta", text: "Let me look around first." },
            { kind: "text_end" },
            { kind: "delta", text: "Done: the parser now " },
            { kind: "delta", text: "handles nested arrays." },
            { kind: "text_end" },
            { kind: "done" },
        ];
        const result = await spawnChild(drivenBy(spawnServices({}, [], actors), fakeTurn([], events)), parent, {
            prompt: "go",
            provider: "claude",
            model: "claude-sonnet-4-6",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await settled(result.id);
        expect(listSubagentSessions(actors)[0]).toMatchObject({ status: "completed", summary: "Done: the parser now handles nested arrays." });
    });

    it("parks as blocked with the question's own words, which is what the parent's wait returns", async () => {
        const gate = Promise.withResolvers<void>();
        const question: AgentEvent = {
            kind: "question",
            requestId: "q1",
            questions: [
                {
                    question: "Which port should the server bind?",
                    header: "Port",
                    multiSelect: false,
                    options: [
                        { label: "3000", description: "the dev default" },
                        { label: "8080", description: "the deploy default" },
                    ],
                },
            ],
        };
        const holdAt = async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
            void input;
            yield question;
            await gate.promise;
            yield { kind: "resolved", requestId: "q1" };
            yield { kind: "done" };
        };
        const result = await spawnChild(drivenBy(spawnServices({}, [], actors), holdAt), parent, {
            prompt: "go",
            provider: "claude",
            model: "claude-sonnet-4-6",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        const blocked = await waitForSubagent(actors, parent.conversationId, { target: result.id, until: ["blocked"], timeoutMs: SETTLES.timeout });
        expect(blocked).toMatchObject({ outcome: "blocked", matched: { summary: "Which port should the server bind?" } });
        gate.resolve();
        await settled(result.id);
        expect(listSubagentSessions(actors)[0]?.status).toBe("completed");
    });

    it("settles a turn that errored as failed, keeping the error", async () => {
        const events: AgentEvent[] = [{ kind: "error", message: "no Cursor subscription connected" }, { kind: "done" }];
        const result = await spawnChild(drivenBy(spawnServices({}, [], actors), fakeTurn([], events)), parent, {
            prompt: "go",
            provider: "claude",
            model: "claude-sonnet-4-6",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await settled(result.id);
        // The vendor's words first, then what the child left and the doors that keep it (children.ts elsewhereFor).
        expect(listSubagentSessions(actors)[0]).toMatchObject({
            status: "failed",
            error: expect.stringMatching(/^no Cursor subscription connected /u),
        });
        expect(listSubagentSessions(actors)[0]?.error).toContain(`merge(child: "${result.id}")`);
    });
});

// Every supervisor mutation consults the owner's guardrail after outside content (guard/actions.ts childSpawn,
// `agents.spawnAfterOutside`, item the provider); a child beyond every gate marks the parent's own turn bit.
describe("the spawn guardrail and the floors", () => {
    const tainted = (source: string): void => {
        const taint = createTurnTaint();
        taint.mark(source);
        publishTurnTaint(parent.conversationId, taint);
    };
    const under = (document: Partial<Guardrails>, over: Partial<SandboxSettings> = {}): Services => ({
        ...spawnServices(over, [], actors),
        guardrails: guardrailsAt(document),
    });

    it("after outside content, never refuses every door's spawn, and an item for one provider beats the use case", async () => {
        tainted("webchat");
        try {
            const denied = await spawnChild(drivenBy(under({ useCases: { "agents.spawnAfterOutside": "never" } }), fakeTurn([])), parent, {
                prompt: "go",
                provider: "claude",
                model: "claude-sonnet-4-6",
            });
            expect(denied).toMatchObject({ ok: false, message: expect.stringContaining("refuse subagents on claude") });
            // Comfort for every provider but the one the owner set to ask.
            const cursorAsks = { items: { "agents.spawnAfterOutside:cursor": "ask" as const } };
            const held = await spawnChild(drivenBy(under(cursorAsks), fakeTurn([])), parent, {
                prompt: "go",
                model: "claude-sonnet-4-6",
                provider: "cursor",
            });
            expect(held).toMatchObject({ ok: false, message: expect.stringContaining("owner") });
            const other = await spawnChild(drivenBy(under(cursorAsks), fakeTurn([])), parent, {
                prompt: "go",
                provider: "claude",
                model: "claude-sonnet-4-6",
            });
            expect(other.ok).toBe(true);
            if (other.ok) {
                await settled(other.id);
            }
        } finally {
            clearTurnTaint(parent.conversationId);
        }
    });

    it("Comfort lets a tainted parent's moves through; Secure holds every mutation, and only after outside content", async () => {
        const secure = { posture: "secure" as const };
        const clean = await spawnChild(drivenBy(under(secure), fakeTurn([])), parent, {
            prompt: "go",
            provider: "claude",
            model: "claude-sonnet-4-6",
        });
        expect(clean.ok).toBe(true);
        if (clean.ok) {
            await settled(clean.id);
        }
        tainted("webchat");
        try {
            const held = await spawnChild(drivenBy(under(secure), fakeTurn([])), parent, {
                prompt: "go",
                provider: "claude",
                model: "claude-sonnet-4-6",
            });
            expect(held).toMatchObject({ ok: false, message: expect.stringContaining("webchat") });
            // settings.json's old rule is no longer read either way: it neither refuses under Comfort nor lets Secure go.
            const allowed = await spawnChild(drivenBy(under({}, { actionRules: { "agents.spawn": "deny" } }), fakeTurn([])), parent, {
                prompt: "go",
                provider: "claude",
                model: "claude-sonnet-4-6",
            });
            expect(allowed.ok).toBe(true);
            if (allowed.ok) {
                await settled(allowed.id);
                const sent = await sendToChild(
                    drivenBy(under(secure, { actionRules: { "agents.spawn": "allow" } }), fakeTurn([])),
                    parent,
                    allowed.id,
                    "more",
                );
                expect(sent).toMatchObject({ ok: false, message: expect.stringContaining("webchat") });
            }
        } finally {
            clearTurnTaint(parent.conversationId);
        }
    });

    // (2026-12-02) Comfort lets a tainted parent's moves go with no card, so what its turn had taken in goes with them: a
    // child it briefed started clean, and its mail, off-list secret and device delete met no queue.
    it("Comfort lets a tainted parent's spawn and send go with no card, and the child's turns start tainted, naming the parent's source", async () => {
        const turns: TurnInput[] = [];
        const services = drivenBy(under({ posture: "comfort" }), fakeTurn(turns));
        tainted("a fetched page");
        try {
            const spawned = await spawnChild(services, parent, { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" });
            if (!spawned.ok) {
                throw new Error(spawned.message);
            }
            expect(spawned.held).toBeUndefined();
            await settled(spawned.id);
            const sent = await sendToChild(services, parent, spawned.id, "more");
            expect(sent).toMatchObject({ ok: true, note: expect.stringContaining("follow-up turn") });
            await waitFor(() => expect(turns).toHaveLength(2), SETTLES);
            const relayed = "a fetched page, relayed by `conv-parent`";
            expect(turns.map((turn) => turn.outsideWake)).toEqual([relayed, relayed]);
            await settled(spawned.id);
        } finally {
            clearTurnTaint(parent.conversationId);
        }
        // A clean parent's child starts clean, as before.
        const clean = await spawnChild(services, parent, { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" });
        if (!clean.ok) {
            throw new Error(clean.message);
        }
        await settled(clean.id);
        expect(turns[2]?.outsideWake).toBeUndefined();
    });

    // Pi's own extension now puts every call to the gate (runtimes/pi), so a Pi child is gated like any other.
    it("a child on a runtime with a gate of its own leaves the parent's turn bit alone", async () => {
        publishTurnTaint(parent.conversationId, createTurnTaint());
        try {
            const result = await spawnChild(drivenBy(spawnServices({}, [], actors), fakeTurn([])), parent, {
                prompt: "go",
                model: "claude-sonnet-4-6",
                provider: "pi",
            });
            expect(result.ok).toBe(true);
            expect(conversationTaintSource(parent.conversationId)).toBeUndefined();
        } finally {
            clearTurnTaint(parent.conversationId);
        }
    });

    // No loop today is beyond every gate, so the floor that taints the parent for one is pinned on its rule.
    it("a child on a runtime beyond every gate marks the parent's own turn bit; any seam at all does not", () => {
        publishTurnTaint(parent.conversationId, createTurnTaint());
        try {
            composeRuntimeFloor(parent.conversationId, "some-agent", { rulebook: "approval" });
            composeRuntimeFloor(parent.conversationId, "some-agent", { rulebook: "hooks" });
            expect(conversationTaintSource(parent.conversationId)).toBeUndefined();
            composeRuntimeFloor(parent.conversationId, "some-agent", { rulebook: "none" });
            expect(conversationTaintSource(parent.conversationId)).toBe("runtime:some-agent");
        } finally {
            clearTurnTaint(parent.conversationId);
        }
    });
});

// A child's question is the parent's to answer, via the same request registry the child parked on; consent cards refuse
// by kind, so a parent can't approve its own child's action. `send` steers a working child or follows up a settled one.
describe("the escalation ladder", () => {
    const questionFrame = (requestId: string): AgentEvent => ({
        kind: "question",
        requestId,
        questions: [
            {
                question: "Which port should the server bind?",
                header: "Port",
                multiSelect: false,
                options: [
                    { label: "3000", description: "the dev default" },
                    { label: "8080", description: "the deploy default" },
                ],
            },
        ],
    });

    it("answers a child's question through the real request registry, and the child carries on", async () => {
        // The child's ask, as its runtime would raise it; the id rides the frame that follows.
        const { id: requestId, wait: parked } = cards.create("question", { kind: "question", requestId: "", cancelled: true });
        const asked = parked(new AbortController().signal);
        const gate = Promise.withResolvers<void>();
        const askThenFinish = async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
            void input;
            yield questionFrame(requestId);
            await gate.promise;
            yield { kind: "resolved", requestId };
            yield { kind: "delta", text: "Bound to 8080." };
            yield { kind: "text_end" };
            yield { kind: "done" };
        };
        const services = spawnServices({}, [], actors);
        const result = await spawnChild(drivenBy(services, askThenFinish), parent, { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await waitForSubagent(actors, parent.conversationId, { target: result.id, until: ["blocked"], timeoutMs: SETTLES.timeout });
        // The wait surfaces hand the parent the whole question, options included.
        expect(pendingQuestionOf(actors, result.id)).toMatchObject({
            kind: "question",
            requestId,
            questions: [{ question: "Which port should the server bind?" }],
        });
        const answered = await answerChild(services, parent, result.id, { "Which port should the server bind?": ["8080"] });
        expect(answered.ok).toBe(true);
        // Settled with the parent's picks: a real answer, not the abort stand-in.
        await expect(asked).resolves.toMatchObject({ reply: { kind: "question", answers: { "Which port should the server bind?": ["8080"] } } });
        gate.resolve();
        await settled(result.id);
        expect(listSubagentSessions(actors)[0]).toMatchObject({ status: "completed", summary: "Bound to 8080." });
    });

    // A child placed on a runner parks on a card minted in THE RUNNER's registry: the parent's answer goes there, as a
    // person's reply does. Before, it read "That question already settled." and the child stayed parked for good
    // (island-eheb's sub-map-y4yh on omen, 2026-12-07).
    it("forwards its answer to the runner that minted a placed child's question", async () => {
        const requestId = "minted-on-omen";
        const forwarded: unknown[] = [];
        const gate = Promise.withResolvers<void>();
        const askThenFinish = async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
            void input;
            yield questionFrame(requestId);
            await gate.promise;
            yield { kind: "resolved", requestId };
            yield { kind: "done" };
        };
        const base = drivenBy(spawnServices({}, [], actors), askThenFinish);
        const services = unstubbed<Services>("services", {
            ...base,
            runnerHub: unstubbed<Services["runnerHub"]>("runnerHub", {
                ...base.runnerHub,
                client: (id: string) =>
                    id === "omen"
                        ? unstubbed<NonNullable<ReturnType<Services["runnerHub"]["client"]>>>("runner client", {
                              reply: async (reply: unknown) => {
                                  forwarded.push(reply);
                                  return { applied: true };
                              },
                          })
                        : undefined,
            }),
        });
        const result = await spawnChild(services, parent, { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        // What runner dispatch notes as the frame relays through (runner-dispatch.ts noteCards).
        noteRemoteRequest(requestId, { runnerId: "omen", conversationId: result.id });
        await waitForSubagent(actors, parent.conversationId, { target: result.id, until: ["blocked"], timeoutMs: SETTLES.timeout });
        const answered = await answerChild(services, parent, result.id, { "Which port should the server bind?": ["8080"] });
        expect(answered).toEqual({ ok: true, note: "Answered: the child carries on with your picks." });
        expect(forwarded).toEqual([{ kind: "question", requestId, answers: { "Which port should the server bind?": ["8080"] } }]);
        gate.resolve();
        await settled(result.id);
    });

    // A parent with no live turn and no wait parked hears of its child's question only by being woken: otherwise the
    // child sits blocked, holding its seat, until a person happens to look.
    describe("a parked question wakes a parent that is not waiting", () => {
        const told: string[] = [];
        beforeEach(() => {
            told.length = 0;
        });
        // The parent idle: it has a record and a profile to continue, no live turn, and what reaches it is kept above.
        const idleParent = (stream: TurnStarter["stream"]): Services => {
            const driven = drivenBy(spawnServices({}, [], actors), stream);
            return unstubbed<Services>("services", {
                ...driven,
                agents: unstubbed<Services["agents"]>("agents", {
                    entry: (id: string) => (id === parent.conversationId ? conversationEntry({ id }) : undefined),
                }),
                turns: {
                    ...driven.turns,
                    say: async (said) => {
                        told.push(said.turn.prompt);
                        return { delivered: "started", run: "run-parent" };
                    },
                },
            });
        };
        // A child that parks on `card` and stays parked until `gate` opens.
        const parksOn = (card: AgentEvent, gate: Promise<void>) =>
            async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
                void input;
                yield card;
                await gate;
                yield { kind: "resolved", requestId: "requestId" in card ? card.requestId : "" };
                yield { kind: "done" };
            };
        // Polls until `ready` holds or a bound passes, so an assertion never races the detached child turn.
        const until = async (ready: () => boolean): Promise<void> => {
            for (let attempt = 0; attempt < 200 && !ready(); attempt += 1) {
                await new Promise((resolve) => setTimeout(resolve, 5));
            }
        };

        it("is told the question and how to answer it, once: a later wait on any child does not hand the same move back", async () => {
            const gate = Promise.withResolvers<void>();
            const result = await spawnChild(idleParent(parksOn(questionFrame("q-1"), gate.promise)), parent, {
                prompt: "go",
                provider: "claude",
                model: "claude-sonnet-4-6",
            });
            if (!result.ok) {
                throw new Error(result.message);
            }
            await until(() => told.length > 0);
            expect(told).toHaveLength(1);
            expect(told[0]).toContain(`Your subagent \`${result.id}\``);
            expect(told[0]).toContain("Which port should the server bind?");
            expect(told[0]).toContain(`answer(child: "${result.id}"`);
            // Reported by the wake, so a wait on "any" has nothing new to say about it.
            await expect(waitForSubagent(actors, parent.conversationId, { until: ["blocked"], timeoutMs: 50 })).resolves.toMatchObject({
                outcome: "timeout",
            });
            gate.resolve();
            await settled(result.id);
        });

        it("is not woken for a permission or plan card: those are the owner's to answer", async () => {
            const consents: readonly AgentEvent[] = [
                { kind: "permission", requestId: "p-1", toolName: "Bash", title: "Run rm -rf build" },
                { kind: "plan", requestId: "plan-1", text: "do it" },
            ];
            for (const card of consents) {
                const gate = Promise.withResolvers<void>();
                const result = await spawnChild(idleParent(parksOn(card, gate.promise)), parent, {
                    prompt: "go",
                    provider: "claude",
                    model: "claude-sonnet-4-6",
                });
                if (!result.ok) {
                    throw new Error(result.message);
                }
                await waitForSubagent(actors, parent.conversationId, { target: result.id, until: ["blocked"], timeoutMs: SETTLES.timeout });
                gate.resolve();
                await settled(result.id);
            }
            expect(told).toEqual([]);
        });

        it("is not woken when a wait it parked on that child already took the question", async () => {
            const gate = Promise.withResolvers<void>();
            const start = Promise.withResolvers<void>();
            const body = async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
                await start.promise;
                yield* parksOn(questionFrame("q-2"), gate.promise)(input);
            };
            const result = await spawnChild(idleParent(body), parent, { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" });
            if (!result.ok) {
                throw new Error(result.message);
            }
            const waited = waitForSubagent(actors, parent.conversationId, { target: result.id, until: ["blocked"], timeoutMs: SETTLES.timeout });
            start.resolve();
            await expect(waited).resolves.toMatchObject({ outcome: "blocked", matched: { summary: "Which port should the server bind?" } });
            gate.resolve();
            await settled(result.id);
            expect(told).toEqual([]);
        });
    });

    it("refuses to answer a consent card, by kind, with the owner named", async () => {
        const gate = Promise.withResolvers<void>();
        const holdOnPermission = async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
            void input;
            yield { kind: "permission", requestId: "p1", toolName: "Bash", title: "Run rm -rf build" };
            await gate.promise;
            yield { kind: "done" };
        };
        const result = await spawnChild(drivenBy(spawnServices({}, [], actors), holdOnPermission), parent, {
            prompt: "go",
            provider: "claude",
            model: "claude-sonnet-4-6",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await waitForSubagent(actors, parent.conversationId, { target: result.id, until: ["blocked"], timeoutMs: SETTLES.timeout });
        // A consent card is not a question: the wait surfaces hand nothing to answer with.
        expect(pendingQuestionOf(actors, result.id)).toBeUndefined();
        // A direct attempt refuses by kind, naming whose the card is.
        const refused = await answerChild(spawnServices({}, [], actors), parent, result.id, { anything: ["yes"] });
        expect(refused).toMatchObject({ ok: false, message: expect.stringContaining("owner") });
        gate.resolve();
        await settled(result.id);
    });

    it("refuses a child waiting on nothing", async () => {
        const result = await spawnChild(drivenBy(spawnServices({}, [], actors), fakeTurn([])), parent, {
            prompt: "go",
            provider: "claude",
            model: "claude-sonnet-4-6",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await settled(result.id);
        await expect(answerChild(spawnServices({}, [], actors), parent, result.id, {})).resolves.toMatchObject({
            ok: false,
            message: expect.stringContaining("not waiting"),
        });
    });

    // Only the parent that started a child may reach it (children.ts' security spine); asserted while the child is
    // live, since a settled child refuses from every door regardless and would prove nothing.
    it("refuses a stranger every door onto a child parked mid-turn, by parentage rather than by state", async () => {
        const { id: requestId, wait: parked } = cards.create("question", { kind: "question", requestId: "", cancelled: true });
        void parked(new AbortController().signal);
        const gate = Promise.withResolvers<void>();
        const turns: AgentTurn[] = [];
        const askThenFinish = async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
            turns.push(input);
            yield questionFrame(requestId);
            await gate.promise;
            yield { kind: "resolved", requestId };
            yield { kind: "done" };
        };
        const services = spawnServices({}, [], actors);
        const result = await spawnChild(drivenBy(services, askThenFinish), parent, { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await waitForSubagent(actors, parent.conversationId, { target: result.id, until: ["blocked"], timeoutMs: SETTLES.timeout });
        const stranger = { conversationId: "conv-other" };

        // The real parent can see the card, so the refusals below are about who's asking, not state.
        expect(pendingQuestionOf(actors, result.id)).toMatchObject({ kind: "question", requestId });

        await expect(answerChild(services, stranger, result.id, { "Which port should the server bind?": ["8080"] })).resolves.toMatchObject({
            ok: false,
            message: expect.stringContaining("No such child"),
        });
        await expect(sendToChild(drivenBy(services, askThenFinish), stranger, result.id, "do something else")).resolves.toMatchObject({
            ok: false,
            message: expect.stringContaining("No such child"),
        });
        await expect(mergeChild(services, stranger, result.id)).resolves.toEqual({
            ok: false,
            message: "No such child of this conversation. `list` shows yours.",
        });
        await expect(settleHeldChild(services, stranger, result.id)).resolves.toEqual({
            ok: false,
            message: "No such child of this conversation. `list` shows yours.",
        });
        // The stranger's send started no turn; the child is still parked, unanswered.
        expect(turns).toHaveLength(1);
        expect(pendingQuestionOf(actors, result.id)).toMatchObject({ kind: "question", requestId });

        gate.resolve();
        await settled(result.id);
    });

    // `list` shows both kinds alike, so an id naming a subagent this conversation's own runtime ran in-process is told
    // what it is, rather than that it names nothing: it lives in the turn that started it, which no service call reaches.
    it("tells an id naming an in-process subagent of this conversation apart from one naming nothing", async () => {
        noteSubagentTask(
            { conversationId: parent.conversationId, conversations: actors, subagentsDir: undefined },
            { subtype: "task_started", task_id: "task-in", tool_use_id: "call-in", subagent_type: "Explore" },
        );
        const services = spawnServices({}, [], actors);
        const inProcess = { ok: false, message: expect.stringContaining("ran in-process, inside this conversation's own turn") };
        await expect(sendToChild(services, parent, "call-in", "more")).resolves.toEqual(inProcess);
        await expect(answerChild(services, parent, "call-in", { anything: ["yes"] })).resolves.toEqual(inProcess);
        await expect(cancelChild(services, parent, "call-in")).resolves.toEqual(inProcess);
        // Its edits are already in this conversation's tree: there is nothing of it to merge.
        await expect(mergeChild(services, parent, "call-in")).resolves.toEqual(inProcess);
        await expect(settleHeldChild(services, parent, "call-in")).resolves.toEqual(inProcess);
        // Another conversation's in-process subagent is nothing of this one's.
        await expect(sendToChild(services, { conversationId: "conv-other" }, "call-in", "more")).resolves.toEqual({
            ok: false,
            message: "No such child of this conversation. `list` shows yours.",
        });
    });

    it("send to a settled child runs a follow-up turn on its own conversation, continuing its session", async () => {
        const turns: AgentTurn[] = [];
        const fleet = memoryFleet();
        await fleet.agents.init();
        const services = fleetServices(
            fleet,
            {},
            conversationTurn(fleet, async function* withSession(input) {
                turns.push(input);
                yield { kind: "session", sessionId: "sess-child-1" };
                yield { kind: "delta", text: "first pass done" };
                yield { kind: "text_end" };
                yield { kind: "done" };
            }),
        );
        const result = await spawnChild(services, parent, { prompt: "port it", provider: "cursor", model: "composer-2.5" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await finishedIn(fleet, result.id);
        const sent = await sendToChild(services, parent, result.id, "also handle nested arrays");
        expect(sent.ok).toBe(true);
        await finishedIn(fleet, result.id);
        expect(turns[1]).toMatchObject({
            conversationId: result.id,
            prompt: "also handle nested arrays",
            sessionId: "sess-child-1",
            agent: "cursor",
            model: "composer-2.5",
            isolated: true,
            unattended: true,
        });
        expect(listSubagentSessions(fleet.conversations)[0]).toMatchObject({ id: result.id, status: "completed", summary: "first pass done" });
    });

    // A person who writes in the child's chat may put it on another model, account or role. Its parent's next message goes
    // on from there, in that session, wearing the parent's role still: a role a person took up there is theirs alone.
    it("send goes on where the child's conversation now runs, wearing its parent's role", async () => {
        const turns: TurnInput[] = [];
        const fleet = memoryFleet();
        await fleet.agents.init();
        const services = fleetServices(
            fleet,
            {},
            conversationTurn(fleet, async function* sessioned(input) {
                turns.push(input);
                yield { kind: "session", sessionId: `sess-${input.model}`, account: `acct-${input.model}` };
                yield { kind: "done" };
            }),
        );
        recordTurnStanding(fleet.conversations, parent.conversationId, standing({ id: "marketing", name: "Marketing" }));
        const result = await spawnChild(services, parent, { prompt: "port it", provider: "claude", model: "claude-sonnet-4-6", effort: "low" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await finishedIn(fleet, result.id);
        const own = services.turns.run(
            { conversationId: result.id, prompt: "Try the bigger model.", agent: "claude", model: "claude-opus-5-5", effort: "high", actsAs: "full-access", speaker: { kind: "person", email: "ada@example.com" } },
            { journalled: true },
        );
        if (typeof own === "string") {
            throw new Error(own);
        }
        await turnRunOf(fleet.conversations, result.id)?.waitUntilFinished();
        expect(await sendToChild(services, parent, result.id, "also handle nested arrays")).toMatchObject({ ok: true });
        await finishedIn(fleet, result.id);
        expect(turns[2]).toMatchObject({ agent: "claude", model: "claude-opus-5-5", effort: "high", actsAs: "marketing", sessionId: "sess-claude-opus-5-5" });
        // Named by nobody for this turn, so where that account cannot serve the planner may move it (agents-store.ts conversationProfile).
        expect(turns[2]?.account).toBeUndefined();
    });

    it("send to a working child on a runtime with no steering seam refuses honestly", async () => {
        const gate = Promise.withResolvers<void>();
        const holdOpen = async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
            void input;
            await gate.promise;
            yield { kind: "done" };
        };
        const services = spawnServices({}, [], actors);
        const result = await spawnChild(drivenBy(services, holdOpen), parent, { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        const sent = await sendToChild(drivenBy(services, holdOpen), parent, result.id, "more");
        expect(sent).toMatchObject({ ok: false, message: expect.stringContaining("mid-turn") });
        gate.resolve();
        await settled(result.id);
    });
});

// A child's conversation is not only its parent's: the owner can write in its chat, send it a land conflict, or the land
// check can send a failure back to it. A follow-up that meets one of those turns must still arrive, and say where it is.
describe("a follow-up that meets a turn somebody else started", () => {
    // Polls the roster until the child reads `status`, so an assertion never races the detached start.
    const rowReading = async (id: string, status: string): Promise<SubagentSession | undefined> => {
        for (let attempt = 0; attempt < 400; attempt += 1) {
            const row = listSubagentSessions(actors).find((session) => session.id === id);
            if (row?.status === status) {
                return row;
            }
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        return listSubagentSessions(actors).find((session) => session.id === id);
    };

    it("waits for that turn to end and then runs, named by the child's task, instead of being dropped", async () => {
        const turns: AgentTurn[] = [];
        const conflictResolved = Promise.withResolvers<void>();
        // Every turn ends at once but the owner's, which holds until the test lets it go.
        const body = async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
            turns.push(input);
            if (input.prompt === "Resolve the land conflict") {
                await conflictResolved.promise;
            }
            yield { kind: "done" };
        };
        const services = drivenBy(spawnServices({}, [], actors), body);
        const result = await spawnChild(services, parent, {
            prompt: "port it",
            description: "Port the parser",
            provider: "cursor",
            model: "composer-2.5",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await settled(result.id);
        expect(services.turns.run({ conversationId: result.id, prompt: "Resolve the land conflict" })).not.toBe("busy");

        const sent = await sendToChild(services, parent, result.id, "Now the lexer too.");

        expect(sent).toEqual({
            ok: true,
            note: "Sent, to run next: it is busy with a turn it did not get from you (a person, a land conflict or a failing check sent back to it), and your message runs as its own follow-up once that ends. Supervise it with wait.",
        });
        expect(await rowReading(result.id, "pending")).toMatchObject({
            status: "pending",
            summary: "Waiting for the turn already running on it to end; your message runs right after.",
            description: "Port the parser",
        });
        // One message waits at a time: a second is refused, saying why, rather than steered into the owner's turn.
        expect(await sendToChild(services, parent, result.id, "And the docs.")).toEqual({
            ok: false,
            message: "Your last message is still waiting for the turn already running on it to end: wait for it, then send again.",
        });
        conflictResolved.resolve();
        await settled(result.id);
        expect(turns.map((turn) => turn.prompt)).toEqual(["port it", "Resolve the land conflict", "Now the lexer too."]);
        expect(listSubagentSessions(actors).find((session) => session.id === result.id)).toMatchObject({
            status: "completed",
            description: "Port the parser",
        });
    });

    // A rewind holds the conversation with no run to wait out: the message was tried three times in one instant and dropped.
    it("waits for a person's rewind of its conversation to end too", async () => {
        const turns: AgentTurn[] = [];
        const services = drivenBy(spawnServices({}, [], actors), fakeTurn(turns));
        const result = await spawnChild(services, parent, { prompt: "port it", provider: "cursor", model: "composer-2.5" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await settled(result.id);
        await actors.withRewindLease(result.id, async () => {
            expect(await sendToChild(services, parent, result.id, "Now the lexer too.")).toMatchObject({ ok: true });
            expect(await rowReading(result.id, "pending")).toMatchObject({ status: "pending" });
        });
        expect(await settled(result.id)).toMatchObject({ outcome: "finished", matched: { status: "completed" } });
        expect(turns.map((turn) => turn.prompt)).toEqual(["port it", "Now the lexer too."]);
    });

    // The room a turn is admitted with is held only briefly, so a follow-up that waited behind another turn asks for room
    // again before it starts: otherwise the door would judge it afresh with its run already live, and the child would
    // read as working with nothing running for as long as that second wait lasted.
    // shinobi-society, 2026-11-17: three children were refused for memory before their first turn, and the "start now"
    // sent to them was all one of them ever read of its task.
    it("carries the task itself when the first turn was refused for memory before it ran", async () => {
        const prompts: string[] = [];
        const body = async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
            prompts.push(input.prompt);
            yield { kind: "done" };
        };
        const driven = drivenBy(spawnServices({}, [], actors), body);
        let turns = 0;
        const services = unstubbed<Services>("services", {
            ...driven,
            resources: {
                ...driven.resources,
                admit: (request) => {
                    if (request.forTurn === true && request.owner !== undefined && (turns += 1) === 1) {
                        return Promise.resolve({ verdict: "refuse" as const, message: "The machine is short of memory", waitedMs: 600_000 });
                    }
                    return driven.resources.admit(request);
                },
            },
        });
        const result = await spawnChild(services, parent, { prompt: "port it", provider: "cursor", model: "composer-2.5" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await settled(result.id);
        expect(prompts).toEqual([]);
        await sendToChild(services, parent, result.id, "Start now.");
        await settled(result.id);
        expect(prompts).toHaveLength(1);
        expect(prompts[0]).toContain("port it");
        expect(prompts[0]).toContain("Start now.");
        // Once a turn ran, a follow-up is its own words again.
        await sendToChild(services, parent, result.id, "And the lexer.");
        await settled(result.id);
        expect(prompts[1]).not.toContain("port it");
    });

    it("asks for room again once the turn it waited behind has ended, before its own starts", async () => {
        const conflictResolved = Promise.withResolvers<void>();
        const body = async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
            if (input.prompt === "Resolve the land conflict") {
                await conflictResolved.promise;
            }
            yield { kind: "done" };
        };
        const driven = drivenBy(spawnServices({}, [], actors), body);
        const admitted: string[] = [];
        const services = unstubbed<Services>("services", {
            ...driven,
            resources: {
                ...driven.resources,
                admit: (request) => {
                    if (request.forTurn === true && request.owner !== undefined) {
                        admitted.push(request.owner);
                    }
                    return driven.resources.admit(request);
                },
            },
        });
        const result = await spawnChild(services, parent, { prompt: "port it", provider: "cursor", model: "composer-2.5" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await settled(result.id);
        expect(services.turns.run({ conversationId: result.id, prompt: "Resolve the land conflict" })).not.toBe("busy");
        await sendToChild(services, parent, result.id, "Now the lexer too.");
        await rowReading(result.id, "pending");
        conflictResolved.resolve();
        await settled(result.id);
        // Its spawn, its follow-up as it was sent, and the follow-up again once the conversation was free.
        expect(admitted).toEqual([result.id, result.id, result.id]);
    });

    it("keeps the row named by the child's task across a follow-up to a settled child", async () => {
        const services = drivenBy(spawnServices({}, [], actors), fakeTurn([]));
        const result = await spawnChild(services, parent, {
            prompt: "port it",
            description: "Port the parser",
            provider: "cursor",
            model: "composer-2.5",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await settled(result.id);
        expect(await sendToChild(services, parent, result.id, "Phase 2 is landed. Rebase onto main first, then the lexer.")).toEqual({
            ok: true,
            note: "Sent: the child runs a follow-up turn, once there is memory for it. Supervise it with wait.",
        });
        await settled(result.id);
        expect(listSubagentSessions(actors).find((session) => session.id === result.id)?.description).toBe("Port the parser");
    });
});

// children.routes.ts' gate: the role decision is recorded at plan time as the supervisor itself, so a conversation
// no qualifying turn planned has nothing armed.
describe("the shell door's arming", () => {
    const supervisor = (onSpawn: (prompt: string) => void): ChildSupervisor => ({
        spawn: async (spec) => {
            onSpawn(spec.prompt);
            return { ok: true, id: "sub-x" };
        },
        providers: async () => [],
        send: async () => ({ ok: true }),
        answer: async () => ({ ok: true }),
        pendingQuestion: () => undefined,
        report: () => undefined,
        result: () => undefined,
        landing: () => undefined,
        merge: async () => ({ ok: true }),
        settle: async () => ({ ok: true }),
        held: () => [],
        cancel: async () => ({ ok: true }),
        wait: async () => ({ outcome: "unknown-target" }),
        delegate: async () => ({ ok: false, message: "no links here" }),
    });

    it("answers with exactly the supervisor a qualifying turn recorded", async () => {
        const calls: string[] = [];
        armSupervisor(
            actors,
            "conv-armed",
            supervisor((prompt) => calls.push(prompt)),
        );
        const armed = supervisorFor(actors, "conv-armed");
        await armed?.spawn({ prompt: "go", provider: "claude", model: "claude-sonnet-4-6" });
        expect(calls).toEqual(["go"]);
    });

    it("has nothing for a conversation no qualifying turn planned", () => {
        expect(supervisorFor(actors, "conv-never-planned")).toBeUndefined();
    });

    it("forgets every arming on reset, the daemon-death story", () => {
        armSupervisor(
            actors,
            "conv-armed",
            supervisor(() => {}),
        );
        resetChildrenForTest(actors);
        expect(supervisorFor(actors, "conv-armed")).toBeUndefined();
    });

    it("forgets an arming a later turn takes back", () => {
        armSupervisor(
            actors,
            "conv-armed",
            supervisor(() => {}),
        );
        disarmSupervisor(actors, "conv-armed");
        expect(supervisorFor(actors, "conv-armed")).toBeUndefined();
    });
});

// A hand-off to another sandbox goes through one of several doors (`agents delegate`, a contact's `delegate`,
// a runner's forwarded call), and each must refuse what the tool list withholds, saying why.
describe("handing work to another sandbox", () => {
    const lean = (powers: Parameters<typeof RolePowersSchema.parse>[0]): TurnStanding => ({
        ...standing({ id: "reviewer", name: "Reviewer" }),
        powers: RolePowersSchema.parse(powers),
    });
    const spawnedKid = (): void => {
        actors.holdings(CHILDREN).hold("conv-lead", "sub-kid", childRecordOf({ prompt: "Port it", provider: "claude", model: "claude-sonnet-4-6" }, 1), "sub-kid");
    };
    const linked = (asked: DelegateAsk[]): Services =>
        unstubbed<Services>("services", {
            conversations: actors,
            linkedChildren: unstubbed<Services["linkedChildren"]>("linkedChildren", {
                delegate: async (_parent, ask) => {
                    asked.push(ask);
                    return { ok: true, id: "linked-brave-otter-1" };
                },
            }),
        });

    it("lets a lead whose turn armed a supervisor hand work on", () => {
        armSupervisor(actors, "conv-lead", unstubbed<ChildSupervisor>("supervisor", {}));
        expect(handOffRefusal(actors, "conv-lead")).toBeUndefined();
    });

    it("says why a turn with nothing armed may not, as far as its standing tells", () => {
        expect(handOffRefusal(actors, "conv-unplanned")).toBe("This conversation may not hand work on: no turn that may delegate has been planned on it since the sandbox started.");
        recordTurnStanding(actors, "conv-lean", lean({ delegate: false }));
        expect(handOffRefusal(actors, "conv-lean")).toBe("This conversation may not hand work on: its role (Reviewer) does not delegate.");
        recordTurnStanding(actors, "conv-reader", lean({ files: "read" }));
        expect(handOffRefusal(actors, "conv-reader")).toBe("This conversation may not hand work on: its role (Reviewer) holds no shell or no write access, and a delegating turn holds both.");
        recordTurnStanding(actors, "conv-woken", standing({ id: "full", name: "Full access" }));
        expect(handOffRefusal(actors, "conv-woken")).toBe("This conversation may not hand work on: its turn was started by outside content, or sits at the owner's delegation depth.");
    });

    it("refuses a spawned child though its turn armed a supervisor to spawn helpers with", () => {
        spawnedKid();
        armSupervisor(actors, "sub-kid", unstubbed<ChildSupervisor>("supervisor", {}));
        expect(handOffRefusal(actors, "sub-kid")).toContain("another conversation spawned it");
    });

    it("refuses a spawned child at the supervisor itself, the door a contact's delegate and a runner's call reach", async () => {
        spawnedKid();
        const asked: DelegateAsk[] = [];

        const refused = await childSupervisor(linked(asked), { conversationId: "sub-kid" }).delegate({ to: "ops", task: "Count incidents." });
        const handed = await childSupervisor(linked(asked), { conversationId: "conv-lead" }).delegate({ to: "ops", task: "Count incidents." });

        expect(refused).toEqual({ ok: false, message: expect.stringContaining("another conversation spawned it") });
        expect(handed).toEqual({ ok: true, id: "linked-brave-otter-1" });
        expect(asked).toEqual([{ to: "ops", task: "Count incidents." }]);
    });
});

describe("the budgets, enforced in the daemon", () => {
    // 2026-10-18: a spawn past the ceiling was refused, and a fan-out wider than it lost whatever its parent did not spawn
    // again; it now waits for a seat and starts by itself.
    it("holds a spawn past the live ceiling as pending, and starts it by itself when a child settles", async () => {
        const gate = Promise.withResolvers<void>();
        const started: string[] = [];
        const holdOpen = async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
            started.push(input.prompt);
            await gate.promise;
            yield { kind: "done" };
        };
        const services = drivenBy(spawnServices({ subagentsAtOnce: 1 }, [], actors), holdOpen);
        const first = await spawnChild(services, parent, { prompt: "one", provider: "claude", model: "claude-sonnet-4-6" });
        const second = await spawnChild(services, parent, { prompt: "two", provider: "claude", model: "claude-sonnet-4-6" });
        if (!first.ok || !second.ok) {
            throw new Error("not spawned");
        }
        expect(second).toEqual({
            ok: true,
            id: second.id,
            held: true,
            note: "Waiting for a seat: 1 of your children are running, the most that may run at once (1), so it starts by itself when one of them ends.",
        });
        expect(listSubagentSessions(actors).find((session) => session.id === second.id)).toMatchObject({ status: "pending" });
        expect(await sendToChild(services, parent, second.id, "and the lexer")).toMatchObject({
            ok: false,
            message: expect.stringContaining("waits for one of your running children to end"),
        });
        await waitFor(() => expect(started).toEqual(["one"]), SETTLES);
        gate.resolve();
        await settled(first.id);
        await settled(second.id);
        expect(started).toEqual(["one", "two"]);
    });

    it("lets a parent cancel a spawn waiting for a seat, which then never starts", async () => {
        const gate = Promise.withResolvers<void>();
        const started: string[] = [];
        const holdOpen = async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
            started.push(input.prompt);
            await gate.promise;
            yield { kind: "done" };
        };
        const services = drivenBy(spawnServices({ subagentsAtOnce: 1 }, [], actors), holdOpen);
        const first = await spawnChild(services, parent, { prompt: "one", provider: "claude", model: "claude-sonnet-4-6" });
        const second = await spawnChild(services, parent, { prompt: "two", provider: "claude", model: "claude-sonnet-4-6" });
        if (!first.ok || !second.ok) {
            throw new Error("not spawned");
        }
        await expect(cancelChild(services, parent, second.id)).resolves.toMatchObject({ ok: true });
        expect(await settled(second.id)).toMatchObject({ outcome: "finished", matched: { status: "killed" } });
        gate.resolve();
        await settled(first.id);
        expect(started).toEqual(["one"]);
    });

    // A waiting start's record is its parent's, so it goes with a disposed parent: the seat its running sibling frees
    // afterwards must not start it, which would bring that parent back.
    it("drops a spawn waiting for a seat with its disposed parent, which then never starts", async () => {
        const gate = Promise.withResolvers<void>();
        const started: string[] = [];
        const holdOpen = async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
            started.push(input.prompt);
            await gate.promise;
            yield { kind: "done" };
        };
        const services = drivenBy(spawnServices({ subagentsAtOnce: 1 }, [], actors), holdOpen);
        const first = await spawnChild(services, parent, { prompt: "one", provider: "claude", model: "claude-sonnet-4-6" });
        const second = await spawnChild(services, parent, { prompt: "two", provider: "claude", model: "claude-sonnet-4-6" });
        if (!first.ok || !second.ok) {
            throw new Error("not spawned");
        }
        await waitFor(() => expect(started).toEqual(["one"]), SETTLES);
        await actors.dispose([parent.conversationId]);
        gate.resolve();
        await waitFor(() => expect(turnRunOf(actors, first.id)?.done).toBe(true), SETTLES);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(started).toEqual(["one"]);
        expect(actors.traces(parent.conversationId)).toEqual([]);
    });

    it("refuses past the lifetime budget", async () => {
        const services = spawnServices({ subagentsPerTurn: 1 }, [], actors);
        const first = await spawnChild(drivenBy(services, fakeTurn([])), parent, { prompt: "one", provider: "claude", model: "claude-sonnet-4-6" });
        expect(first.ok).toBe(true);
        if (first.ok) {
            await settled(first.id);
        }
        const second = await spawnChild(drivenBy(services, fakeTurn([])), parent, { prompt: "two", provider: "claude", model: "claude-sonnet-4-6" });
        expect(second).toMatchObject({ ok: false, message: expect.stringContaining("lifetime budget") });
    });

    // Guards the race the sequential tests above can't reach: two spawns reading the ledger before either writes it.
    it("holds the live ceiling against spawns that arrive together", async () => {
        const gate = Promise.withResolvers<void>();
        const holdOpen = async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
            void input;
            await gate.promise;
            yield { kind: "done" };
        };
        const services = spawnServices({ subagentsAtOnce: 1 }, [], actors);

        const results = await Promise.all([
            spawnChild(drivenBy(services, holdOpen), parent, { prompt: "one", provider: "claude", model: "claude-sonnet-4-6" }),
            spawnChild(drivenBy(services, holdOpen), parent, { prompt: "two", provider: "claude", model: "claude-sonnet-4-6" }),
            spawnChild(drivenBy(services, holdOpen), parent, { prompt: "three", provider: "claude", model: "claude-sonnet-4-6" }),
        ]);

        // One goes; the other two wait for its seat, each told why, and none is refused.
        expect(results.filter((result) => result.ok && result.held !== true)).toHaveLength(1);
        expect(results.filter((result) => result.ok && result.held === true)).toHaveLength(2);
        for (const waiting of results.filter((result) => result.ok && result.held === true)) {
            expect(waiting).toMatchObject({ note: expect.stringContaining("Waiting for a seat") });
        }
        gate.resolve();
    });

    // The live-seat budget is reserved before the child is assembled (read and write must be one synchronous step); an
    // exception before the turn starts must give it back, or a stranded seat refuses the parent forever.
    it("gives the seat back when the spawn throws before the turn starts", async () => {
        const services = spawnServices({ subagentsAtOnce: 1 }, [], actors);
        // Only the prompt explodes: provider and model are read first and gate admission before this path is reached.
        const exploding = {
            description: "a spec that cannot be read",
            provider: "claude",
            model: "claude-sonnet-4-6",
            get prompt(): string {
                throw new Error("boom");
            },
        } as unknown as Parameters<typeof spawnChild>[2];

        await expect(spawnChild(drivenBy(services, fakeTurn([])), parent, exploding)).rejects.toThrow("boom");

        // Proof: the next spawn fits, when a stranded seat under a ceiling of one would refuse it.
        const after = await spawnChild(drivenBy(services, fakeTurn([])), parent, { prompt: "ok", provider: "claude", model: "claude-sonnet-4-6" });
        expect(after.ok).toBe(true);
    });

    // Targets the lifetime counter: a live seat frees on settle, but N parallel spawns must still cost N against it.
    it("counts every concurrent spawn against the lifetime budget", async () => {
        const services = spawnServices({ subagentsAtOnce: 5, subagentsPerTurn: 2 }, [], actors);

        const results = await Promise.all([
            spawnChild(drivenBy(services, fakeTurn([])), parent, { prompt: "one", provider: "claude", model: "claude-sonnet-4-6" }),
            spawnChild(drivenBy(services, fakeTurn([])), parent, { prompt: "two", provider: "claude", model: "claude-sonnet-4-6" }),
            spawnChild(drivenBy(services, fakeTurn([])), parent, { prompt: "three", provider: "claude", model: "claude-sonnet-4-6" }),
            spawnChild(drivenBy(services, fakeTurn([])), parent, { prompt: "four", provider: "claude", model: "claude-sonnet-4-6" }),
        ]);

        expect(results.filter((result) => result.ok)).toHaveLength(2);
        await Promise.all(results.map(async (result) => (result.ok ? settled(result.id) : undefined)));
        // Proves the concurrent pair was really recorded, not merely let through: a later spawn is refused too.
        const later = await spawnChild(drivenBy(services, fakeTurn([])), parent, { prompt: "five", provider: "claude", model: "claude-sonnet-4-6" });
        expect(later).toMatchObject({ ok: false, message: expect.stringContaining("lifetime budget") });
    });

    // Keyed by the child's own conversation id, since a child gets the spawn tool too.
    it("refuses a chain deeper than the owner's setting", async () => {
        const services = spawnServices({ subagentDepth: 1 }, [], actors);
        const first = await spawnChild(drivenBy(services, fakeTurn([])), parent, { prompt: "one", provider: "claude", model: "claude-sonnet-4-6" });
        if (!first.ok) {
            throw new Error(first.message);
        }
        const fromChild = await spawnChild(
            drivenBy(services, fakeTurn([])),
            { conversationId: first.id },
            { prompt: "two", provider: "claude", model: "claude-sonnet-4-6" },
        );
        expect(fromChild).toMatchObject({ ok: false, message: expect.stringContaining("depth") });
        await settled(first.id);
    });
});

describe("placing a child on the fleet", () => {
    // Waits for the child to settle first: reading the turn immediately sees an empty array, so an absent placement
    // would pass on a turn that hadn't started.
    const placementOf = async (services: Services, spec: Parameters<typeof spawnChild>[2]): Promise<AgentTurn["placement"]> => {
        const turns: AgentTurn[] = [];
        const result = await spawnChild(drivenBy(services, fakeTurn(turns)), parent, spec);
        expect(result.ok).toBe(true);
        await settled(result.ok ? result.id : "");
        return turns[0]?.placement;
    };

    // Lets a fan-out of many children spread across connected machines without choosing per agent.
    it("sends a child to a ready runner with no one asking", async () => {
        expect(
            await placementOf(spawnServices({}, [{ id: "rig", online: true }], actors), {
                prompt: "go",
                provider: "claude",
                model: "claude-sonnet-4-6",
            }),
        ).toEqual({ kind: "runner", id: "rig" });
    });

    // A calm sandbox keeps its children: moving one would cost a sync and the tools only this sandbox has, for nothing.
    it("keeps a child nobody placed here while this sandbox is calm, however ready the runner", async () => {
        const services = spawnServices({}, [{ id: "rig", online: true }], actors, undefined, HERE_CALM);
        expect(await placementOf(services, { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" })).toBeUndefined();
    });

    it("keeps the work here when there is no fleet", async () => {
        expect(await placementOf(spawnServices({}, [], actors), { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" })).toBeUndefined();
    });

    // Six slots used of eight cores counts as full; the free sandbox wins over waiting.
    it("keeps the work here when every machine is full", async () => {
        expect(
            await placementOf(spawnServices({}, [{ id: "rig", online: true, inFlight: 6 }], actors), {
                prompt: "go",
                provider: "claude",
                model: "claude-sonnet-4-6",
            }),
        ).toBeUndefined();
    });

    it("honours a machine the caller named over the one with more room", async () => {
        const fleet = [
            { id: "rig", online: true },
            { id: "other", online: true, cpus: 32 },
        ];
        expect(
            await placementOf(spawnServices({}, fleet, actors), { prompt: "go", provider: "claude", model: "claude-sonnet-4-6", on: "rig" }),
        ).toEqual({
            kind: "runner",
            id: "rig",
        });
        // Nobody asking gets the roomier machine, confirming the line above is a real preference.
        expect(await placementOf(spawnServices({}, fleet, actors), { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" })).toEqual({
            kind: "runner",
            id: "other",
        });
    });

    // Only the Claude Code runtime family's credentials travel (runner-scheduler.credentialsTravel); a Cursor child
    // sent elsewhere dies on its first request, reading as a broken fleet rather than a missing login.
    it("keeps a child here when its runtime authenticates from the machine it runs on", async () => {
        const fleet = [{ id: "rig", online: true }];
        expect(await placementOf(spawnServices({}, fleet, actors), { prompt: "go", model: "claude-sonnet-4-6", provider: "cursor" })).toBeUndefined();
        expect(await placementOf(spawnServices({}, fleet, actors), { prompt: "go", model: "claude-sonnet-4-6", provider: "codex" })).toBeUndefined();
        // The same provider under the claude-code harness routes through the translator, so it does travel.
        expect(
            await placementOf(spawnServices({}, fleet, actors), {
                prompt: "go",
                model: "claude-sonnet-4-6",
                provider: "codex",
                harness: "claude-code",
            }),
        ).toEqual({
            kind: "runner",
            id: "rig",
        });
    });

    // 2026-10-28: a Codex and a Devin child named onto a runner started there and failed asking to "connect" accounts that
    // were connected; no login but Claude Code's ever reaches a runner, so the spawn says so before it takes a seat.
    it("refuses a machine named for a runtime whose sign-in stays here, naming the spawn that would work", async () => {
        const result = await spawnChild(drivenBy(spawnServices({}, [{ id: "rig", online: true }], actors), fakeTurn([])), parent, {
            prompt: "go",
            model: "claude-sonnet-4-6",
            provider: "cursor",
            on: "rig",
        });
        expect(result).toMatchObject({ ok: false });
        expect(!result.ok && result.message).toContain("Leave `on` out");
    });

    it("`here` pins a child to this sandbox even with a fleet standing by", async () => {
        expect(
            await placementOf(spawnServices({}, [{ id: "rig", online: true }], actors), {
                prompt: "go",
                provider: "claude",
                model: "claude-sonnet-4-6",
                on: "here",
            }),
        ).toBeUndefined();
    });
});

// Same floor fires either way; what differs is whether a live turn exists to draw a card on. Every other test here has
// none, which is the detached `agents` shell case and is still the correct refusal. Nothing waits on the card: the move
// comes back at once, held, and what the owner answers decides it later.
describe("a held supervisor call asks the owner where there is one to ask", () => {
    // Keeps a parent turn open for the test via the real pump, not a stand-in, so `turnRunOf` finds a live stream a
    // card can actually be raised into.
    const liveParent = (): { release: () => void } => {
        let release = (): void => {};
        const held = new Promise<void>((resolve) => {
            release = resolve;
        });
        // eslint-disable-next-line require-yield
        const forever: TurnStarter["stream"] = async function* pump() {
            await held;
        };
        startTurnRun({ conversations: actors, events: createDomainEvents(() => {}) }, forever, {
            conversationId: parent.conversationId,
            prompt: "parent",
        });
        return { release };
    };

    // The newest card on the parent's own frame log that has not settled, exactly what a client would answer.
    const cardOn = async (): Promise<string> => {
        for (let attempt = 0; attempt < 200; attempt += 1) {
            const card = turnRunOf(actors, parent.conversationId)
                ?.rows.map((row) => row.permission)
                .findLast((permission) => permission !== undefined && permission.status === "pending");
            if (card !== undefined) {
                return card.requestId;
            }
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        throw new Error("no permission card was raised on the parent's turn");
    };
    const cardOf = (requestId: string) =>
        turnRunOf(actors, parent.conversationId)
            ?.rows.map((row) => row.permission)
            .find((permission) => permission?.requestId === requestId);

    // What the sandbox said into the parent's turn, as a parent mid-turn hears it.
    let told: string[] = [];
    beforeEach(() => {
        told = [];
    });
    // The owner's guardrails and the stream a child runs on, with the parent mid-turn: the parent reads as running and has
    // a record, and what is said into its turn is kept above. Its turn took in a web chat (beforeEach below), so a move is
    // held where `agents.spawnAfterOutside` asks.
    const heldServices = (guardrails: Partial<Guardrails>, stream: TurnStarter["stream"]): Services => {
        const driven = drivenBy({ ...spawnServices({}, [], actors), guardrails: guardrailsAt(guardrails) }, stream);
        return unstubbed<Services>("services", {
            ...driven,
            conversations: { ...driven.conversations, running: (id: string) => id === parent.conversationId || driven.conversations.running(id) },
            agents: unstubbed<Services["agents"]>("agents", {
                entry: (id: string) => (id === parent.conversationId ? conversationEntry({ id }) : undefined),
            }),
            turns: {
                ...driven.turns,
                say: async (said) => {
                    told.push(said.turn.prompt);
                    return { delivered: "steered", run: "run-parent" };
                },
            },
        });
    };
    const HOLD: Partial<Guardrails> = { useCases: { "agents.spawnAfterOutside": "ask" } };
    beforeEach(() => {
        const taint = createTurnTaint();
        taint.mark("webchat");
        publishTurnTaint(parent.conversationId, taint);
    });
    afterEach(() => {
        clearTurnTaint(parent.conversationId);
    });

    // Polls until `ready` holds, so an assertion never races a detached start.
    const until = async (ready: () => boolean): Promise<void> => {
        for (let attempt = 0; attempt < 400 && !ready(); attempt += 1) {
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
    };

    it("comes back at once with the child waiting on the owner, and starts it once they allow it", async () => {
        const live = liveParent();
        try {
            const turns: AgentTurn[] = [];
            const result = await spawnChild(heldServices(HOLD, fakeTurn(turns)), parent, {
                prompt: "go",
                provider: "claude",
                model: "claude-sonnet-4-6",
            });
            if (!result.ok) {
                throw new Error(result.message);
            }
            expect(result).toEqual({
                ok: true,
                id: result.id,
                held: true,
                // Says why the owner is asked and how long the card waits, so the parent can tell a rule from a taint and
                // knows it may ask again.
                note: "Held for the owner's approval, because this turn has taken in content from outside (webchat), and a subagent would spend the owner's accounts on its say-so (the owner's guardrails decide this, per provider: `agents.spawnAfterOutside`). A card in your chat asks them. The card lasts while your turn does: if nobody answers by then the move does not happen, nothing is declined, and asking again raises a new card. It starts once they allow it; waiting on it keeps your turn and the card open. If they decline, or your turn ends first, it ends as failed without having run.",
            });
            // Filed as a child already, so the parent's wait parks on it like any other.
            expect(listSubagentSessions(actors).find((session) => session.id === result.id)).toMatchObject({
                status: "pending",
                summary: "Waiting for the owner to allow its start, on the card in your chat.",
            });
            expect(turns).toEqual([]);
            const requestId = await cardOn();
            // Names the move and provider, so answering it isn't a guess about what it does; offers the turn-long allow.
            expect(cardOf(requestId)).toMatchObject({
                toolName: "agents.spawn",
                title: "Start a subagent on Claude Code?",
                displayName: "Start it",
                alwaysLabel: "Allow for the rest of this turn",
            });
            expect(cards.resolve({ kind: "permission", requestId, decision: "once" })).toBe("settled");
            await settled(result.id);
            expect(turns.map((turn) => turn.conversationId)).toEqual([result.id]);
            // Settles on the parent's run, so a client stops drawing the card as live.
            expect(cardOf(requestId)?.status).toBe("allowed");
            // Nothing the parent could not see for itself: its wait shows the start.
            expect(told).toEqual([]);
        } finally {
            live.release();
        }
    });

    // The card tells the owner what came in from outside in their own words, beside the agent-facing reason; under Comfort
    // the same start goes with no card at all.
    it("a start held after outside content names what came in from outside on its card", async () => {
        const live = liveParent();
        const taint = createTurnTaint();
        taint.mark("agent:link-vine-6f4e");
        publishTurnTaint(parent.conversationId, taint);
        try {
            const held = await spawnChild(heldServices(HOLD, fakeTurn([])), parent, { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" });
            expect(held).toMatchObject({ ok: true, held: true });
            const floor = await cardOn();
            expect(cardOf(floor)).toMatchObject({ outside: "a message from another conversation, `link-vine-6f4e`" });
            expect(cards.resolve({ kind: "permission", requestId: floor, decision: "deny" })).toBe("settled");
            const comfort = await spawnChild(heldServices({}, fakeTurn([])), parent, {
                prompt: "go",
                provider: "claude",
                model: "claude-sonnet-4-6",
            });
            expect(comfort).toMatchObject({ ok: true });
            expect(comfort).not.toMatchObject({ held: true });
        } finally {
            live.release();
        }
    });

    // The turn the owner lets start is the one that opens the child's conversation, so it opens it as an unheld start
    // would: named by the parent's words, and answering a spent allowance itself under a sandbox that waits for a press.
    it("a start nobody answers before the parent's turn ends says why it was held, and that it may be asked again", async () => {
        const live = liveParent();
        const turns: AgentTurn[] = [];
        const result = await spawnChild(heldServices(HOLD, fakeTurn(turns)), parent, {
            prompt: "go",
            provider: "claude",
            model: "claude-sonnet-4-6",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await cardOn();
        live.release();
        const ended = await waitForSubagent(actors, parent.conversationId, { target: result.id, until: ["finished"], timeoutMs: SETTLES.timeout });
        expect(ended).toMatchObject({
            outcome: "finished",
            matched: {
                status: "failed",
                error: "Nobody answered the owner's card to start this subagent before your turn ended, so it did not run. It was held because this turn has taken in content from outside (webchat), and a subagent would spend the owner's accounts on its say-so (the owner's guardrails decide this, per provider: `agents.spawnAfterOutside`). Nothing was declined: asking again raises a new card, and waiting on it keeps your turn (and so the card) open.",
            },
        });
        expect(turns).toEqual([]);
    });

    it("a start the owner allows opens the child's conversation as a start nobody held would", async () => {
        const live = liveParent();
        try {
            const turns: TurnInput[] = [];
            const result = await spawnChild(heldServices(HOLD, fakeTurn(turns)), parent, {
                prompt: "go",
                description: "Port the parser",
                provider: "claude",
                model: "claude-sonnet-4-6",
            });
            if (!result.ok) {
                throw new Error(result.message);
            }
            cards.resolve({ kind: "permission", requestId: await cardOn(), decision: "once" });
            await settled(result.id);
            expect(turns[0]).toMatchObject({ title: "Port the parser", titleSource: "model", postures: { limit: "move" } });
        } finally {
            live.release();
        }
    });

    it("a denial ends the waiting child as failed, never run, and tells the model not to retry", async () => {
        const live = liveParent();
        try {
            const turns: AgentTurn[] = [];
            const services = heldServices(HOLD, fakeTurn(turns));
            const result = await spawnChild(services, parent, { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" });
            if (!result.ok) {
                throw new Error(result.message);
            }
            cards.resolve({ kind: "permission", requestId: await cardOn(), decision: "deny" });
            const ended = await waitForSubagent(actors, parent.conversationId, { target: result.id, until: ["finished"], timeoutMs: SETTLES.timeout });
            expect(ended.matched).toMatchObject({
                status: "failed",
                error: "The owner declined this.",
            });
            expect(turns).toEqual([]);
            // Its wait took the ending, so nothing is said twice; and nothing can be sent under an id that never ran.
            expect(told).toEqual([]);
            expect(await sendToChild(services, parent, result.id, "more")).toMatchObject({
                ok: false,
                message: expect.stringContaining("No such child"),
            });
        } finally {
            live.release();
        }
    });

    it("a parent not waiting when the owner declines hears it in its turn, once", async () => {
        const live = liveParent();
        try {
            const result = await spawnChild(heldServices(HOLD, fakeTurn([])), parent, {
                prompt: "go",
                provider: "claude",
                model: "claude-sonnet-4-6",
            });
            if (!result.ok) {
                throw new Error(result.message);
            }
            cards.resolve({ kind: "permission", requestId: await cardOn(), decision: "deny" });
            await until(() => told.length > 0);
            expect(told).toEqual([
                `Your subagent \`${result.id}\` did not start: The owner declined this.`,
            ]);
            // Said into its turn, so its next wait does not hand the same ending over again.
            expect(await waitForSubagent(actors, parent.conversationId, { until: ["finished"], timeoutMs: 1_000 })).toMatchObject({
                outcome: "unknown-target",
            });
        } finally {
            live.release();
        }
    });

    // What the owner is asked to allow is on the card itself, from the call, not the agent's prose about it.
    it("shows the child it would start: task, prompt, model, effort, account and machine", async () => {
        const live = liveParent();
        try {
            const result = await spawnChild(heldServices(HOLD, fakeTurn([])), parent, {
                prompt: "Port the parser to zig",
                description: "Port the parser",
                provider: "claude",
                model: "claude-opus-4-6",
                effort: "max",
                account: "work",
                on: "here",
            });
            const requestId = await cardOn();
            expect(cardOf(requestId)?.child).toEqual({
                move: "spawn",
                task: "Port the parser",
                message: "Port the parser to zig",
                provider: "claude",
                model: "claude-opus-4-6",
                effort: "max",
                account: "work",
                on: "here",
            });
            cards.resolve({ kind: "permission", requestId, decision: "deny" });
            if (result.ok) {
                await settled(result.id);
            }
        } finally {
            live.release();
        }
    });

    // The prompt is what a start really allows, so the card quotes it; cut long, it says so rather than stopping mid-word.
    it("quotes a long prompt to a word, marked as cut, and nothing twice when the prompt is the task", async () => {
        const live = liveParent();
        try {
            const prompt = `${"Port the parser to zig. ".repeat(30)}Then the lexer.`;
            const described = await spawnChild(heldServices(HOLD, fakeTurn([])), parent, {
                prompt,
                description: "Port the parser",
                provider: "claude",
                model: "claude-opus-4-6",
            });
            const quotedCard = await cardOn();
            const message = cardOf(quotedCard)?.child?.message ?? "";
            expect(message.endsWith("zig.…")).toBe(true);
            expect(prompt.startsWith(message.slice(0, -1))).toBe(true);
            expect(message.length).toBeLessThanOrEqual(601);
            // Plain prose has no sections to name.
            expect(cardOf(quotedCard)?.child?.headings).toBeUndefined();
            cards.resolve({ kind: "permission", requestId: quotedCard, decision: "deny" });
            await until(() => cardOf(quotedCard)?.status !== "pending");

            // A document of sections names every one of them, read off the whole prompt rather than the quote, so what the cut
            // left out still shows; a `#` line inside a fenced block is code, not a section.
            const sectioned = await spawnChild(heldServices(HOLD, fakeTurn([])), parent, {
                prompt: `## Background\n${"The repo is a game. ".repeat(40)}\n\n## Goal\nFix the stair.\n\n\`\`\`sh\n# not a heading\n\`\`\`\n\n### Done when ###\nIt passes.`,
                description: "Fix the stair",
                provider: "claude",
                model: "claude-opus-4-6",
            });
            const sectionedCard = await cardOn();
            expect(cardOf(sectionedCard)?.child?.headings).toEqual(["Background", "Goal", "Done when"]);
            expect(cardOf(sectionedCard)?.child?.message?.includes("Goal")).toBe(false);
            cards.resolve({ kind: "permission", requestId: sectionedCard, decision: "deny" });
            await until(() => cardOf(sectionedCard)?.status !== "pending");
            if (sectioned.ok) {
                await settled(sectioned.id);
            }

            const bare = await spawnChild(heldServices(HOLD, fakeTurn([])), parent, {
                prompt: "Port the lexer",
                provider: "claude",
                model: "claude-opus-4-6",
            });
            const bareCard = await cardOn();
            expect(cardOf(bareCard)?.child).toMatchObject({ task: "Port the lexer" });
            expect(cardOf(bareCard)?.child?.message).toBeUndefined();
            cards.resolve({ kind: "permission", requestId: bareCard, decision: "deny" });
            for (const result of [described, bare]) {
                if (result.ok) {
                    await settled(result.id);
                }
            }
        } finally {
            live.release();
        }
    });

    // The owner's pick replaces the agent's whole: an effort or an account named for one model means nothing on another.
    it("starts the child on what the owner picked on the card, and tells the parent so", async () => {
        const live = liveParent();
        try {
            const turns: AgentTurn[] = [];
            const result = await spawnChild(heldServices(HOLD, fakeTurn(turns)), parent, {
                prompt: "go",
                provider: "claude",
                model: "claude-opus-4-6",
                effort: "max",
                account: "work",
            });
            if (!result.ok) {
                throw new Error(result.message);
            }
            const requestId = await cardOn();
            cards.resolve({ kind: "permission", requestId, decision: "once", child: { provider: "claude", model: "claude-haiku-4-5", fast: true } });
            await settled(result.id);
            expect(turns[0]).toMatchObject({ agent: "claude", model: "claude-haiku-4-5", fast: true });
            expect(turns[0]).not.toHaveProperty("effort");
            expect(turns[0]).not.toHaveProperty("account");
            expect(listSubagentSessions(actors).find((session) => session.id === result.id)?.model).toBe("claude-haiku-4-5");
            await until(() => told.length > 0);
            expect(told).toEqual([
                `The owner allowed your subagent \`${result.id}\` to start. The owner changed what it runs on before allowing it: it runs on claude/claude-haiku-4-5, fast speed, not on claude/claude-opus-4-6, max effort, account work as you asked.`,
            ]);
            // The settled card reads what started, keeping what the agent asked for beside it.
            expect(cardOf(requestId)?.child).toMatchObject({ model: "claude-haiku-4-5", proposed: { model: "claude-opus-4-6", effort: "max" } });
        } finally {
            live.release();
        }
    });

    it("an allow that picks what the agent asked for anyway changes nothing and says nothing", async () => {
        const live = liveParent();
        try {
            const turns: AgentTurn[] = [];
            const result = await spawnChild(heldServices(HOLD, fakeTurn(turns)), parent, {
                prompt: "go",
                provider: "claude",
                model: "claude-sonnet-4-6",
            });
            if (!result.ok) {
                throw new Error(result.message);
            }
            cards.resolve({
                kind: "permission",
                requestId: await cardOn(),
                decision: "once",
                child: { provider: "claude", model: "claude-sonnet-4-6", harness: "native" },
            });
            await settled(result.id);
            expect(turns).toHaveLength(1);
            expect(told).toEqual([]);
        } finally {
            live.release();
        }
    });

    // The card overrides the agent's choice, never the owner's guardrails.
    it("a provider the guardrails refuse stays refused when it is picked on the card", async () => {
        const live = liveParent();
        try {
            const turns: AgentTurn[] = [];
            const result = await spawnChild(
                heldServices({ ...HOLD, items: { "agents.spawnAfterOutside:cursor": "never" } }, fakeTurn(turns)),
                parent,
                {
                    prompt: "go",
                    provider: "claude",
                    model: "claude-sonnet-4-6",
                },
            );
            if (!result.ok) {
                throw new Error(result.message);
            }
            cards.resolve({ kind: "permission", requestId: await cardOn(), decision: "once", child: { provider: "cursor", model: "composer-2.5" } });
            const ended = await waitForSubagent(actors, parent.conversationId, { target: result.id, until: ["finished"], timeoutMs: SETTLES.timeout });
            expect(ended.matched).toMatchObject({ status: "failed", error: expect.stringContaining("refuse subagents on cursor") });
            expect(turns).toEqual([]);
        } finally {
            live.release();
        }
    });

    // Starts held side by side are one decision: the turn-long allow on one card answers the others already up on that
    // provider, and leaves a card on another provider waiting.
    it("the owner's turn-long allow also answers the cards already waiting on that provider", async () => {
        const turns: AgentTurn[] = [];
        const live = liveParent();
        // The newest pending card that is not one already seen, since each start raises its card after it returns.
        const nextCard = async (seen: readonly string[]): Promise<string> => {
            for (let attempt = 0; attempt < 200; attempt += 1) {
                const card = turnRunOf(actors, parent.conversationId)
                    ?.rows.map((row) => row.permission)
                    .findLast((permission) => permission !== undefined && permission.status === "pending" && !seen.includes(permission.requestId));
                if (card !== undefined) {
                    return card.requestId;
                }
                await new Promise((resolve) => setTimeout(resolve, 5));
            }
            throw new Error("no new permission card was raised on the parent's turn");
        };
        try {
            const services = heldServices(HOLD, fakeTurn(turns));
            const one = await spawnChild(services, parent, { prompt: "one", provider: "claude", model: "claude-sonnet-4-6" });
            const first = await nextCard([]);
            const two = await spawnChild(services, parent, { prompt: "two", provider: "claude", model: "claude-sonnet-4-6" });
            const second = await nextCard([first]);
            const other = await spawnChild(services, parent, { prompt: "three", provider: "cursor", model: "composer-2.5" });
            const third = await nextCard([first, second]);
            expect([one, two, other]).toEqual([
                expect.objectContaining({ ok: true, held: true }),
                expect.objectContaining({ ok: true, held: true }),
                expect.objectContaining({ ok: true, held: true }),
            ]);
            cards.resolve({ kind: "permission", requestId: first, decision: "always" });
            for (const started of [one, two]) {
                if (started.ok) {
                    await settled(started.id);
                }
            }
            expect(cardOf(first)?.status).toBe("always");
            expect(cardOf(second)?.status).toBe("always");
            expect(turns).toHaveLength(2);
            expect(cardOf(third)?.status).toBe("pending");
            cards.resolve({ kind: "permission", requestId: third, decision: "deny" });
        } finally {
            live.release();
        }
    });

    // "For the rest of this turn" is one provider's, and one turn's: the next turn, or another provider, asks again.
    it("the owner's turn-long allow lets later moves on that provider through, and lapses with the turn", async () => {
        const turns: AgentTurn[] = [];
        const first = liveParent();
        try {
            const services = heldServices(HOLD, fakeTurn(turns));
            const asked = await spawnChild(services, parent, { prompt: "one", provider: "claude", model: "claude-sonnet-4-6" });
            const requestId = await cardOn();
            cards.resolve({ kind: "permission", requestId, decision: "always" });
            if (asked.ok) {
                await settled(asked.id);
            }
            expect(cardOf(requestId)?.status).toBe("always");
            const again = await spawnChild(services, parent, { prompt: "two", provider: "claude", model: "claude-sonnet-4-6" });
            expect(again).toEqual({ ok: true, id: again.ok ? again.id : "" });
            if (again.ok) {
                await settled(again.id);
            }
            const other = await spawnChild(services, parent, { prompt: "three", provider: "cursor", model: "composer-2.5" });
            expect(other).toMatchObject({ ok: true, held: true });
            cards.resolve({ kind: "permission", requestId: await cardOn(), decision: "deny" });
        } finally {
            first.release();
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
        const second = liveParent();
        try {
            const next = await spawnChild(heldServices(HOLD, fakeTurn(turns)), parent, {
                prompt: "four",
                provider: "claude",
                model: "claude-sonnet-4-6",
            });
            expect(next).toMatchObject({ ok: true, held: true });
            cards.resolve({ kind: "permission", requestId: await cardOn(), decision: "deny" });
        } finally {
            second.release();
        }
        expect(turns.map((turn) => turn.prompt)).toEqual(["one", "two"]);
    });

    // A child already running keeps the run it was started on: a send's card shows it, and an allow cannot move it.
    it("a send's card names the child, its run and the words; the message goes once allowed, keeping its run", async () => {
        const turns: AgentTurn[] = [];
        const first = await spawnChild(drivenBy(spawnServices({}, [], actors), fakeTurn(turns)), parent, {
            prompt: "Port the parser",
            provider: "claude",
            model: "claude-sonnet-4-6",
            effort: "high",
        });
        if (!first.ok) {
            throw new Error(first.message);
        }
        await settled(first.id);
        const live = liveParent();
        try {
            const services = heldServices(HOLD, fakeTurn(turns));
            expect(await sendToChild(services, parent, first.id, "Now the lexer too.")).toEqual({
                ok: true,
                note: "Held for the owner's approval, because this turn has taken in content from outside (webchat), and a subagent would spend the owner's accounts on its say-so (the owner's guardrails decide this, per provider: `agents.spawnAfterOutside`). A card in your chat asks them. The card lasts while your turn does: if nobody answers by then the move does not happen, nothing is declined, and asking again raises a new card. It goes to the child once they allow it, and you are told if it does not.",
            });
            // One message waits on the owner at a time.
            expect(await sendToChild(services, parent, first.id, "And the docs.")).toEqual({
                ok: false,
                message: "Your last message to it still waits for the owner's approval: wait for that, then send again.",
            });
            const requestId = await cardOn();
            expect(cardOf(requestId)?.title).toBe("Send this to a subagent on Claude Code?");
            expect(cardOf(requestId)?.child).toMatchObject({
                move: "send",
                child: first.id,
                task: "Port the parser",
                message: "Now the lexer too.",
                provider: "claude",
                model: "claude-sonnet-4-6",
                effort: "high",
            });
            cards.resolve({ kind: "permission", requestId, decision: "once", child: { provider: "cursor", model: "composer-2.5" } });
            await until(() => turns.length === 2);
            await settled(first.id);
            expect(turns[1]).toMatchObject({ prompt: "Now the lexer too.", agent: "claude", model: "claude-sonnet-4-6", effort: "high" });
        } finally {
            live.release();
        }
    });

    it("a declined message is told to the parent, and the child hears nothing", async () => {
        const turns: AgentTurn[] = [];
        const first = await spawnChild(drivenBy(spawnServices({}, [], actors), fakeTurn(turns)), parent, {
            prompt: "go",
            provider: "claude",
            model: "claude-sonnet-4-6",
        });
        if (!first.ok) {
            throw new Error(first.message);
        }
        await settled(first.id);
        const live = liveParent();
        try {
            await sendToChild(heldServices(HOLD, fakeTurn(turns)), parent, first.id, "Now the lexer too.");
            cards.resolve({ kind: "permission", requestId: await cardOn(), decision: "deny" });
            await until(() => told.length > 0);
            expect(told).toEqual([
                `Your message to subagent \`${first.id}\` did not go: The owner declined this.`,
            ]);
            expect(turns).toHaveLength(1);
        } finally {
            live.release();
        }
    });

    // With no live turn to draw a card on (a backgrounded shell, an ended turn), it still refuses and names which case
    // it is.
    it("with no live turn there is nowhere to ask, and it says so", async () => {
        const held = await spawnChild(drivenBy({ ...spawnServices({}, [], actors), guardrails: guardrailsAt(HOLD) }, fakeTurn([])), parent, {
            prompt: "go",
            provider: "claude",
            model: "claude-sonnet-4-6",
        });
        const message = held.ok === false ? held.message : "";
        expect(message).toContain("outside a live turn");
        expect(message).toContain("agents.spawnAfterOutside");
    });
});

// A turn that starts on a child without its parent (the sandbox's own re-run, a watch it left, another conversation's
// message) is still the parent's to supervise; a person's own turn in the child's chat stays theirs.
describe("a turn the child did not get from its parent", () => {
    const told: string[] = [];
    beforeEach(() => {
        told.length = 0;
    });
    const parentHears = (stream: TurnStarter["stream"], base: Services = spawnServices({}, [], actors)): Services => {
        const driven = drivenBy(base, stream);
        return unstubbed<Services>("services", {
            ...driven,
            conversations: { ...driven.conversations, running: (id: string) => id === parent.conversationId || driven.conversations.running(id) },
            agents: unstubbed<Services["agents"]>("agents", {
                entry: (id: string) => (id === parent.conversationId ? conversationEntry({ id }) : undefined),
            }),
            turns: {
                ...driven.turns,
                say: async (said) => {
                    told.push(said.turn.prompt);
                    return { delivered: "steered", run: "run-parent" };
                },
            },
        });
    };

    it("a re-run the sandbox fires by itself reopens the child's row, reports its ending, and tells the parent it is working", async () => {
        const gate = Promise.withResolvers<void>();
        const body = async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
            if (input.prompt === "Port the parser (sent again)") {
                await gate.promise;
                yield { kind: "delta", text: "Ported, on the second try." };
                yield { kind: "text_end" };
            }
            yield { kind: "done" };
        };
        const services = parentHears(body);
        const result = await spawnChild(services, parent, {
            prompt: "Port the parser",
            description: "Port the parser",
            provider: "cursor",
            model: "composer-2.5",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await settled(result.id);
        expect(services.turns.run({ conversationId: result.id, prompt: "Port the parser (sent again)" })).not.toBe("busy");

        adoptChildTurn(services, {
            conversationId: result.id,
            speaker: { kind: "sandbox" },
            prompt: "Port the parser (sent again)",
            resume: "limit",
            errand: undefined,
        });

        expect(listSubagentSessions(actors).find((session) => session.id === result.id)).toMatchObject({
            status: "running",
            description: "Port the parser",
        });
        expect(told).toEqual([
            `Your subagent \`${result.id}\` ("Port the parser") is working: the sandbox sent its turn again by itself because its allowance reopened. Its report reaches you when it ends, like any turn of its: do not send it the task again or give the task to another agent meanwhile.`,
        ]);
        // It is the child's live turn now, as far as its parent can reach it: words steer into it, not a second turn.
        expect(await sendToChild(services, parent, result.id, "also the lexer")).toMatchObject({
            ok: false,
            message: expect.stringContaining("mid-turn"),
        });
        gate.resolve();
        expect(await waitForSubagent(actors, parent.conversationId, { until: ["finished"], timeoutMs: SETTLES.timeout })).toMatchObject({
            outcome: "finished",
            matched: { id: result.id, status: "completed", summary: "Ported, on the second try." },
        });
    });

    it("leaves a person's own turn in the child's chat to them", async () => {
        const gate = Promise.withResolvers<void>();
        const body = async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
            if (input.prompt === "Let me look at this myself") {
                await gate.promise;
            }
            yield { kind: "done" };
        };
        const services = parentHears(body);
        const result = await spawnChild(services, parent, { prompt: "go", provider: "cursor", model: "composer-2.5" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await settled(result.id);
        services.turns.run({ conversationId: result.id, prompt: "Let me look at this myself" });

        adoptChildTurn(services, {
            conversationId: result.id,
            speaker: { kind: "person", email: "owner@example.com" },
            prompt: "Let me look at this myself",
            resume: undefined,
            errand: undefined,
        });

        expect(listSubagentSessions(actors).find((session) => session.id === result.id)?.status).toBe("completed");
        expect(told).toEqual([]);
        gate.resolve();
    });

    it("says with a failure that the sandbox runs the same turn again by itself, and when", async () => {
        const body = async function* (): AsyncGenerator<AgentEvent> {
            yield { kind: "error", message: "You've hit your usage limit.", autoResume: "scheduled", nextAt: Date.UTC(2026, 8, 26, 15, 38) / 1000 };
            yield { kind: "done" };
        };
        const result = await spawnChild(drivenBy(spawnServices({}, [], actors), body), parent, {
            prompt: "go",
            provider: "claude",
            model: "claude-sonnet-4-6",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        // Paused, not finished: the parent's wait for an ending keeps covering it, and a wait for a move hands it over.
        const paused = await waitForSubagent(actors, parent.conversationId, { target: result.id, until: ["blocked"], timeoutMs: SETTLES.timeout });
        expect(paused).toMatchObject({
            outcome: "blocked",
            matched: {
                status: "paused",
                error: `You've hit your usage limit. The sandbox runs this same turn again by itself at 15:38 UTC, and its report reaches you when that ends: do not send it the task again or give the task to another agent meanwhile. To have it not run again, cancel it (the cancel tool, or \`agents cancel ${result.id}\`), then decide yourself.`,
            },
        });
        const stillWaiting = await waitForSubagent(actors, parent.conversationId, { target: result.id, until: ["finished"], timeoutMs: 20 });
        expect(stillWaiting.outcome).toBe("timeout");
    });

    it("the sandbox's re-run takes over a paused row, and its ending is the one the parent's wait gets", async () => {
        const gate = Promise.withResolvers<void>();
        const body = async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
            if (input.prompt === "go (sent again)") {
                await gate.promise;
                yield { kind: "delta", text: "Done on the re-run." };
                yield { kind: "text_end" };
            } else {
                yield { kind: "error", message: "You're out of usage.", autoResume: "scheduled" };
            }
            yield { kind: "done" };
        };
        const services = parentHears(body);
        const result = await spawnChild(services, parent, {
            prompt: "go",
            description: "Port the parser",
            provider: "claude",
            model: "claude-sonnet-4-6",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        expect(await waitForSubagent(actors, parent.conversationId, { target: result.id, until: ["blocked"], timeoutMs: SETTLES.timeout })).toMatchObject({
            outcome: "blocked",
            matched: { status: "paused" },
        });
        expect(services.turns.run({ conversationId: result.id, prompt: "go (sent again)" })).not.toBe("busy");
        adoptChildTurn(services, {
            conversationId: result.id,
            speaker: { kind: "sandbox" },
            prompt: "go (sent again)",
            resume: "stopped",
            errand: undefined,
        });
        expect(listSubagentSessions(actors).find((session) => session.id === result.id)).toMatchObject({
            status: "running",
            description: "Port the parser",
        });
        gate.resolve();
        expect(await settled(result.id)).toMatchObject({ outcome: "finished", matched: { status: "completed", summary: "Done on the re-run." } });
    });

    // The order three children of one parent lived through at once (2026-11-19): the turn let go of the conversation on a
    // refused credential, its re-run started while that turn's transcript was still being written, and only then did the
    // turn settle. The re-run went unfollowed for hours, the child reading as paused while it worked.
    it("a re-run that starts while the turn before it is still being written down is still followed for the parent", async () => {
        const recording = Promise.withResolvers<void>();
        const gate = Promise.withResolvers<void>();
        let writes = 0;
        const base = spawnServices({}, [], actors);
        const slowRecord = unstubbed<Services>("services", {
            ...base,
            transcripts: unstubbed<Services["transcripts"]>("transcripts", {
                append: async () => {
                    writes += 1;
                    if (writes === 1) {
                        await recording.promise;
                    }
                },
            }),
        });
        const body = async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
            if (input.prompt === "go (sent again)") {
                await gate.promise;
                yield { kind: "delta", text: "Done on the re-run." };
                yield { kind: "text_end" };
            } else {
                yield { kind: "error", message: "Failed to authenticate: OAuth token revoked.", autoResume: "scheduled" };
            }
            yield { kind: "done" };
        };
        const services = parentHears(body, slowRecord);
        const result = await spawnChild(services, parent, {
            prompt: "go",
            description: "Port the parser",
            provider: "claude",
            model: "claude-sonnet-4-6",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        // The turn let go of the conversation; its record is still being written. The write may begin a tick after the run
        // reads as done, so both are waited for (a loaded CI runner saw it not yet begun).
        await waitFor(() => {
            expect(turnRunOf(actors, result.id)?.done).toBe(true);
            expect(writes).toBe(1);
        }, SETTLES);
        expect(services.turns.run({ conversationId: result.id, prompt: "go (sent again)" })).not.toBe("busy");
        adoptChildTurn(services, {
            conversationId: result.id,
            speaker: { kind: "sandbox" },
            prompt: "go (sent again)",
            resume: "auth",
            errand: undefined,
        });
        recording.resolve();

        try {
            // Told once the turn before it settled, and its row live again rather than paused.
            await waitFor(
                () =>
                    expect(told).toContain(
                        `Your subagent \`${result.id}\` ("Port the parser") is working: the sandbox sent its turn again by itself because its Claude sign-in was renewed. Its report reaches you when it ends, like any turn of its: do not send it the task again or give the task to another agent meanwhile.`,
                    ),
                SETTLES,
            );
            expect(listSubagentSessions(actors).find((session) => session.id === result.id)?.status).toBe("running");
        } finally {
            gate.resolve();
        }
        expect(await settled(result.id)).toMatchObject({ outcome: "finished", matched: { status: "completed", summary: "Done on the re-run." } });
    });

    // The hold dropped with nothing left to fire it is said at once, not at the slow look's second miss 30 to 45 seconds
    // on: two looks a few seconds after the event both find no run and no hold (paused-children.ts, 2026-10-20).
    it("a paused child whose re-run is dropped ends as failed within seconds, and its parent is told", async () => {
        const body = async function* (): AsyncGenerator<AgentEvent> {
            yield { kind: "error", message: "You're out of usage.", autoResume: "scheduled" };
            yield { kind: "done" };
        };
        const services = parentHears(body);
        const result = await spawnChild(services, parent, {
            prompt: "go",
            description: "Port the parser",
            provider: "claude",
            model: "claude-sonnet-4-6",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        expect(await waitForSubagent(actors, parent.conversationId, { target: result.id, until: ["blocked"], timeoutMs: SETTLES.timeout })).toMatchObject({
            matched: { status: "paused" },
        });
        actors.send(result.id, { kind: "resume-dropped" });
        expect(await waitForSubagent(actors, parent.conversationId, { target: result.id, until: ["finished"], timeoutMs: 10_000 })).toMatchObject({
            outcome: "finished",
            matched: { status: "failed" },
        });
        expect(told.some((said) => said.startsWith(`Your subagent \`${result.id}\` ("Port the parser") stays stopped:`))).toBe(true);
    });

    // Its first turn was refused before a model said a word, so the message opens on the task it never read.
    it("a message to a paused child is the turn it waits on from then, taking over the row", async () => {
        const turns: AgentTurn[] = [];
        const body = async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
            turns.push(input);
            if (input.prompt === "go") {
                yield { kind: "error", message: "You're out of usage.", autoResume: "scheduled" };
            }
            yield { kind: "done" };
        };
        const services = drivenBy(spawnServices({}, [], actors), body);
        const result = await spawnChild(services, parent, {
            prompt: "go",
            description: "Port the parser",
            provider: "claude",
            model: "claude-sonnet-4-6",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await waitForSubagent(actors, parent.conversationId, { target: result.id, until: ["blocked"], timeoutMs: SETTLES.timeout });
        expect(await sendToChild(services, parent, result.id, "Carry on on another account.")).toMatchObject({ ok: true });
        expect(await settled(result.id)).toMatchObject({ outcome: "finished", matched: { status: "completed", description: "Port the parser" } });
        expect(turns.map((turn) => turn.prompt)).toEqual(["go", withBrief({ spec: { prompt: "go" } }, "Carry on on another account.")]);
    });
});

// From the spawn to the parent's news, over the real registry and the daemon's own classification of the refusal. Fifteen
// children once sat in the owner's Attention lane after a spent allowance, each waiting for a press, while their parent
// armed a watch of its own to resume them: a child's own answer books the re-run at the reset instead.
describe("a child whose allowance runs out", () => {
    // Two hours ahead, inside a child's default horizon: a reset already past when the turn is refused is never booked,
    // since the pass would never fire it (limit-booking.ts). A fixed date here read as booked only until it went by.
    const RESETS_AT = Math.ceil(Date.now() / 60_000) * 60 + 2 * 60 * 60;
    const BOOKED = `The sandbox runs this same turn again by itself at ${new Date(RESETS_AT * 1000).toISOString().slice(11, 16)} UTC, and its report reaches you when that ends: do not send it the task again or give the task to another agent meanwhile.`;

    // The provider's refusal with a known reset, classified as the daemon's turn classifies it (stream-agent.ts), asking
    // the conversation's own answer to the ending where the daemon asks it; the rest is a turn that ran and left nothing.
    const refusedAsked = (answers: Pick<Services, "agents" | "sandboxSettings">, conversations: Fleet["conversations"]) =>
        async function* refused(input: RoutedTurn): AsyncGenerator<AgentEvent> {
            const { frame, held } = await classifyFailure(
                { kind: "error", code: "rate_limit", message: "You've hit your usage limit.", resetsAt: RESETS_AT },
                {
                    turn: input,
                    turnId: "t-1",
                    provider: input.agent,
                    model: input.model,
                    account: undefined,
                    attribution: {},
                    sessionId: undefined,
                    answered: true,
                    remint: undefined,
                    limitReset: undefined,
                    outage: undefined,
                    standing: { state: "no-code", paths: [], check: undefined },
                    checklist: undefined,
                    contextTokens: undefined,
                    now: Date.now(),
                },
                {
                    breakPolicy: (conversationId, ending) => breakPolicyFor(answers, conversationId, ending),
                    reopensAt: async () => undefined,
                    standingReopensAt: async () => undefined,
                    limitWay: async () => undefined,
                    stopLadder: () => ({ made: 0, nextAt: undefined }),
                    awaitingVerification: async () => [],
                },
            );
            // The hold a real turn's exit records ahead of its settle (settle-turn.ts recordResumes), which the resume
            // pass fires and the card's booking reads.
            if (held !== undefined) {
                conversations.send(held.input.conversationId, { kind: "turn-held", held });
            }
            yield frame;
            yield { kind: "done" };
        };

    // A sandbox whose standing answer waits for a person's press, as it does by default, over a real fleet.
    const refusingFleet = async () => {
        const fleet = memoryFleet();
        await fleet.agents.init();
        const base = spawnServices({ turnBreaks: { limit: "wait" } }, [], fleet.conversations);
        const services = drivenBy(
            unstubbed<Services>("services", { ...base, agents: fleet.agents }),
            conversationTurn(fleet, refusedAsked({ agents: fleet.agents, sandboxSettings: base.sandboxSettings }, fleet.conversations)),
        );
        return { fleet, services };
    };

    it("books its own re-run at the reset, and its parent hears it is coming from its report, which a wait does not hand back again", async () => {
        const { fleet, services } = await refusingFleet();
        // The parent is a conversation on the same fleet, which its child's report is delivered to.
        await beginTurn(
            fleet.conversations,
            { conversationId: parent.conversationId, isolated: false, prompt: "Audit the tests", profile: {} },
            1_000,
        );
        await fleet.conversations.send(parent.conversationId, { kind: "settle" }, 2_000).settled;
        const ended = new Promise<DomainEventMap["run.settled"]>((resolve) => services.events.subscribe("run.settled", resolve));

        const result = await spawnChild(services, parent, {
            prompt: "Review the audit of batch 24",
            description: "Test audit reviewer, batch 24",
            provider: "codex",
            model: "gpt-5.1-codex",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        const settledRun = await ended;

        // Booked at the reset, which is what keeps the card out of the Attention lane.
        expect(fleet.agents.get(result.id)).toMatchObject({
            title: "Test audit reviewer, batch 24",
            limitPolicy: "move",
            failureCode: "rate_limit",
            limitResetsAt: RESETS_AT,
            limitHeld: true,
            next: { kind: "rerun" },
        });
        expect(settledRun.rerun).toEqual({ at: RESETS_AT });

        // Delivered as boot-schedulers.ts wires the report, before any wait of the parent's takes the ending.
        const parentTurns = fakeTurns();
        await reportChildTurn(
            {
                doors: { turns: parentTurns.turns },
                logger: services.logger,
                conversations: fleet.conversations,
                entryOf: (conversationId) => {
                    const entry = fleet.agents.entry(conversationId);
                    return entry === undefined ? undefined : { startedBy: entry.identity.startedBy, title: entry.social.title?.text };
                },
                profileOf: (conversationId) => {
                    const entry = fleet.agents.entry(conversationId);
                    return entry === undefined ? undefined : conversationProfile(entry);
                },
                killNote: async () => undefined,
                landingOf: (childId) => childLandingWords(fleet.agents, childId),
            },
            settledRun,
        );
        const report = parentTurns.started[0]?.prompt ?? "";
        expect(agentWordsOf(report)).toMatchObject({ kind: "child", from: result.id, title: "Test audit reviewer, batch 24", failed: true });
        const cancelWords = ` To have it not run again, cancel it (the cancel tool, or \`agents cancel ${result.id}\`), then decide yourself.`;
        // The re-run leads, ahead of the failure, so the parent reads it before it reads that the turn failed.
        expect(report).toContain(`Paused, not finished. ${BOOKED}${cancelWords}\n\nThe turn failed: You've hit your usage limit.`);
        // The report handed the pause over, so a wait parks until the child moves on rather than handing the same pause
        // back at once (the 0 s loop of identical answers, subagents.ts waitMatch). Its timeout still shows where it stands.
        const moved = await waitForSubagent(fleet.conversations, parent.conversationId, {
            target: result.id,
            until: ["blocked", "finished"],
            timeoutMs: 300,
        });
        expect(moved).toMatchObject({
            outcome: "timeout",
            matched: { status: "paused", error: `You've hit your usage limit. ${BOOKED}${cancelWords}` },
        });
    });

    // The duplicate this prevents: a parent that gives the task to another agent cancels the original first, so the
    // re-run booked at the reset never redoes it.
    it("a parent's cancel drops the booked re-run, so the child never runs the task a second time", async () => {
        const { fleet, services } = await refusingFleet();
        const result = await spawnChild(services, parent, { prompt: "Review the audit", provider: "codex", model: "gpt-5.1-codex" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await waitForSubagent(fleet.conversations, parent.conversationId, { target: result.id, until: ["blocked"], timeoutMs: SETTLES.timeout });
        // The hold the resume pass would fire at the reset, as the daemon records it for a refused turn.
        await fleet.conversations.send(result.id, {
            kind: "turn-held",
            held: { input: { conversationId: result.id, prompt: "Review the audit" }, reason: "limit", ran: true, reopensAt: RESETS_AT },
        }).settled;
        expect(fleet.conversations.state(result.id)?.resume.held).toMatchObject({ reason: "limit", fired: false });

        expect(await cancelChild(services, parent, result.id)).toEqual({
            ok: true,
            note: "Cancelled: the sandbox will not run it again by itself, and it ends as killed. Send it a message to carry on from where it stopped.",
        });
        expect(fleet.conversations.state(result.id)?.resume.held).toBeUndefined();
        // Nor does its card go on saying a re-run is booked, which would hold it, and its parent's card, in Active.
        expect(fleet.agents.get(result.id)?.next).toBeUndefined();
        expect((await finishedIn(fleet, result.id)).matched).toMatchObject({
            status: "killed",
            error: "You've hit your usage limit. Stopped: its parent cancelled it.",
        });
        // Nothing is left to cancel, and it says so rather than pretending.
        expect(await cancelChild(services, parent, result.id)).toEqual({
            ok: false,
            message: "It is not running, and nothing is booked to run it again: there is nothing to cancel.",
        });
    });

    // Issue #62: a refused turn the stop ladder was to retry reads "resuming"; cancelled, it read so for good, with nothing
    // booked behind it and every later cancel answering that there was nothing to cancel.
    it("a cancelled retry leaves the card stopped, not resuming, and a resuming left behind is cancelled too", async () => {
        const { fleet, services } = await refusingFleet();
        const result = await spawnChild(services, parent, { prompt: "Upgrade the deps", provider: "codex", model: "gpt-5.1-codex" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await waitForSubagent(fleet.conversations, parent.conversationId, { target: result.id, until: ["blocked"], timeoutMs: SETTLES.timeout });
        await fleet.conversations.send(result.id, {
            kind: "turn-held",
            held: { input: { conversationId: result.id, prompt: "Upgrade the deps" }, reason: "stopped", ran: true },
        }).settled;
        fleet.conversations.send(result.id, { kind: "resume-promised" });
        expect(fleet.agents.get(result.id)?.status).toBe("resuming");

        expect(await cancelChild(services, parent, result.id)).toMatchObject({ ok: true });
        expect(fleet.conversations.state(result.id)?.resume.held).toBeUndefined();
        expect(fleet.agents.get(result.id)?.status).toBe("stopped");

        // A card some other path left promising a resume with nothing booked: the cancel takes it back and says so.
        fleet.conversations.send(result.id, { kind: "resume-promised" });
        expect(fleet.agents.get(result.id)?.status).toBe("resuming");
        expect(await cancelChild(services, parent, result.id)).toEqual({
            ok: true,
            note: 'Cancelled: its own turn had already ended. It also cleared the "resuming" its card still showed with nothing booked to resume it, so it now reads as stopped.',
        });
        expect(fleet.agents.get(result.id)?.status).toBe("stopped");
        expect(await cancelChild(services, parent, result.id)).toEqual({
            ok: false,
            message: "It is not running, and nothing is booked to run it again: there is nothing to cancel.",
        });
    });

    // The parent archived, purged or discarded stops its children with it: nothing re-runs for a parent that will never
    // read the report. The child's file no longer says paused either, so no boot puts the pause back.
    it("a parent leaving the board cancels its paused child as its own cancel would, and strikes the pause off", async () => {
        const { fleet, services } = await refusingFleet();
        const result = await spawnChild(services, parent, { prompt: "Review the audit", provider: "codex", model: "gpt-5.1-codex" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await waitForSubagent(fleet.conversations, parent.conversationId, { target: result.id, until: ["blocked"], timeoutMs: SETTLES.timeout });
        await fleet.conversations.send(result.id, {
            kind: "turn-held",
            held: { input: { conversationId: result.id, prompt: "Review the audit" }, reason: "limit", ran: true, reopensAt: RESETS_AT },
        }).settled;
        // The pause is a state of the child's own file, which the next boot reads it back from; the read waits for every
        // write already queued for the child.
        const stateOnFile = async (): Promise<string | undefined> => (await ledgerOf(services).list()).find((entry) => entry.id === result.id)?.state;
        expect(await stateOnFile()).toBe("paused");

        expect(await cancelFamily(services, familyOf(services, [parent.conversationId]), "archived")).toEqual([
            { child: result.id, parent: parent.conversationId, move: { kind: "cancel" } },
        ]);
        expect(fleet.conversations.state(result.id)?.resume.held).toBeUndefined();
        expect((await finishedIn(fleet, result.id)).matched).toMatchObject({
            status: "killed",
            error: "You've hit your usage limit. Stopped: its parent cancelled it.",
        });
        expect(await stateOnFile()).toBe("settled");
        // Its conversation stays; only what it would have run again is gone.
        expect(fleet.agents.get(result.id)).toMatchObject({ id: result.id });
        // A second end finds nothing left to stop.
        expect(await cancelFamily(services, familyOf(services, [parent.conversationId]), "purged")).toEqual([]);
    });

    // After a restart the daemon holds no record of a child it spawned; the registry still names its parent, and what the
    // sandbox booked for it is read off its own conversation.
    it("a parent leaving drops the re-run booked for a child it lost track of, and never a person's own", async () => {
        const { fleet, services } = await refusingFleet();
        const result = await spawnChild(services, parent, { prompt: "Review the audit", provider: "codex", model: "gpt-5.1-codex" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await waitForSubagent(fleet.conversations, parent.conversationId, { target: result.id, until: ["blocked"], timeoutMs: SETTLES.timeout });
        resetChildrenForTest(fleet.conversations);
        const hold = (input: TurnInput & { conversationId: string }) =>
            fleet.conversations.send(result.id, { kind: "turn-held", held: { input, reason: "limit", ran: true } }).settled;
        const asked = { conversationId: result.id, prompt: "Review the audit" };

        await hold({ ...asked, speaker: { kind: "person", email: "owner@example.com" } });
        expect(await cancelFamily(services, familyOf(services, [parent.conversationId]), "discarded")).toEqual([]);
        expect(fleet.conversations.state(result.id)?.resume.held).toMatchObject({ reason: "limit", fired: false });

        await hold(asked);
        expect(await cancelFamily(services, familyOf(services, [parent.conversationId]), "discarded")).toEqual([
            { child: result.id, parent: parent.conversationId, move: { kind: "halt", stop: false, drop: true } },
        ]);
        expect(fleet.conversations.state(result.id)?.resume.held).toBeUndefined();
    });

    // Its row and its record are its parent's, and go with it: the re-run nobody waits on now is its conversation's own.
    it("a parent discarded with a paused child takes the child's booked re-run with it", async () => {
        const { fleet, services } = await refusingFleet();
        const result = await spawnChild(services, parent, { prompt: "Review the audit", provider: "codex", model: "gpt-5.1-codex" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await waitForSubagent(fleet.conversations, parent.conversationId, { target: result.id, until: ["blocked"], timeoutMs: SETTLES.timeout });
        await fleet.conversations.send(result.id, {
            kind: "turn-held",
            held: { input: { conversationId: result.id, prompt: "Review the audit" }, reason: "limit", ran: true, reopensAt: RESETS_AT },
        }).settled;
        const family = familyOf(services, [parent.conversationId]);
        await fleet.conversations.dispose([parent.conversationId]);
        expect(listSubagentSessions(fleet.conversations).find((session) => session.id === result.id)).toBeUndefined();

        expect(await cancelFamily(services, family, "discarded")).toEqual([{ child: result.id, parent: parent.conversationId, move: { kind: "cancel" } }]);
        expect(fleet.conversations.state(result.id)?.resume.held).toBeUndefined();
    });

    // Only a spawned child answers for itself: the same refusal on a conversation a person opened keeps the sandbox's
    // answer, and is only offered to its reader.
    it("leaves a conversation nobody spawned to the sandbox's answer, which waits for a press", async () => {
        const { fleet, services } = await refusingFleet();
        const run = services.turns.run({ conversationId: "top-1", prompt: "Review the audit of batch 24", agent: "codex", model: "gpt-5.1-codex" });
        expect(run).toMatchObject({ id: expect.any(String) });
        await turnRunOf(fleet.conversations, "top-1")?.waitUntilFinished();
        const summary = fleet.agents.get("top-1");
        expect(summary).toMatchObject({ failureCode: "rate_limit", limitResetsAt: RESETS_AT, limitHeld: true });
        expect([summary?.limitPolicy, summary?.next]).toEqual([undefined, undefined]);
    });
});

describe("on a box short of memory", () => {
    const GIB = 1024 ** 3;
    // 15 of 16 GiB used: short of the two a background turn needs; `oomKills` is the kernel's running count.
    const box =
        (freeGib: number, oomKills = 0) =>
        (): MemoryReading => ({
            limitBytes: 16 * GIB,
            usedBytes: (16 - freeGib) * GIB,
            swapBytes: 0,
            stallPercent: 0,
            oomKills,
        });

    // Polls the roster until the child reads `status`, so an assertion never races the detached start.
    const rosterReads = async (id: string, status: string): Promise<SubagentSession | undefined> => {
        for (let attempt = 0; attempt < 400; attempt += 1) {
            const row = listSubagentSessions(actors).find((session) => session.id === id);
            if (row?.status === status) {
                return row;
            }
            await new Promise((resolve) => setTimeout(resolve, 5));
        }
        return listSubagentSessions(actors).find((session) => session.id === id);
    };

    it("a child waits as pending, saying why, and its turn runs once there is room", async () => {
        let free = 1;
        const turns: AgentTurn[] = [];
        const services = drivenBy(
            spawnServices({}, [], actors, () => box(free)()),
            fakeTurn(turns),
        );
        const result = await spawnChild(services, parent, { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        expect(await rosterReads(result.id, "pending")).toMatchObject({
            status: "pending",
            summary: expect.stringMatching(
                /^Waiting for memory since \d\d:\d\d UTC \(1\.0 GiB free, 1\.8 GiB needed\): Sandbox memory is low: 15\.0 GiB of 16\.0 GiB used\. It starts by itself as soon as there is room \(it gives up after 6 hours\)/u,
            ),
        });
        expect(turns).toEqual([]);
        // Queued is not mid-turn: there is nothing to steer yet, and it says what to do instead.
        expect(await sendToChild(services, parent, result.id, "also do the docs")).toEqual({
            ok: false,
            message:
                "It is waiting for memory and has not started: it starts by itself, on its task, as soon as there is room (wait covers that). Send again once it has started, if there is more to say.",
        });
        free = 8;
        await settled(result.id);
        expect(turns.map((turn) => turn.prompt)).toEqual(["go"]);
        expect(listSubagentSessions(actors).find((session) => session.id === result.id)?.status).toBe("completed");
    });

    // Each child's row reads off the line of children waiting for room.
    const rowOf = (id: string): SubagentSession | undefined => listSubagentSessions(actors).find((session) => session.id === id);

    // 2026-12-01, ADEMark C1: four children refused as their turns began kept the room their starts were admitted with for
    // ninety seconds, and the lead's four retries waited for memory behind them ("4.1 GiB held for work that just
    // started"). A child's turn hands its room back as it ends, whether or not it ever ran.
    it("four children refused as their turns begin hand their room back, so four retries start at once", async () => {
        const turns: AgentTurn[] = [];
        const refusingFirst = async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
            turns.push(input);
            yield input.prompt.startsWith("refused")
                ? { kind: "error", code: "privacy-unshielded", message: "The privacy shield refuses this provider for subagents." }
                : { kind: "delta", text: "On it." };
            yield { kind: "done" };
        };
        // Room for four children of a parent nobody watches (0.75 GiB each, a person's 1 GiB beside the last), not five.
        const services = drivenBy(
            spawnServices({}, [], actors, () => box(4)()),
            refusingFirst,
        );
        const lane = { provider: "claude", model: "claude-sonnet-4-6" } as const;
        const fourOf = async (prefix: string): Promise<string[]> => {
            // The parent's own turn answers on the lane between its spawns, so no canary holds any of them.
            FAN_OUT.served(lane);
            const spawned = await Promise.all([1, 2, 3, 4].map((n) => spawnChild(services, parent, { prompt: `${prefix} ${String(n)}`, ...lane })));
            expect(spawned.map((each) => (each.ok ? (each.held ?? false) : each.message))).toEqual([false, false, false, false]);
            return spawned.map((each) => (each.ok ? each.id : ""));
        };
        for (const id of await fourOf("refused")) {
            await settled(id);
        }
        expect((await services.resources.snapshot()).reservedBytes).toBe(0);
        for (const id of await fourOf("retry")) {
            await settled(id);
        }
        expect(turns.map((turn) => turn.prompt).filter((prompt) => prompt.startsWith("retry"))).toHaveLength(4);
    });

    // (2026-11-30, ADEMark C1) A lead's fourth child waited minutes for memory while its spawn had answered "Started" and
    // its wait read it as running with no tool calls, so the lead only waited longer.
    it("a child held for memory is not answered as started: its spawn and its wait say it waits, with what is free and what it needs", async () => {
        const turns: AgentTurn[] = [];
        let free = 1;
        const services = drivenBy(
            spawnServices({}, [], actors, () => box(free)()),
            fakeTurn(turns),
        );
        const result = await spawnChild(services, parent, { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" });
        expect(result).toMatchObject({
            ok: true,
            held: true,
            note: expect.stringMatching(
                /^Waiting for memory since \d\d:\d\d UTC \(1\.0 GiB free, 1\.8 GiB needed\): Sandbox memory is low: 15\.0 GiB of 16\.0 GiB used\. /u,
            ),
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        const answered = spawnedNote(result.id, result.note, result.held === true);
        expect(answered).not.toContain("Started");
        expect(answered.endsWith(`Supervise it with wait(target: "${result.id}").`)).toBe(true);
        expect(rowOf(result.id)?.status).toBe("pending");
        expect(await progressOf(actors, parent.conversationId, { jobs: [], children: [result.id] })).toEqual([
            expect.stringMatching(
                new RegExp(
                    `^child ${result.id} \\("go"\\): pending \\d+s · held: Waiting for memory since \\d\\d:\\d\\d UTC \\(1\\.0 GiB free, 1\\.8 GiB needed\\): `,
                    "u",
                ),
            ),
        ]);
        free = 8;
        services.resources.changed();
        await settled(result.id);
        expect(turns.map((turn) => turn.prompt)).toEqual(["go"]);
        // A child with room is answered as started.
        const roomy = await spawnChild(services, parent, { prompt: "again", provider: "claude", model: "claude-sonnet-4-6" });
        expect(roomy).toMatchObject({ ok: true });
        expect(roomy).not.toHaveProperty("held");
    });

    // (2026-11-30, ADEMark C1) A person waiting on a lead's fan-out waits on every child of it: its children leave no
    // person's turn free beside them, while a child of a turn nobody watches still does.
    it("a child of a turn a person is watching needs only its own cost, and a child of an unwatched turn keeps a person's turn free", async () => {
        const turns: AgentTurn[] = [];
        // 1.25 GiB free: an agent turn's 0.75 GiB fits; with a person's 1 GiB beside it, it does not.
        const services = drivenBy(
            spawnServices({}, [], actors, () => box(1.25)()),
            fakeTurn(turns),
        );
        let release = (): void => {};
        const held = new Promise<void>((resolve) => {
            release = resolve;
        });
        // eslint-disable-next-line require-yield
        const forever: TurnStarter["stream"] = async function* pump() {
            await held;
        };
        startTurnRun({ conversations: actors, events: createDomainEvents(() => {}) }, forever, {
            conversationId: parent.conversationId,
            prompt: "fan out",
        });
        recordTurnStanding(actors, parent.conversationId, standing(undefined));
        try {
            const watched = await spawnChild(services, parent, { prompt: "watched", provider: "claude", model: "claude-sonnet-4-6" });
            expect(watched).toMatchObject({ ok: true });
            expect(watched).not.toHaveProperty("held");
            if (watched.ok) {
                await settled(watched.id);
            }
            expect(turns.map((turn) => turn.prompt)).toEqual(["watched"]);
            // The same parent with nobody at its composer, on the same 1.25 GiB (a budget that holds nothing for the first).
            recordTurnStanding(actors, parent.conversationId, standing(undefined, true));
            const fresh = drivenBy(
                spawnServices({}, [], actors, () => box(1.25)()),
                fakeTurn(turns),
            );
            const unwatched = await spawnChild(fresh, parent, { prompt: "unwatched", provider: "cursor", model: "composer-2.5" });
            expect(unwatched).toMatchObject({ ok: true, held: true, note: expect.stringContaining("(1.3 GiB free, 1.8 GiB needed)") });
            if (unwatched.ok) {
                await cancelChild(fresh, parent, unwatched.id);
            }
        } finally {
            release();
            await turnRunOf(actors, parent.conversationId)?.waitUntilFinished();
        }
    });

    // 2026-11-17, the shinobi-society audit: children "waited 10 minutes for room and did not start", seven times, one of
    // them four times in a row, each handed to its parent as failed. A child now waits for room as long as the ceiling,
    // where it stands in line on its row, and starts by itself once there is room; a cancel takes it out of line at once.
    it("a child keeps waiting past the budget's own deadline, says where it stands in line, and a cancel takes it out at once", async () => {
        let free = 1;
        const turns: AgentTurn[] = [];
        const base = spawnServices({}, [], actors);
        // Work nobody waits on is held 20 ms here before it is turned away; a child is not.
        const services = drivenBy(
            unstubbed<Services>("services", { ...base, resources: budgetOn(() => box(free)(), { waitDeadlineMs: 20 }) }),
            fakeTurn(turns),
        );
        const first = await spawnChild(services, parent, { prompt: "one", provider: "claude", model: "claude-sonnet-4-6" });
        // On another provider, so the fan-out governor does not hold it until the first one's provider answers.
        const second = await spawnChild(services, parent, { prompt: "two", provider: "cursor", model: "composer-2.5" });
        if (!first.ok || !second.ok) {
            throw new Error("not spawned");
        }
        await waitFor(() => expect(rowOf(second.id)?.summary).toContain(", second of 2 subagents waiting for room: Sandbox memory is low"), SETTLES);
        expect(rowOf(first.id)?.summary).toContain(", first of 2 subagents waiting for room: ");
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect([rowOf(first.id)?.status, rowOf(second.id)?.status]).toEqual(["pending", "pending"]);

        expect(await cancelChild(services, parent, first.id)).toMatchObject({ ok: true });
        await waitFor(() => expect(rowOf(first.id)?.status).toBe("killed"), SETTLES);
        await waitFor(
            () =>
                expect(rowOf(second.id)?.summary).toMatch(
                    /^Waiting for memory since \d\d:\d\d UTC \(1\.0 GiB free, 1\.8 GiB needed\): Sandbox memory is low/u,
                ),
            SETTLES,
        );

        free = 8;
        services.resources.changed();
        await settled(second.id);
        expect(turns.map((turn) => turn.prompt)).toEqual(["two"]);
        expect(rowOf(second.id)?.status).toBe("completed");
    });

    // sub-pillow-27hp (shinobi-society, 2026-11-17) was refused for room before its first turn; its parent then sent it
    // exactly this, and it answered "I don't have the original brief … Please send the brief again." A child no model
    // has read the brief of opens every turn with it, its parent's words after it.
    it("a child refused for room before its first turn reads its brief first when its parent sends it on", async () => {
        const BRIEF =
            "You are adding performance guards for the VFX system of the `integra` game engine, in your own checkout of the workspace. Do not commit; leave your work uncommitted (the orchestrator merges it).";
        const SENT =
            "There is room on the machine now: please carry out the task you were given when you were spawned (VFX performance guards in `integra/bench`: integra-vfx's stateless evaluator vs PlayCanvas's CPU particle updater and three.quarks, native and wasm, guards and a results table). If you do not have that brief in front of you, say so at once and stop, and I will send it again. Memory is tight: `-j 3`, check `free -g` before each build and wait if under 4 GB available, one heavy thing at a time, and time things only when `uptime` shows the load has dropped.";
        const prompts: string[] = [];
        const body = async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
            prompts.push(input.prompt);
            yield { kind: "delta", text: "On it." };
            yield { kind: "text_end" };
            yield { kind: "done" };
        };
        const driven = drivenBy(spawnServices({}, [], actors), body);
        let admissions = 0;
        const services = unstubbed<Services>("services", {
            ...driven,
            resources: {
                ...driven.resources,
                admit: (request) =>
                    request.forTurn === true && (admissions += 1) === 1
                        ? Promise.resolve({
                              verdict: "refuse" as const,
                              message: "radarsu-rog, the machine this sandbox runs on, is low on memory",
                              waitedMs: 600_000,
                          })
                        : driven.resources.admit(request),
            },
        });
        const result = await spawnChild(services, parent, {
            prompt: BRIEF,
            description: "Bench: VFX performance guards",
            provider: "claude",
            model: "claude-opus-5-5",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        // Refused before it started, so its spawn is not answered as started.
        expect(result).toMatchObject({
            held: true,
            note: expect.stringMatching(
                /^Not started: it waited \d+ hours for memory and there was still no room \(radarsu-rog, the machine this sandbox runs on, is low on memory\)/u,
            ),
        });
        await settled(result.id);
        expect(prompts).toEqual([]);

        await sendToChild(services, parent, result.id, SENT);
        await settled(result.id);
        expect(prompts).toHaveLength(1);
        expect(prompts[0]?.startsWith(`${BRIEF}\n\n`)).toBe(true);
        expect(prompts[0]?.endsWith(`\n\n${SENT}`)).toBe(true);
        // A model answered a turn that carried it: what its parent says next is its own words again.
        await sendToChild(services, parent, result.id, "Now the results table.");
        await settled(result.id);
        expect(prompts[1]).toBe("Now the results table.");
    });

    // Past the ceiling an unstarted child ends, nothing spent; it has no run, so no report of its own would reach a parent
    // whose turn ended hours ago: the parent is woken to hear it.
    it("a child that waits out the ceiling ends unstarted, and its parent is woken to hear it", async () => {
        const said: string[] = [];
        const driven = drivenBy(spawnServices({}, [], actors), fakeTurn([]));
        const services = unstubbed<Services>("services", {
            ...driven,
            agents: unstubbed<Services["agents"]>("agents", {
                entry: (id: string) => (id === parent.conversationId ? conversationEntry({ id }) : undefined),
            }),
            turns: {
                ...driven.turns,
                say: async (wake) => {
                    said.push(wake.turn.prompt);
                    return { delivered: "steered", run: "run-parent" };
                },
            },
            resources: {
                ...driven.resources,
                admit: (request) =>
                    request.forTurn === true
                        ? Promise.resolve({
                              verdict: "refuse" as const,
                              message: "held",
                              diagnosis: "Sandbox memory is low: 15.0 GiB of 16.0 GiB used",
                              waitedMs: ROOM_CEILING_MS,
                          })
                        : driven.resources.admit(request),
            },
        });
        const result = await spawnChild(services, parent, {
            prompt: "Port the parser",
            description: "Port the parser",
            provider: "claude",
            model: "claude-sonnet-4-6",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        const why =
            "Not started: it waited 6 hours for memory and there was still no room (Sandbox memory is low: 15.0 GiB of 16.0 GiB used). Nothing was spent on it, and its task is kept: send it a message once there is room and it starts from its task, or cancel it.";
        await waitFor(() => expect(said).toEqual([`Your subagent \`${result.id}\` ("Port the parser") did not start: ${why}`]), SETTLES);
        expect(rowOf(result.id)).toMatchObject({ status: "failed", error: expect.stringContaining(why) });
    });

    // A child sent to a runner uses that machine's memory, not this one's: it neither waits on this box nor holds any of it.
    it("a child placed on a runner starts at once on a short box, and holds nothing here", async () => {
        const turns: AgentTurn[] = [];
        const services = drivenBy(spawnServices({}, [{ id: "rig", online: true }], actors, box(1)), fakeTurn(turns));
        const result = await spawnChild(services, parent, { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await settled(result.id);
        expect(turns.map((turn) => turn.placement)).toEqual([{ kind: "runner", id: "rig" }]);
        expect(listSubagentSessions(actors).find((session) => session.id === result.id)?.status).toBe("completed");
        expect((await services.resources.snapshot()).reservedBytes).toBe(0);
    });

    // The runtime's death as the SDK reports it; the fake bumps the kernel's count mid-turn, as an OOM kill does.
    const killedBy = (kills: { count: number }, message: string): TurnStarter["stream"] =>
        async function* killed() {
            kills.count += 1;
            yield { kind: "error", message };
            yield { kind: "done" };
        };

    it("a runtime killed while the OOM killer moved settles killed, with the way back", async () => {
        const kills = { count: 3 };
        const services = drivenBy(
            spawnServices({}, [], actors, () => box(8, kills.count)()),
            killedBy(kills, "Claude Code process terminated by signal SIGKILL"),
        );
        const result = await spawnChild(services, parent, { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await settled(result.id);
        const row = listSubagentSessions(actors).find((session) => session.id === result.id);
        expect(row?.status).toBe("killed");
        expect(row?.error).toBe(
            "Killed when the sandbox ran out of memory (Claude Code process terminated by signal SIGKILL). Its session is intact: " +
                "`send` it a message and it carries on from where it stopped, once there is room for it. Starting more agents now " +
                "meets the same wall; have fewer run at once, and their builds and tests one at a time.",
        );
    });

    it("a runtime killed with memory to spare is named killed from outside, still with the way back", async () => {
        const services = drivenBy(
            spawnServices({}, [], actors, box(8)),
            fakeTurn([], [{ kind: "error", message: "Claude Code process exited with code 143" }, { kind: "done" }]),
        );
        const result = await spawnChild(services, parent, { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await settled(result.id);
        expect(listSubagentSessions(actors).find((session) => session.id === result.id)).toMatchObject({
            status: "killed",
            error: "Killed from outside its turn (Claude Code process exited with code 143). Its session is intact: `send` it a message and it carries on from where it stopped.",
        });
    });

    // A roomy box whose history root is the suite's own, where `record` writes netd's lines for the processes it killed
    // (memory-records.ts MEMORY_KILLS_FILE), for the child's death to be judged by.
    const killsOnFile = async (): Promise<{
        over: (body: TurnStarter["stream"]) => Services;
        record: (kills: readonly MemoryKill[]) => Promise<void>;
    }> => {
        const root = await mkdtemp(join(tmpdir(), "child-kills-"));
        await mkdir(logsRoot(root), { recursive: true });
        const base = spawnServices({}, [], actors, box(8));
        const config = unstubbed<Services["config"]>("config", { ...base.config, historyRoot: root });
        return {
            over: (body) => drivenBy(unstubbed<Services>("services", { ...base, config }), body),
            record: (kills) => writeFile(join(logsRoot(root), MEMORY_KILLS_FILE), kills.map((kill) => `${JSON.stringify(kill)}\n`).join("")),
        };
    };
    const guardKill = (owner: string): MemoryKill => ({
        at: Date.now() - 20_000,
        killer: "netd-guard",
        pid: 4242,
        comm: "cargo",
        rssBytes: 12 * GIB,
        owner,
        jobId: "job-7",
    });
    const SIGKILLED = "Claude Code process terminated by signal SIGKILL";

    // Any kill of the last few minutes used to make a child's dead runtime memory's, as it did any conversation's
    // (failure-queries.ts): a runaway killed elsewhere says nothing of why this child died.
    it("a runtime killed beside another conversation's kill, with memory to spare, is named killed from outside", async () => {
        const files = await killsOnFile();
        await files.record([guardKill("calm-otter-x1y2")]);
        const services = files.over(fakeTurn([], [{ kind: "error", message: SIGKILLED }, { kind: "done" }]));
        const result = await spawnChild(services, parent, { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await settled(result.id);
        expect(listSubagentSessions(actors).find((session) => session.id === result.id)).toMatchObject({
            status: "killed",
            error: `Killed from outside its turn (${SIGKILLED}). Its session is intact: \`send\` it a message and it carries on from where it stopped.`,
        });
    });

    it("a runtime killed beside a kill of its own process is memory's, naming that process as the likely cause", async () => {
        let own: MemoryKill | undefined;
        const files = await killsOnFile();
        const services = files.over(async function* ownKilled(input) {
            own = guardKill(input.conversationId ?? "");
            await files.record([guardKill("calm-otter-x1y2"), own]);
            yield { kind: "error", message: SIGKILLED };
            yield { kind: "done" };
        });
        const result = await spawnChild(services, parent, { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await settled(result.id);
        const row = listSubagentSessions(actors).find((session) => session.id === result.id);
        expect(own?.owner).toBe(result.id);
        expect(row?.error).toContain(`and the process killed was its own. ${own === undefined ? "" : killSentence(own)}. It is the likely cause`);
    });

    it("a failure of the child's own stays failed, in its own words", async () => {
        const roomy = drivenBy(
            spawnServices({}, [], actors, box(8)),
            fakeTurn([], [{ kind: "error", message: "Claude Code process exited with code 1" }, { kind: "done" }]),
        );
        const result = await spawnChild(roomy, parent, { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await settled(result.id);
        expect(listSubagentSessions(actors).find((session) => session.id === result.id)).toMatchObject({
            status: "failed",
            error: expect.stringMatching(/^Claude Code process exited with code 1 /u),
        });
    });
});

// A child's turn is journalled like any the daemon starts, so a container recreate resumes it while its parent waits.
describe("a child's turn across a container recreate", () => {
    it("is held in the turn journal while it runs, and marked a journalled run for the invariant", async () => {
        const gate = Promise.withResolvers<void>();
        const body = async function* (): AsyncGenerator<AgentEvent> {
            await gate.promise;
            yield { kind: "done" };
        };
        const result = await spawnChild(drivenBy(spawnServices({}, [], actors), body), parent, {
            prompt: "go",
            provider: "claude",
            model: "claude-sonnet-4-6",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        const run = await (async () => {
            for (let attempt = 0; attempt < 400; attempt += 1) {
                const live = turnRunOf(actors, result.id);
                if (live !== undefined) {
                    return live;
                }
                await new Promise((resolve) => setTimeout(resolve, 5));
            }
            return undefined;
        })();
        expect(run?.journalled).toBe(true);
        expect(actors.state(result.id)?.journal?.entry).toMatchObject({ kind: "turn", turn: { conversationId: result.id, prompt: "go" } });
        gate.resolve();
        await settled(result.id);
    });
});

describe("what a parent reads of a child's report", () => {
    it("keeps the whole closing message for the wait that hands it over, past what the row's summary holds", async () => {
        const long = `${"Found-it;".repeat(700)}THE-END`;
        const result = await spawnChild(
            drivenBy(spawnServices({}, [], actors), fakeTurn([], [{ kind: "delta", text: long }, { kind: "text_end" }, { kind: "done" }])),
            parent,
            { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" },
        );
        if (!result.ok) {
            throw new Error(result.message);
        }
        await settled(result.id);
        expect(listSubagentSessions(actors).find((session) => session.id === result.id)?.summary?.length).toBe(500);
        expect(childReportOf(actors, result.id)).toBe(long.trim());
    });

    it("keeps the spawn's description on a follow-up, and shows what the follow-up asked beside it", async () => {
        const gate = Promise.withResolvers<void>();
        const body = async function* (input: AgentTurn): AsyncGenerator<AgentEvent> {
            if (input.prompt === "Now the lexer too.") {
                await gate.promise;
            }
            yield { kind: "done" };
        };
        const services = drivenBy(spawnServices({}, [], actors), body);
        const result = await spawnChild(services, parent, {
            prompt: "port it",
            description: "Port the parser",
            provider: "claude",
            model: "claude-sonnet-4-6",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await settled(result.id);
        await sendToChild(services, parent, result.id, "Now the lexer too.");
        expect(listSubagentSessions(actors).find((session) => session.id === result.id)).toMatchObject({
            status: "running",
            description: "Port the parser",
            summary: "Follow-up: Now the lexer too.",
        });
        gate.resolve();
        await settled(result.id);
    });
});

// 2026-10-17: three children went onto a Cursor nothing had proven that day, and all three were refused.
// 2026-10-20: ten Opus children went onto the one Claude account reading most room and stopped together when its
// five-hour window ran out. Each start now asks the fan-out planner (agent/run/spend/budget-planner.ts), which places it on an
// account or holds it as pending.
describe("the fan-out budget", () => {
    const S = Math.floor(Date.now() / 1000);
    const nearlySpent = (account: string) => ({
        groups: allowanceGroups([
            { group: { id: PLAN_GROUP, gates: "all" }, periodSeconds: 18_000, utilization: 92, resetsAt: S + 4 * 3_600, rounded: true },
            { group: { id: PLAN_GROUP, gates: "all" }, periodSeconds: 604_800, utilization: 40, resetsAt: S + 72 * 3_600, rounded: true },
        ]),
        measuredAt: Date.now(),
        account,
    });
    const budgeted = (body: TurnStarter["stream"], spent = () => false): Services =>
        drivenBy(
            unstubbed<Services>("services", {
                ...spawnServices({}, [], actors),
                claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", {
                    // SAFETY: the serviceability facts read only each account's id and label off the store's rows.
                    list: async () =>
                        [
                            { id: "radarsu", label: "radarsu@example.com" },
                            { id: "artur", label: "artur@example.com" },
                        ] as Awaited<ReturnType<Services["claudeStore"]["list"]>>,
                }),
                claudeSeats: unstubbed<Services["claudeSeats"]>("claudeSeats", { read: async () => ({}) }),
                accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", {
                    read: async () => ({ radarsu: nearlySpent("radarsu"), artur: nearlySpent("artur") }),
                }),
                // SAFETY: no routed provider holds an account here; every key the listing reads is an empty list.
                cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", {
                    accounts: async () => ({ codex: [], kimi: [], gemini: [], grok: [] }) as Awaited<ReturnType<Services["cliProxy"]["accounts"]>>,
                }),
                providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", {
                    onFile: async () => spent() ? { claude: ["radarsu", "artur"].map((account) => claudeLimitRefusal({ account, at: Date.now(), resetsAt: S + 3600 })) } : {},
                }),
                runOuts: { read: async () => ({}), record: async () => {} },
                burnRates: {
                    ready: async () => {},
                    tokensPerPoint: () => undefined,
                    modelPace: () => undefined,
                    reading: async () => {},
                    turnEnded: async () => {},
                },
                // Each claim asks for readings no older than a few minutes first; the ones above are current.
                headroom: unstubbed<Services["headroom"]>("headroom", { refresh: async () => {} }),
            }),
            body,
        );
    const opus = { provider: "claude", model: "claude-opus-5-5" } as const;

    it("starts the first child placed on an account even short, holds the next, and starts it once the first ends", async () => {
        const turns: TurnInput[] = [];
        const gate = Promise.withResolvers<void>();
        const services = budgeted(async function* (input: TurnInput): AsyncGenerator<AgentEvent> {
            turns.push(input);
            if (turns.length === 1) {
                await gate.promise;
            }
            yield { kind: "delta", text: "On it." };
            yield { kind: "done" };
        });
        // The parent's own turn answered on the lane, so no canary stands in the way: only the budget does.
        FAN_OUT.served(opus);
        const first = await spawnChild(services, parent, { prompt: "architect 1", ...opus });
        const second = await spawnChild(services, parent, { prompt: "architect 2", ...opus });
        // Nothing learned what a point of either account costs, so the first one also measures radarsu for the rest.
        expect(first.ok ? first.note : undefined).toContain(
            "It goes first: nothing here has measured what a child costs of radarsu@example.com's allowance yet",
        );
        expect(first).toMatchObject({ ok: true, note: expect.stringContaining("although no account carries it") });
        expect(second).toMatchObject({ ok: true, held: true, note: expect.stringContaining("it waits for room") });
        if (!first.ok || !second.ok) {
            throw new Error("not spawned");
        }
        expect(turns.map((turn) => turn.account)).toEqual(["radarsu"]);
        gate.resolve();
        await settled(first.id);
        await settled(second.id);
        expect(turns.map((turn) => turn.prompt)).toEqual(["architect 1", "architect 2"]);
        expect(turns[1]?.account).toEqual(expect.any(String));
    });

    it("tells a start behind another in the line its place and what the first waits for now, once the first is asked again", async () => {
        const gate = Promise.withResolvers<void>();
        const services = budgeted(async function* (): AsyncGenerator<AgentEvent> {
            await gate.promise;
            yield { kind: "delta", text: "On it." };
            yield { kind: "done" };
        });
        FAN_OUT.served(opus);
        const spawned = [await spawnChild(services, parent, { prompt: "one", ...opus }), await spawnChild(services, parent, { prompt: "two", ...opus }), await spawnChild(services, parent, { prompt: "three", ...opus })];
        const ids = spawned.map((child) => (child.ok ? child.id : ""));
        const said = (id: string | undefined): string | undefined => listSubagentSessions(actors).find((row) => row.id === id)?.summary;
        expect(said(ids[2])).not.toContain("ahead of it in line");
        FAN_OUT.reconsider("claude");
        await waitFor(() => expect(said(ids[2])).toContain("Held: 1 start is ahead of it in line, and the first waits: it waits for room"), SETTLES);
        expect(said(ids[1])).toStartWith("Held: it waits for room");
        gate.resolve();
        for (const id of ids) {
            await settled(id);
        }
    });

    it("keeps a queued assignment and its dependent under their original IDs across an allowance reset", async () => {
        const turns: string[] = [];
        const gate = Promise.withResolvers<void>();
        let spent = false;
        const services = budgeted(async function* (input: TurnInput): AsyncGenerator<AgentEvent> {
            turns.push(input.prompt);
            if (turns.length === 1) {
                await gate.promise;
            }
            yield { kind: "delta", text: "On it." };
            yield { kind: "done" };
        }, () => spent);
        FAN_OUT.served(opus);
        const first = await spawnChild(services, parent, { prompt: "first", ...opus });
        const second = await spawnChild(services, parent, { prompt: "second", ...opus });
        if (!first.ok || !second.ok) {
            throw new Error("not spawned");
        }
        const review = await spawnChild(services, parent, { prompt: "review", ...opus, after: [second.id] });
        if (!review.ok) {
            throw new Error("review not spawned");
        }
        spent = true;
        gate.resolve();
        await settled(first.id);
        await waitFor(() => expect(listSubagentSessions(actors).find((row) => row.id === second.id)?.summary).toContain("retry after"), SETTLES);
        expect(actors.holdings(CHILDREN).get(second.id)?.startHold?.kind).toBe("lane");
        expect(actors.holdings(CHILDREN).get(review.id)?.startHold?.kind).toBe("after");
        expect(turns).toEqual(["first"]);
        spent = false;
        FAN_OUT.reconsider("claude");
        await settled(second.id);
        await settled(review.id);
        expect(turns).toEqual(["first", "second", "review"]);
    });

    it("gives memory back and keeps the original seat when the window runs out during a memory wait", async () => {
        const turns: TurnInput[] = [];
        let spent = false;
        const driven = budgeted(fakeTurn(turns), () => spent);
        const released: string[] = [];
        let admissions = 0;
        const services = unstubbed<Services>("services", {
            ...driven,
            resources: {
                ...driven.resources,
                admit: async (request) => {
                    if (request.forTurn && ++admissions === 1) {
                        spent = true;
                        return { verdict: "run", waitedMs: 20 * 60_000 };
                    }
                    return driven.resources.admit(request);
                },
                release: (id) => {
                    released.push(id);
                    driven.resources.release(id);
                },
            },
        });
        const child = await spawnChild(services, parent, { prompt: "original brief", ...opus });
        if (!child.ok) {
            throw new Error(child.message);
        }
        await waitFor(() => expect(actors.holdings(CHILDREN).get(child.id)?.startHold?.kind).toBe("lane"), SETTLES);
        expect(released).toContain(child.id);
        expect(turns).toEqual([]);
        expect(actors.holdings(SEATS).get(parent.conversationId)).toEqual({ live: 1, total: 1 });
        spent = false;
        FAN_OUT.reconsider("claude");
        await settled(child.id);
        expect(turns.map((turn) => turn.prompt)).toEqual(["original brief"]);
        expect(actors.holdings(SEATS).get(parent.conversationId)).toEqual({ live: 0, total: 1 });
    });

    // 2026-12-14: a parent moved four children off a spent Gemini onto Kimi in five seconds, and a move never asked the
    // budget, so all four went at once onto a window nothing had measured. A move it would hold is refused, left in place.
    it("refuses to move a child onto a provider whose accounts cannot carry it, and leaves it where it was", async () => {
        const turns: TurnInput[] = [];
        const gate = Promise.withResolvers<void>();
        const services = budgeted(async function* (input: TurnInput): AsyncGenerator<AgentEvent> {
            turns.push(input);
            if (turns.length === 1) {
                await gate.promise;
            }
            yield { kind: "delta", text: "On it." };
            yield { kind: "done" };
        });
        FAN_OUT.served(opus);
        const first = await spawnChild(services, parent, { prompt: "architect 1", ...opus });
        const elsewhere = await spawnChild(services, parent, { prompt: "ws3", provider: "cursor", model: "composer-2.5" });
        if (!first.ok || !elsewhere.ok) {
            throw new Error("not spawned");
        }
        await settled(elsewhere.id);
        const moved = await sendToChild(services, parent, elsewhere.id, "Carry on.", opus);
        expect(moved).toMatchObject({
            ok: false,
            message: expect.stringContaining(
                "Not moved, and nothing spent on it: it stays on cursor/composer-2.5. No claude account carries one more claude-opus-5-5 child",
            ),
        });
        gate.resolve();
        await settled(first.id);
        expect(turns.map((turn) => turn.prompt)).toEqual(["architect 1", "ws3"]);
    });
});

describe("the fan-out governor", () => {
    const refusing = (turns: TurnInput[]): TurnStarter["stream"] =>
        async function* refused(input: TurnInput) {
            turns.push(input);
            yield { kind: "error", code: "account-not-entitled", message: "[role_forbidden] Cloud Agent is not available for non-billable admins." };
            yield { kind: "done" };
        };
    const opus = { provider: "cursor", model: "claude-opus-5-5" } as const;

    it("starts one child on a lane nothing has proven, and the rest once it is answered", async () => {
        const turns: TurnInput[] = [];
        const gate = Promise.withResolvers<void>();
        // The canary answers only once the second spawn has been admitted, so the lane is still unproven when it asks.
        const answeringLater = async function* (input: TurnInput): AsyncGenerator<AgentEvent> {
            turns.push(input);
            await gate.promise;
            yield { kind: "delta", text: "On it." };
            yield { kind: "done" };
        };
        const services = drivenBy(spawnServices({}, [], actors), answeringLater);
        const first = await spawnChild(services, parent, { prompt: "ws1", ...opus });
        const second = await spawnChild(services, parent, { prompt: "ws2", ...opus });
        expect(first).toMatchObject({ ok: true });
        expect(second).toMatchObject({ ok: true, held: true, note: expect.stringContaining("Held before it starts") });
        if (!first.ok || !second.ok) {
            throw new Error("not started");
        }
        gate.resolve();
        await settled(first.id);
        await settled(second.id);
        expect(turns.map((turn) => turn.prompt)).toEqual(["ws1", "ws2"]);
    });

    // 2026-12-01, ADEMark C1: a lead's children on its own model waited behind a canary, although its own turn had just
    // been answered on that model to ask for them. The lane a parent's live turn runs on proves itself.
    it("starts every child a live parent spawns on its own lane at once, with no canary", async () => {
        const turns: TurnInput[] = [];
        const gate = Promise.withResolvers<void>();
        const answeringLater = async function* (input: TurnInput): AsyncGenerator<AgentEvent> {
            turns.push(input);
            await gate.promise;
            yield { kind: "delta", text: "On it." };
            yield { kind: "done" };
        };
        const services = drivenBy(spawnServices({}, [], actors), answeringLater);
        actors
            .holdings(RUNS)
            .hold(
                parent.conversationId,
                parent.conversationId,
                unstubbed<LiveRun>("run", { done: false, expired: () => false, push: () => undefined, note: () => undefined }),
            );
        try {
            const lead = { ...parent, lane: { provider: "cursor", model: "opus" } };
            const first = await spawnChild(services, lead, { prompt: "ws1", ...opus });
            const second = await spawnChild(services, lead, { prompt: "ws2", ...opus });
            expect([first, second]).toEqual([expect.objectContaining({ ok: true }), expect.objectContaining({ ok: true })]);
            expect(second).not.toHaveProperty("held");
            // Both started before either answered: neither waited on the other as a canary.
            await waitFor(() => expect(turns).toHaveLength(2), SETTLES);
        } finally {
            gate.resolve();
            actors.holdings(RUNS).drop(parent.conversationId);
        }
        expect(turns.map((turn) => turn.prompt).toSorted()).toEqual(["ws1", "ws2"]);
    });

    it("tells the next spawn on the provider what its sibling was just refused with", async () => {
        const turns: TurnInput[] = [];
        const services = drivenBy(spawnServices({}, [], actors), refusing(turns));
        const first = await spawnChild(services, parent, { prompt: "ws1", ...opus });
        if (!first.ok) {
            throw new Error(first.message);
        }
        await settled(first.id);
        const next = await spawnChild(services, parent, { prompt: "ws2", ...opus });
        expect(next).toMatchObject({ ok: true, note: expect.stringContaining("[role_forbidden]") });
    });

    it("lets a parent cancel a child it holds, which then never starts", async () => {
        const turns: TurnInput[] = [];
        const gate = Promise.withResolvers<void>();
        const slow = async function* (input: TurnInput): AsyncGenerator<AgentEvent> {
            turns.push(input);
            await gate.promise;
            yield { kind: "done" };
        };
        const services = drivenBy(spawnServices({}, [], actors), slow);
        await spawnChild(services, parent, { prompt: "ws1", ...opus });
        const held = await spawnChild(services, parent, { prompt: "ws2", ...opus });
        if (!held.ok) {
            throw new Error(held.message);
        }
        await expect(cancelChild(services, parent, held.id)).resolves.toMatchObject({ ok: true });
        gate.resolve();
        await settled(held.id);
        expect(turns.map((turn) => turn.prompt)).toEqual(["ws1"]);
    });

    // A cancel landing after the governor took the child off its lane, while it re-asks the records, was refused as
    // "waiting on the owner's card" and the child started anyway.
    it("keeps a cancel that lands while a held child is being started, which then never starts", async () => {
        const turns: TurnInput[] = [];
        const answer = Promise.withResolvers<void>();
        const gate = Promise.withResolvers<void>();
        const rechecked = Promise.withResolvers<void>();
        let rechecking = false;
        const stream = async function* (input: TurnInput): AsyncGenerator<AgentEvent> {
            turns.push(input);
            if (input.prompt === "ws1") {
                await answer.promise;
                yield { kind: "delta", text: "On it." };
            }
            yield { kind: "done" };
        };
        // The held start's own re-check of the records (the provider's accounts, read for the one verdict), parked until
        // the cancel is in.
        const base = spawnServices({}, [], actors);
        const providerAccounts: Services["providerAccounts"] = async (provider) => {
            if (rechecking && provider === "cursor") {
                rechecked.resolve();
                await gate.promise;
            }
            return base.providerAccounts(provider);
        };
        const services = drivenBy(unstubbed<Services>("services", { ...base, providerAccounts }), stream);
        const first = await spawnChild(services, parent, { prompt: "ws1", ...opus });
        const held = await spawnChild(services, parent, { prompt: "ws2", ...opus });
        if (!first.ok || !held.ok) {
            throw new Error("not spawned");
        }
        expect(held).toMatchObject({ held: true });
        rechecking = true;
        answer.resolve();
        await rechecked.promise;
        await expect(cancelChild(services, parent, held.id)).resolves.toMatchObject({ ok: true, note: expect.stringContaining("will not start") });
        gate.resolve();
        await settled(held.id);
        await settled(first.id);
        expect(listSubagentSessions(actors).find((session) => session.id === held.id)).toMatchObject({ status: "killed" });
        expect(turns.map((turn) => turn.prompt)).toEqual(["ws1"]);
    });
});

// 2026-10-17: a parent whose children were refused on four providers rescued their work by hand, re-spawning twelve
// of them, because `send` could only continue a child where it was.
describe("moving a child to another provider", () => {
    it("runs its next turn there, in a fresh session, and says so", async () => {
        const turns: TurnInput[] = [];
        const services = drivenBy(
            spawnServices({}, [], actors),
            fakeTurn(turns, [{ kind: "session", sessionId: "cursor-session" }, { kind: "done" }]),
        );
        const started = await spawnChild(services, parent, { prompt: "ws3", provider: "cursor", model: "composer-2.5" });
        if (!started.ok) {
            throw new Error(started.message);
        }
        await settled(started.id);
        const moved = await sendToChild(services, parent, started.id, "Carry on.", { provider: "claude", model: "claude-sonnet-4-6" });
        expect(moved).toMatchObject({ ok: true, note: expect.stringContaining("Moved from cursor/composer-2.5 to claude/claude-sonnet-4-6") });
        await settled(started.id);
        expect(turns[1]).toMatchObject({ prompt: "Carry on.", agent: "claude", model: "claude-sonnet-4-6" });
        // The session belonged to the provider it was minted on.
        expect(turns[1]?.sessionId).toBeUndefined();
    });

    // Left half-moved by a refused admission, the child's next plain send ran on the new provider, its session forgotten.
    it("stays where it was, its session kept, when the moved turn cannot start", async () => {
        const turns: TurnInput[] = [];
        const over: SpawnOverrides = { subagentsPerTurn: 1 };
        const fleet = memoryFleet();
        await fleet.agents.init();
        const services = fleetServices(fleet, over, conversationTurn(fleet, (input) => fakeTurn(turns, [{ kind: "session", sessionId: "cursor-session" }, { kind: "done" }])(input, undefined)));
        const started = await spawnChild(services, parent, { prompt: "ws3", provider: "cursor", model: "composer-2.5" });
        if (!started.ok) {
            throw new Error(started.message);
        }
        await finishedIn(fleet, started.id);
        expect(await sendToChild(services, parent, started.id, "Carry on.", { provider: "claude", model: "claude-sonnet-4-6" })).toMatchObject({
            ok: false,
            message: expect.stringContaining("lifetime budget"),
        });
        over.subagentsPerTurn = 5;
        expect(await sendToChild(services, parent, started.id, "Carry on.")).toMatchObject({ ok: true });
        await finishedIn(fleet, started.id);
        expect(turns[1]).toMatchObject({ prompt: "Carry on.", agent: "cursor", model: "composer-2.5", sessionId: "cursor-session" });
    });

    it("is refused mid-turn, since a turn stays where it runs", async () => {
        const gate = Promise.withResolvers<void>();
        const slow = async function* (input: TurnInput): AsyncGenerator<AgentEvent> {
            void input;
            yield { kind: "delta", text: "working" };
            await gate.promise;
            yield { kind: "done" };
        };
        const services = drivenBy(spawnServices({}, [], actors), slow);
        const started = await spawnChild(services, parent, { prompt: "ws3", provider: "cursor", model: "composer-2.5" });
        if (!started.ok) {
            throw new Error(started.message);
        }
        expect(await sendToChild(services, parent, started.id, "Carry on.", { provider: "claude", model: "claude-sonnet-4-6" })).toMatchObject({
            ok: false,
            message: expect.stringContaining("mid-turn"),
        });
        gate.resolve();
        await settled(started.id);
    });

    it("moves itself onto the next of its fallbacks when its account is refused outright", async () => {
        const turns: TurnInput[] = [];
        const refusedThenWorks = async function* (input: TurnInput): AsyncGenerator<AgentEvent> {
            turns.push(input);
            if (input.agent === "cursor") {
                yield {
                    kind: "error",
                    code: "account-not-entitled",
                    message: "[role_forbidden] Cloud Agent is not available for non-billable admins.",
                };
            } else {
                yield { kind: "delta", text: "Done on claude." };
                yield { kind: "text_end" };
            }
            yield { kind: "done" };
        };
        const services = drivenBy(spawnServices({}, [], actors), refusedThenWorks);
        const started = await spawnChild(services, parent, {
            prompt: "ws4",
            provider: "cursor",
            model: "claude-opus-5-5",
            fallbacks: [{ provider: "claude", model: "claude-sonnet-4-6" }],
        });
        if (!started.ok) {
            throw new Error(started.message);
        }
        await waitFor(() => expect(turns.map((turn) => turn.agent)).toEqual(["cursor", "claude"]), SETTLES);
        expect(turns[1]?.prompt).toContain("[role_forbidden]");
        expect(await settled(started.id)).toMatchObject({ outcome: "finished", matched: { status: "completed" } });
    });

    // The refused turn is over and the next one is not filed yet: a cancel here answered that nothing ran, and the move
    // went ahead.
    it("ends as cancelled when its parent cancels it while it is moving, and its next turn never starts", async () => {
        const turns: TurnInput[] = [];
        const moving = Promise.withResolvers<void>();
        const gate = Promise.withResolvers<void>();
        const refused = async function* (input: TurnInput): AsyncGenerator<AgentEvent> {
            turns.push(input);
            yield { kind: "error", code: "account-not-entitled", message: "[role_forbidden] Not for this account." };
            yield { kind: "done" };
        };
        const base = spawnServices({}, [], actors);
        const services = drivenBy(
            unstubbed<Services>("services", {
                ...base,
                sandboxSettings: unstubbed<Services["sandboxSettings"]>("settings", {
                    get: async () => {
                        // The move takes its seat by these; the spawn took its own before the refusal.
                        if (turns.length > 0) {
                            moving.resolve();
                            await gate.promise;
                        }
                        return base.sandboxSettings.get();
                    },
                }),
            }),
            refused,
        );
        const started = await spawnChild(services, parent, {
            prompt: "ws5",
            provider: "cursor",
            model: "claude-opus-5-5",
            fallbacks: [{ provider: "claude", model: "claude-sonnet-4-6" }],
        });
        if (!started.ok) {
            throw new Error(started.message);
        }
        await moving.promise;
        expect(await cancelChild(services, parent, started.id)).toMatchObject({ ok: true });
        gate.resolve();
        expect(await settled(started.id)).toMatchObject({ outcome: "finished", matched: { status: "killed", error: "Stopped: its parent cancelled it." } });
        expect(turns.map((turn) => turn.agent)).toEqual(["cursor"]);
    });
});

// 2026-10-18: a parent's supervision of its children lived in this process's memory, so after a restart `send`, `answer`
// and `cancel` answered "No such child" and a parked wait answered unknown-target while the child worked on.
describe("a child across a daemon restart", () => {
    const told: string[] = [];
    beforeEach(() => {
        told.length = 0;
    });
    // The daemon over a history volume of the test's own, whose registry names the parent and every `sub-` child of it,
    // and whose parent has a live turn to hear news in.
    const restartable = async (
        body: TurnStarter["stream"],
        over: SpawnOverrides = {},
    ): Promise<{ readonly services: Services; readonly root: string }> => {
        const root = await mkdtemp(join(tmpdir(), "spawned-children-"));
        const driven = drivenBy(spawnServices(over, [], actors), body);
        const services = unstubbed<Services>("services", {
            ...driven,
            config: unstubbed<Services["config"]>("config", { historyRoot: root }),
            conversations: { ...driven.conversations, running: (id: string) => id === parent.conversationId || driven.conversations.running(id) },
            agents: unstubbed<Services["agents"]>("agents", {
                entry: (id: string) => {
                    if (id === parent.conversationId) {
                        return conversationEntry({ id });
                    }
                    return id.startsWith("sub-") ? conversationEntry({ id, identity: { startedBy: childActor(parent.conversationId) } }) : undefined;
                },
            }),
            turns: {
                ...driven.turns,
                say: async (said) => {
                    told.push(said.turn.prompt);
                    return { delivered: "steered", run: "run-parent" };
                },
            },
        });
        return { services, root };
    };
    // What a restart leaves of this process's memory: nothing.
    const restart = async (root: string): Promise<void> => {
        await spawnedChildren(root, { warn: () => {} }).list();
        resetSubagents(actors);
        resetChildrenForTest(actors);
    };

    it("is reachable again: its ending answers a wait naming it, counts as handed over to a wait on any, and a send continues it", async () => {
        const turns: TurnInput[] = [];
        const { services, root } = await restartable(fakeTurn(turns, [{ kind: "delta", text: "Ported." }, { kind: "text_end" }, { kind: "done" }]));
        const result = await spawnChild(services, parent, {
            prompt: "Port the parser",
            description: "Port the parser",
            provider: "claude",
            model: "claude-sonnet-4-6",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await settled(result.id);
        await restart(root);
        expect(await sendToChild(services, parent, result.id, "also the lexer")).toEqual({
            ok: false,
            message: "No such child of this conversation. `list` shows yours.",
        });

        const [restoring, cut] = await readKinds(services, [spawnedChildrenInFlight, cutChildrenInFlight]);
        expect(cut?.count).toBe(0);
        await restoring?.recover(RESUMES);

        expect(await waitForSubagent(actors, parent.conversationId, { until: ["finished"], timeoutMs: 100 })).toMatchObject({
            outcome: "unknown-target",
        });
        expect(await settled(result.id)).toMatchObject({
            outcome: "finished",
            matched: { id: result.id, status: "completed", summary: "Ported.", description: "Port the parser" },
        });
        expect(childReportOf(actors, result.id)).toBe("Ported.");
        expect(await sendToChild(services, parent, result.id, "also the lexer")).toEqual({
            ok: true,
            note: "Sent: the child runs a follow-up turn, once there is memory for it. Supervise it with wait.",
        });
        await waitFor(() => expect(turns.map((turn) => turn.prompt)).toEqual(["Port the parser", "also the lexer"]), SETTLES);
        expect(turns[1]).toMatchObject({ conversationId: result.id, agent: "claude", model: "claude-sonnet-4-6", isolated: true, unattended: true });
    });

    it("whose turn the restart cut and nothing resumed stays stopped, said on its row and to its parent", async () => {
        const { services, root } = await restartable(doneAtOnce);
        spawnedChildren(root, { warn: () => {} }).write("sub-cut", {
            parent: parent.conversationId,
            spec: { prompt: "Port the parser", description: "Port the parser", provider: "claude", model: "claude-sonnet-4-6" },
            depth: 1,
            cwd: "",
            opened: true,
            startedAt: 1_000,
            state: "running",
            turns: 1,
            at: 2_000,
        });
        await restart(root);

        const [restoring, cut] = await readKinds(services, [spawnedChildrenInFlight, cutChildrenInFlight]);
        expect(cut?.count).toBe(1);
        await restoring?.recover(RESUMES);
        expect(listSubagentSessions(actors).find((session) => session.id === "sub-cut")).toMatchObject({
            status: "pending",
            summary: "The sandbox restarted during its turn: waiting to see whether the turn resumes.",
        });

        await cut?.recover(RESUMES);

        expect(listSubagentSessions(actors).find((session) => session.id === "sub-cut")).toMatchObject({ status: "failed", error: RESTART_CUT });
        expect(told).toEqual([`Your subagent \`sub-cut\` ("Port the parser") stays stopped: ${RESTART_CUT}`]);
        const [onFile] = await spawnedChildren(root, { warn: () => {} }).list();
        expect(onFile).toMatchObject({ id: "sub-cut", state: "settled", ending: { status: "failed", error: RESTART_CUT } });
    });

    // sub-pillow-27hp's case across an update of the sandbox: what says its brief was never read is on its file, so the
    // message its parent sends after the restart still opens on it.
    it("refused for room before its first turn still opens on its brief when sent on after a restart", async () => {
        const turns: TurnInput[] = [];
        const { services: running, root } = await restartable(fakeTurn(turns));
        let admissions = 0;
        const services = unstubbed<Services>("services", {
            ...running,
            resources: {
                ...running.resources,
                admit: (request) =>
                    request.forTurn === true && (admissions += 1) === 1
                        ? Promise.resolve({ verdict: "refuse" as const, message: "The machine is short of memory", waitedMs: ROOM_CEILING_MS })
                        : running.resources.admit(request),
            },
        });
        const result = await spawnChild(services, parent, {
            prompt: "Port the parser",
            description: "Port the parser",
            provider: "claude",
            model: "claude-sonnet-4-6",
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await settled(result.id);
        await restart(root);
        const [restoring] = await readKinds(services, [spawnedChildrenInFlight]);
        await restoring?.recover(RESUMES);

        await sendToChild(
            services,
            parent,
            result.id,
            "There is room on the machine now: please carry out the task you were given when you were spawned.",
        );
        await waitFor(() => expect(turns).toHaveLength(1), SETTLES);
        expect(turns[0]?.prompt).toBe(
            withBrief(
                { spec: { prompt: "Port the parser" } },
                "There is room on the machine now: please carry out the task you were given when you were spawned.",
            ),
        );
    });

    // A child waiting for room when the restart came had read nothing and spent nothing: it starts again by itself, from
    // its task, rather than staying stopped until its parent sends it "carry on" (child-restore.ts).
    it("whose brief no model had read when the restart cut it starts again by itself, from its task", async () => {
        const turns: TurnInput[] = [];
        const { services, root } = await restartable(fakeTurn(turns, [{ kind: "delta", text: "Ported." }, { kind: "text_end" }, { kind: "done" }]));
        spawnedChildren(root, { warn: () => {} }).write("sub-unread", {
            parent: parent.conversationId,
            spec: { prompt: "Port the parser", description: "Port the parser", provider: "claude", model: "claude-sonnet-4-6" },
            depth: 1,
            cwd: "",
            opened: false,
            startedAt: 1_000,
            state: "running",
            turns: 1,
            briefRead: false,
            at: 2_000,
        });
        await restart(root);

        const [restoring, cut] = await readKinds(services, [spawnedChildrenInFlight, cutChildrenInFlight]);
        await restoring?.recover(RESUMES);
        await cut?.recover(RESUMES);

        expect(await settled("sub-unread")).toMatchObject({ outcome: "finished", matched: { status: "completed", summary: "Ported." } });
        expect(turns.map((turn) => turn.prompt)).toEqual(["Port the parser"]);
        expect(told).toEqual([
            'Your subagent `sub-unread` ("Port the parser") had not started when the sandbox restarted, so it starts again by itself, from its task: its report reaches you when it ends.',
        ]);
        const [onFile] = await spawnedChildren(root, { warn: () => {} }).list();
        expect(onFile).toMatchObject({ id: "sub-unread", state: "settled", briefRead: true });
    });

    // 2026-11-07: a Continue booked for a reopen made glad-falcon-puep's record unreadable to 1.403.1, which left it off
    // the roster; its boot read the parent as gone, struck its four subagents off for good, and the build that read the
    // record again found none of them its own.
    it("whose parent's record this build cannot read stays on file unrestored, and comes back with the build that reads it", async () => {
        const { services, root } = await restartable(doneAtOnce);
        spawnedChildren(root, { warn: () => {} }).write("sub-kept", {
            parent: parent.conversationId,
            spec: { prompt: "Port the parser", description: "Port the parser", provider: "claude", model: "claude-sonnet-4-6" },
            depth: 1,
            cwd: "",
            opened: false,
            startedAt: 1_000,
            state: "running",
            turns: 1,
            at: 2_000,
        });
        await restart(root);
        const warned: string[] = [];
        const unreadableParent = unstubbed<Services>("services", {
            ...services,
            agents: unstubbed<Services["agents"]>("agents", {
                entry: (id: string) =>
                    id === "sub-kept" ? conversationEntry({ id, identity: { startedBy: childActor(parent.conversationId) } }) : undefined,
            }),
            conversationUnits: unstubbed<Services["conversationUnits"]>("conversationUnits", {
                owners: { has: (id: string) => id === parent.conversationId, any: () => true, recreated: false },
            }),
            logger: unstubbed<Services["logger"]>("logger", {
                info: () => {},
                warn: (...said: unknown[]) => {
                    warned.push(String(said[1]));
                },
            }),
        });

        const [restoring] = await readKinds(unreadableParent, [spawnedChildrenInFlight, cutChildrenInFlight]);
        await restoring?.recover(RESUMES);

        expect(listSubagentSessions(actors).find((session) => session.id === "sub-kept")).toBeUndefined();
        expect(warned).toEqual(["subagents: a spawned child left on file unrestored, for the build that reads its conversations again"]);
        expect(await spawnedChildren(root, { warn: () => {} }).list()).toMatchObject([
            { id: "sub-kept", parent: parent.conversationId, state: "running" },
        ]);

        await restart(root);
        const [again] = await readKinds(services, [spawnedChildrenInFlight, cutChildrenInFlight]);
        await again?.recover(RESUMES);
        expect(listSubagentSessions(actors).find((session) => session.id === "sub-kept")).toMatchObject({
            status: "pending",
            summary: "The sandbox restarted during its turn: waiting to see whether the turn resumes.",
        });
    });

    // A paused child as its file holds it: its turn ended on a spent allowance the sandbox books a re-run past.
    const pausedOnFile = (root: string): void =>
        spawnedChildren(root, { warn: () => {} }).write("sub-paused", {
            parent: parent.conversationId,
            spec: { prompt: "Port the parser", description: "Port the parser", provider: "claude", model: "claude-sonnet-4-6" },
            depth: 1,
            cwd: "",
            opened: false,
            startedAt: 1_000,
            state: "paused",
            pausedOn: "You've hit your usage limit.",
            turns: 1,
            at: 2_000,
        });
    const rowOf = (id: string) => listSubagentSessions(actors).find((session) => session.id === id);

    // 2026-10-20: a second ledger of pauses told the parent "a restart drops that booking" while the re-run's hold had
    // come back with the restart, and nothing watched the restored pause, so a re-run dropped later left the parent's
    // wait on a paused child for good.
    it("paused with its re-run booked again is paused on the same watch: its parent hears nothing until the re-run is dropped, then once", async () => {
        const { services, root } = await restartable(doneAtOnce);
        pausedOnFile(root);
        await restart(root);
        const [restoring, cut] = await readKinds(services, [spawnedChildrenInFlight, cutChildrenInFlight]);
        await restoring?.recover(RESUMES);
        // Its file still says paused while the boot has not looked yet.
        expect((await ledgerOf(services).list()).map((entry) => entry.state)).toEqual(["paused"]);
        // The re-run it booked comes back with its conversation's entry, before any kind runs (limit-hold.ts).
        const reopensAt = Math.ceil(Date.now() / 60_000) * 60 + 2 * 60 * 60;
        await actors.send("sub-paused", {
            kind: "turn-held",
            held: { input: { conversationId: "sub-paused", prompt: "Port the parser" }, reason: "limit", ran: true, reopensAt },
        }).settled;

        await cut?.recover(RESUMES);

        expect(rowOf("sub-paused")).toMatchObject({ status: "paused" });
        expect(told).toEqual([]);
        expect((await ledgerOf(services).list()).map((entry) => entry.state)).toEqual(["paused"]);
        actors.send("sub-paused", { kind: "resume-dropped" });
        expect(await waitForSubagent(actors, parent.conversationId, { target: "sub-paused", until: ["finished"], timeoutMs: 10_000 })).toMatchObject({
            matched: { status: "failed" },
        });
        expect(told).toHaveLength(1);
        expect(told[0]).toStartWith('Your subagent `sub-paused` ("Port the parser") stays stopped: You\'ve hit your usage limit.');
    });

    it("paused with no re-run back stays stopped, said once on its row and to its parent with what stopped it", async () => {
        const { services, root } = await restartable(doneAtOnce);
        pausedOnFile(root);
        await restart(root);

        await recoverKinds(services, [spawnedChildrenInFlight, cutChildrenInFlight]);

        const error =
            "You've hit your usage limit. The sandbox restarted before the re-run it had booked, so it is not coming back by itself: send it a message to carry on, or cancel it.";
        expect(rowOf("sub-paused")).toMatchObject({ status: "failed", error });
        expect(told).toEqual([`Your subagent \`sub-paused\` ("Port the parser") stays stopped: ${error}`]);
        expect(await ledgerOf(services).list()).toMatchObject([{ id: "sub-paused", state: "settled", ending: { status: "failed", error } }]);
    });

    it("whose cut turn came back is followed to its end, and its report reaches the parent's wait", async () => {
        const gate = Promise.withResolvers<void>();
        const body = async function* (): AsyncGenerator<AgentEvent> {
            await gate.promise;
            yield { kind: "delta", text: "Ported after the restart." };
            yield { kind: "text_end" };
            yield { kind: "done" };
        };
        const { services, root } = await restartable(body);
        spawnedChildren(root, { warn: () => {} }).write("sub-resumed", {
            parent: parent.conversationId,
            spec: { prompt: "Port the parser", provider: "claude", model: "claude-sonnet-4-6" },
            depth: 1,
            cwd: "",
            opened: false,
            startedAt: 1_000,
            state: "running",
            turns: 1,
            at: 2_000,
        });
        await restart(root);
        const [restoring, cut] = await readKinds(services, [spawnedChildrenInFlight, cutChildrenInFlight]);
        await restoring?.recover(RESUMES);
        // The turn journal resumes it, as the boot does once the records are back.
        expect(services.turns.run({ conversationId: "sub-resumed", prompt: "Port the parser" })).not.toBe("busy");

        await cut?.recover(RESUMES);

        expect(listSubagentSessions(actors).find((session) => session.id === "sub-resumed")).toMatchObject({ status: "running", summary: "" });
        expect(told).toEqual([]);
        gate.resolve();
        expect(await settled("sub-resumed")).toMatchObject({
            outcome: "finished",
            matched: { status: "completed", summary: "Ported after the restart." },
        });
    });

    it("counts the turns its parent spent before the restart against the lifetime budget", async () => {
        const { services, root } = await restartable(doneAtOnce, { subagentsPerTurn: 3 });
        spawnedChildren(root, { warn: () => {} }).write("sub-spent", {
            parent: parent.conversationId,
            spec: { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" },
            depth: 1,
            cwd: "",
            opened: false,
            startedAt: 1_000,
            state: "settled",
            turns: 3,
            // Settled just now: one that settled a fortnight ago is let go at boot, and its turns with it.
            at: Date.now(),
        });
        await restart(root);
        await recoverKinds(services, [spawnedChildrenInFlight]);

        expect(await spawnChild(services, parent, { prompt: "more", provider: "claude", model: "claude-sonnet-4-6" })).toEqual({
            ok: false,
            message: "This conversation has started 3 child turns, its lifetime budget.",
        });
    });

    it("strikes off a child whose parent was archived", async () => {
        const { services, root } = await restartable(doneAtOnce);
        const archived = unstubbed<Services>("services", {
            ...services,
            agents: unstubbed<Services["agents"]>("agents", {
                entry: (id: string) => (id === parent.conversationId ? conversationEntry({ id, archivedAt: 5 }) : conversationEntry({ id })),
            }),
        });
        spawnedChildren(root, { warn: () => {} }).write("sub-orphan", {
            parent: parent.conversationId,
            spec: { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" },
            depth: 1,
            cwd: "",
            opened: false,
            startedAt: 1_000,
            state: "settled",
            turns: 1,
            at: 2_000,
        });
        await restart(root);

        await recoverKinds(archived, [spawnedChildrenInFlight, cutChildrenInFlight]);

        expect(listSubagentSessions(actors)).toEqual([]);
        expect(await spawnedChildren(root, { warn: () => {} }).list()).toEqual([]);
    });
});

describe("a child spawned with a result schema", () => {
    const VERDICT: ResultSchema = {
        type: "object",
        properties: { verdict: { type: "string", enum: ["real", "false-positive"] }, line: { type: "integer" } },
        required: ["verdict", "line"],
        additionalProperties: false,
    };

    it("is told the contract after its task, and its tool's value is what a wait hands over", async () => {
        const turns: TurnInput[] = [];
        const gate = Promise.withResolvers<void>();
        const body = async function* (input: TurnInput): AsyncGenerator<AgentEvent> {
            turns.push(input);
            await gate.promise;
            yield { kind: "delta", text: "It is real: the bound is off by one." };
            yield { kind: "text_end" };
            yield { kind: "done" };
        };
        const services = drivenBy(spawnServices({}, [], actors), body);
        const result = await spawnChild(services, parent, {
            prompt: "Verify finding 3",
            provider: "claude",
            model: "claude-sonnet-4-6",
            result: { schema: VERDICT },
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await waitFor(() => expect(turns).toHaveLength(1), SETTLES);
        expect(turns[0]?.prompt).toMatch(/^Verify finding 3\n\n---\nYour parent needs a structured result/u);
        const door = childResultDoor(services, result.id);
        expect(door?.take({ verdict: "maybe", line: 3 })).toEqual({ error: 'verdict: Invalid option: expected one of "real"|"false-positive"' });
        expect(door?.take({ verdict: "real", line: 41 })).toEqual({ value: { verdict: "real", line: 41 } });
        gate.resolve();

        await settled(result.id);
        expect(childResultOf(actors, result.id)).toEqual({ value: { verdict: "real", line: 41 } });
    });

    it("that never calls its tool is read for a JSON value at the end of its last message", async () => {
        const services = drivenBy(
            spawnServices({}, [], actors),
            fakeTurn(
                [],
                [{ kind: "delta", text: 'Checked.\n```json\n{"verdict": "false-positive", "line": 7}\n```' }, { kind: "text_end" }, { kind: "done" }],
            ),
        );
        const result = await spawnChild(services, parent, {
            prompt: "Verify finding 4",
            provider: "claude",
            model: "claude-sonnet-4-6",
            result: { schema: VERDICT },
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await settled(result.id);
        expect(childResultOf(actors, result.id)).toEqual({ value: { verdict: "false-positive", line: 7 } });
    });

    it("says why there is no result when it hands back nothing that matches", async () => {
        const services = drivenBy(
            spawnServices({}, [], actors),
            fakeTurn([], [{ kind: "delta", text: "Looks fine to me." }, { kind: "text_end" }, { kind: "done" }]),
        );
        const result = await spawnChild(services, parent, {
            prompt: "Verify finding 5",
            provider: "claude",
            model: "claude-sonnet-4-6",
            result: { schema: VERDICT },
        });
        if (!result.ok) {
            throw new Error(result.message);
        }
        await settled(result.id);
        expect(childResultOf(actors, result.id)).toEqual({
            error: "It ended without calling its result tool, and its last message holds no JSON value.",
        });
    });

    // 2026-12-22, `onion-ekt2`: Gemini handed its finished page in, was told its parent receives it, and was refused for
    // capacity on its closing words; the parent read a failure with no value and went looking for the page by hand.
    it("keeps the value its tool took when the turn fails after it, and reads none off a failed turn's words", async () => {
        const gate = Promise.withResolvers<void>();
        const body = async function* (): AsyncGenerator<AgentEvent> {
            await gate.promise;
            yield { kind: "delta", text: 'Closing.\n```json\n{"verdict": "false-positive", "line": 7}\n```' };
            yield { kind: "text_end" };
            yield { kind: "error", message: "No capacity available for this model" };
        };
        const services = drivenBy(spawnServices({}, [], actors), body);
        const spec = { prompt: "Verify finding 6", provider: "claude", model: "claude-sonnet-4-6", result: { schema: VERDICT } } as const;
        const [handed, silent] = [await spawnChild(services, parent, spec), await spawnChild(services, parent, { ...spec, prompt: "Verify finding 7" })];
        if (!handed.ok || !silent.ok) {
            throw new Error("a child did not start");
        }
        expect(childResultDoor(services, handed.id)?.take({ verdict: "real", line: 41 })).toEqual({ value: { verdict: "real", line: 41 } });
        gate.resolve();

        await settled(handed.id);
        await settled(silent.id);
        expect(listSubagentSessions(actors).map(({ status }) => status)).toEqual(["failed", "failed"]);
        expect(childResultOf(actors, handed.id)).toEqual({ value: { verdict: "real", line: 41 } });
        expect(childTurnResult(actors, handed.id, "Closing.", false)).toEqual({ value: { verdict: "real", line: 41 } });
        expect(childResultOf(actors, silent.id)).toBeUndefined();
    });

    it("is refused before anything starts when the schema reaches past the subset", async () => {
        const turns: TurnInput[] = [];
        const refused = await spawnChild(drivenBy(spawnServices({}, [], actors), fakeTurn(turns)), parent, {
            prompt: "go",
            provider: "claude",
            model: "claude-sonnet-4-6",
            result: { schema: { type: "string", pattern: "^x+$" } },
        });
        expect(refused).toEqual({
            ok: false,
            message:
                "The result schema cannot be used: schema.pattern: not a keyword a result schema may use (it may use type, properties, required, items, enum, const, description, title, minimum, maximum, exclusiveMinimum, exclusiveMaximum, minLength, maxLength, minItems, maxItems, additionalProperties, default).",
        });
        expect(turns).toEqual([]);
        expect(listSubagentSessions(actors)).toEqual([]);
    });

    it("gives no result door to a child spawned without one, nor to a conversation nobody spawned", async () => {
        const services = drivenBy(spawnServices({}, [], actors), fakeTurn([]));
        const result = await spawnChild(services, parent, { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" });
        if (!result.ok) {
            throw new Error(result.message);
        }
        expect(childResultDoor(services, result.id)).toBeUndefined();
        expect(childResultDoor(services, parent.conversationId)).toBeUndefined();
        await settled(result.id);
    });
});

describe("how far off a reset a child waits by itself", () => {
    it("is the sandbox's horizon, ninety minutes for a child with fallbacks to move to, and nothing for a conversation nobody spawned", async () => {
        const services = drivenBy(spawnServices({}, [], actors), fakeTurn([], []));
        const plain = await spawnChild(services, parent, { prompt: "go", provider: "claude", model: "claude-sonnet-4-6" });
        const moving = await spawnChild(services, parent, {
            prompt: "go",
            provider: "cursor",
            model: "composer-2.5",
            fallbacks: [{ provider: "claude", model: "claude-sonnet-4-6" }],
        });
        if (!plain.ok || !moving.ok) {
            throw new Error("not spawned");
        }
        expect(childRerunHorizonMs(actors, plain.id)).toBe(CHILD_RERUN_HORIZON_HOURS * 3_600_000);
        expect(childRerunHorizonMs(actors, moving.id)).toBe(90 * 60_000);
        expect(childRerunHorizonMs(actors, parent.conversationId)).toBeUndefined();
    });
});
