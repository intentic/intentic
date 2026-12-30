import { SETTLES, waitFor } from "@intentic/testing/bun";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MemoryReading } from "@intentic/constants/memory-room";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { agentWordsOf } from "@intentic/sandbox-contract/events/agent-words";
import type { ChildRun } from "@intentic/sandbox-contract/events/requests";
import { allowanceGroups, PLAN_GROUP } from "@intentic/sandbox-contract/models/plan-pools";
import { withRuntimeDefaults } from "@intentic/sandbox-contract/schemas/agent";
import type { Guardrails } from "@intentic/sandbox-contract/schemas/guardrails";
import { RolePowersSchema } from "@intentic/sandbox-contract/schemas/roles";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import { unstubbed } from "@intentic/testing";
import { childActor } from "../../../auth/principal.js";
import type { Services } from "../../../composition.js";
import { beginTurn } from "../../../conversations/actor/conversation-actors.testing.js";
import { turnRunOf } from "../../../conversations/actor/conversation-holdings.js";
import { parkedCards } from "../../../conversations/actor/parked-cards.js";
import { recordTurnStanding, type TurnStanding } from "../../../conversations/actor/turn-standing.js";
import { childLandingWords } from "../../../conversations/land/child-lands.js";
import type { Fleet } from "../../../conversations/registry/agents-registry.js";
import { memoryFleet } from "../../../conversations/registry/agents-registry.testing.js";
import { conversationProfile, worktreeOf } from "../../../conversations/registry/agents-store.js";
import { conversationEntry } from "../../../conversations/registry/agents-store.testing.js";
import { clearTurnTaint, conversationTaintSource, createTurnTaint, publishTurnTaint } from "../../../guard/turn-taint.js";
import { guardrailsAt } from "../../../guardrails/guardrails.testing.js";
import { HERE_CALM, type SpawnOverrides, spawnServices } from "../../../harness/spawn-services.testing.js";
import type { DelegateAsk } from "../../../links/linked-children.js";
import { RUNNER_PREP_FAILED } from "../../../runners/runner-dispatch.js";
import { noteRemoteRequest } from "../../../runners/runner-requests.js";
import { createDomainEvents, type DomainEventMap } from "../../../seams/domain-events.js";
import { logsRoot } from "../../../seams/logs-root.js";
import { readKinds, RESUMES } from "../../../seams/restart/in-flight.testing.js";
import { ACCOUNTS_ALL, keepingOff } from "../../../secrets/credential-reach.js";
import type { RoutedTurn, TurnInput, TurnStarter } from "../../../seams/turn-starter.js";
import { drivenBy, fakeTurns } from "../../../seams/turn-starter.testing.js";
import { MEMORY_KILLS_FILE, type MemoryKill } from "../../../system/resources/memory-records.js";
import { claudeLimitRefusal } from "../../providers/claude/claude-usage.testing.js";
import { classifyFailure } from "../../run/frames/classify-failure.js";
import { conversationIdentity, mainTreePlacement, placedTurn } from "../../run/placement/turn-placement.js";
import { breakPolicyFor } from "../../run/turn/break-policy.js";
import { budgetOn } from "../../run/turn/turn-plan.testing.js";
import { startTurnRun } from "../../run/turn/turn-runs.js";
import { mergeChild, settleHeldChild } from "../child-held.js";
import { CHILDREN, childRerunHorizonMs, childResultDoor, childResultOf, childTurnResult, ledgerOf, SEATS } from "../child-records.js";
import { reportChildTurn } from "../child-report.js";
import { cutChildrenInFlight, spawnedChildrenInFlight } from "../child-restore.js";
import { childRecordOf } from "../child-spec.js";
import { headingsOf, quoted } from "../child-words.js";
import {
    adoptChildTurn,
    answerChild,
    armSupervisor,
    childReportOf,
    childSupervisor,
    type ChildSpawnSpec,
    type ChildSupervisor,
    composeRuntimeFloor,
    disarmSupervisor,
    handOffRefusal,
    pendingQuestionOf,
    resetChildrenForTest,
    sendToChild,
    spawnChild,
    supervisorFor,
} from "../children.js";
import { cancelChild, cancelFamily, familyOf } from "../family/child-cancel.js";
import { FAN_OUT } from "../fan-out-governor.js";
import { spawnedChildren } from "../spawned-children.js";
import { ROOM_CEILING_MS } from "../starting/child-room.js";
import { listSubagentSessions, noteSubagentTask, resetSubagents, type SubagentWaitOutcome, waitForSubagent } from "../subagents.js";

// Drives the spawn engine through its real entry points; defends the seam's promises (isolated unattended conversation,
// budgets enforced in the daemon, a child stopped stays stopped, a child paused comes back), not its plumbing.

const actors = memoryFleet().conversations;
const cards = parkedCards(actors);
const parent = { conversationId: "conv-parent" };
const SONNET = { provider: "claude", model: "claude-sonnet-4-6" } as const;
const OPUS = { provider: "claude", model: "claude-opus-5-5" } as const;
const CURSOR = { provider: "cursor", model: "composer-2.5" } as const;

const says = (text: string): readonly AgentEvent[] => [{ kind: "delta", text }, { kind: "text_end" }, { kind: "done" }];
const fails = (message: string, more: object = {}): readonly AgentEvent[] => [{ kind: "error", message, ...more }, { kind: "done" }];
async function* doneAtOnce(): AsyncGenerator<AgentEvent> {
    yield { kind: "done" };
}
const gated = () => Promise.withResolvers<void>();

// A child's runtime: every turn it is asked to run is filed in `turns`, then says what `reply` answers it with.
const runtime = (turns: TurnInput[] = [], reply: (input: TurnInput) => readonly AgentEvent[] | Promise<readonly AgentEvent[]> = () => says("On it.")): TurnStarter["stream"] =>
    async function* answered(input) {
        turns.push(input);
        yield* await reply(input);
    };

// What the sandbox said into the parent's turn, as a parent mid-turn hears it.
const told: string[] = [];

// The daemon a parent spawns on: `over` is what a case changes of it, and what the parent is told is kept above.
const daemon = (body: TurnStarter["stream"] = runtime(), over: Partial<Services> = {}, base: Services = spawnServices({}, [], actors)): Services => {
    const driven = drivenBy(unstubbed<Services>("services", { ...base, ...over }), body);
    return unstubbed<Services>("services", {
        ...driven,
        agents: over.agents ?? unstubbed<Services["agents"]>("agents", { entry: (id: string) => (id === parent.conversationId ? conversationEntry({ id }) : undefined), ids: () => [] }),
        conversations: { ...driven.conversations, running: (id: string) => id === parent.conversationId || driven.conversations.running(id) },
        turns: {
            ...driven.turns,
            say: async (said) => {
                told.push(said.turn.prompt);
                return { delivered: "steered", run: "run-parent" };
            },
        },
    });
};

const spawned = async (services: Services, spec: ChildSpawnSpec, from: Parameters<typeof spawnChild>[1] = parent): Promise<string> => {
    const result = await spawnChild(services, from, spec);
    if (!result.ok) {
        throw new Error(result.message);
    }
    return result.id;
};

const rowOf = (id: string): SubagentSession | undefined => listSubagentSessions(actors).find((session) => session.id === id);
// The parent's own wait on one child, the only observation surface a real parent has.
const waited = (id: string, until: "finished" | "blocked", conversations = actors): Promise<SubagentWaitOutcome> =>
    waitForSubagent(conversations, parent.conversationId, { target: id, until: [until], timeoutMs: SETTLES.timeout });
const settled = (id: string): Promise<SubagentWaitOutcome> => waited(id, "finished");
const reads = (id: string, status: SubagentSession["status"]): Promise<void> => waitFor(() => expect(rowOf(id)?.status).toBe(status), SETTLES);
const prompts = (turns: readonly TurnInput[]): string[] => turns.map((turn) => turn.prompt);

// A turn of the parent's own, live until released: what a card can be raised into.
const liveParent = (): (() => void) => {
    const open = gated();
    // eslint-disable-next-line require-yield
    const pump: TurnStarter["stream"] = async function* held() {
        await open.promise;
    };
    startTurnRun({ conversations: actors, events: createDomainEvents(() => {}) }, pump, { conversationId: parent.conversationId, prompt: "parent" });
    return open.resolve;
};

// What a parent's planned turn was decided with: the role it wears, and whether a person is at its composer.
const standing = (over: Partial<TurnStanding> = {}): TurnStanding => ({
    at: Date.now(),
    unattended: false,
    role: undefined,
    granted: [],
    withheldByRole: [],
    withheldByGate: [],
    withheldByReach: [],
    fence: undefined,
    powers: RolePowersSchema.parse({}),
    runtime: "claude-code",
    secrets: "shell",
    ...over,
});

const tainted = (source: string): void => {
    const taint = createTurnTaint();
    taint.mark(source);
    publishTurnTaint(parent.conversationId, taint);
};

// The conversation's side of a child's turn as the daemon's own turn body takes it (stream-agent.ts): the turn opens it
// on the registry, every frame folds into its actor, and it settles.
const conversationTurn = (fleet: Fleet, body: (input: RoutedTurn) => AsyncIterable<AgentEvent>): TurnStarter["stream"] =>
    async function* opened(input) {
        const conversationId = input.conversationId ?? "";
        const runner = input.placement?.kind === "runner" ? input.placement.id : undefined;
        await beginTurn(fleet.conversations, conversationIdentity(input, conversationId, { isolated: true, runner }), Date.now());
        yield* placedTurn(
            fleet.conversations,
            conversationId,
            mainTreePlacement(() => body(withRuntimeDefaults(input))),
        );
    };

// The daemon over a real fleet, the parent at rest on it: a child's conversation opens on the registry the card and the
// resume pass read.
const onFleet = async (body: (fleet: Fleet) => TurnStarter["stream"], over: SpawnOverrides = {}, runners: Parameters<typeof spawnServices>[1] = []) => {
    const fleet = memoryFleet();
    await fleet.agents.init();
    await beginTurn(fleet.conversations, { conversationId: parent.conversationId, isolated: false, prompt: "Audit the tests", profile: {} }, 1_000);
    await fleet.conversations.send(parent.conversationId, { kind: "settle" }, 2_000).settled;
    const services = daemon(body(fleet), { agents: fleet.agents }, spawnServices(over, runners, fleet.conversations));
    return { fleet, services, finished: (id: string) => waited(id, "finished", fleet.conversations) };
};

beforeEach(() => {
    resetSubagents(actors);
    resetChildrenForTest(actors);
    told.length = 0;
});
afterEach(() => {
    clearTurnTaint(parent.conversationId);
    jest.useRealTimers();
});

describe("what a child is", () => {
    // An agent cannot hand its child a wider role than its own, nor a way past a safety stop its own turn does not have.
    it("runs as an isolated, unattended conversation on what the spec names, wearing its parent's role and safety-stop answer whatever the ask says", async () => {
        const spawnUnder = async (conversationId: string, worn?: TurnStanding) => {
            const turns: TurnInput[] = [];
            if (worn !== undefined) {
                recordTurnStanding(actors, conversationId, worn);
            }
            const ask = { prompt: "Port the parser to zig", ...CURSOR, actsAs: "something-wider", safeguardFallback: true as const };
            const id = await spawned(daemon(runtime(turns)), ask, { conversationId });
            await waitFor(() => expect(turns).toHaveLength(1), SETTLES);
            expect(turns[0]).toMatchObject({ conversationId: id, prompt: "Port the parser to zig", isolated: true, unattended: true, agent: "cursor", harness: "native", model: "composer-2.5" });
            return [turns[0]?.actsAs, turns[0]?.safeguardFallback];
        };
        expect(await spawnUnder("conv-marketing", standing({ role: { id: "marketing", name: "Marketing" } }))).toEqual(["marketing", undefined]);
        expect(await spawnUnder("conv-falls-back", standing({ unattended: true, safeguardFallback: true }))).toEqual([undefined, true]);
        // An unwatched child naming nothing wears No accounts.
        expect(await spawnUnder("conv-unplanned")).toEqual([undefined, undefined]);
    });

    // Nobody watches a child while its parent waits on it, so under a sandbox that waits for a press a spent allowance is
    // answered by its own conversation. Six children of one parent once all read "testaudit picks": the naming pass had
    // renamed the parent's own words. A first turn can end before it opens its conversation; the follow-up then does.
    it("opens its conversation under its parent's title, answering a spent allowance by itself, even from a follow-up", async () => {
        let refusals = 1;
        const { fleet, services, finished } = await onFleet(
            (made) =>
                async function* refusedFirst(input, signal) {
                    if (refusals > 0) {
                        refusals -= 1;
                        yield* fails('No runner named "rig" is paired with this sandbox.');
                        return;
                    }
                    yield* conversationTurn(made, doneAtOnce)(input, signal);
                },
            { turnBreaks: { limit: "wait" } },
        );
        const id = await spawned(services, { prompt: "Review the audit", description: "Test audit reviewer, batch 24", ...CURSOR });
        expect(await finished(id)).toMatchObject({ matched: { status: "failed" } });
        expect(fleet.agents.entry(id)).toBeUndefined();

        expect(await sendToChild(services, parent, id, "Try it here instead.")).toMatchObject({ ok: true });
        await finished(id);
        expect(fleet.agents.entry(id)).toMatchObject({ postures: { limit: "move", stopped: "retry" }, social: { title: { text: "Test audit reviewer, batch 24", source: "model" } } });
    });

    // The shinobi-society audit (2026-11-17): six children placed on a runner died at once on "Preparing the runner's
    // workspace failed", each with only a re-spawn left. Nothing ran there, so the child goes on here by itself.
    it("runs here, opening on its brief, when its runner could not prepare its workspace, and its parent is told", async () => {
        const turns: { readonly prompt: string; readonly runner: string | undefined }[] = [];
        const { services, finished } = await onFleet(
            (fleet) =>
                conversationTurn(fleet, async function* placed(input) {
                    const runner = worktreeOf(fleet.agents.entry(input.conversationId ?? ""))?.runner;
                    turns.push({ prompt: input.prompt, runner });
                    yield* runner === undefined ? says("Ported, here.") : fails(`${RUNNER_PREP_FAILED}: Command failed: git checkout -B main refs/runner-parent/main.`);
                }),
            {},
            [{ id: "rig", online: true }],
        );
        const id = await spawned(services, { prompt: "Port the parser", ...SONNET });
        await waitFor(() => expect(turns).toHaveLength(2), SETTLES);
        expect(await finished(id)).toMatchObject({ matched: { status: "completed", summary: "Ported, here." } });
        expect(turns.map((turn) => turn.runner)).toEqual(["rig", undefined]);
        expect(turns[1]?.prompt).toStartWith("Port the parser\n\n");
        expect(told).toEqual([expect.stringContaining(RUNNER_PREP_FAILED)]);
    });

    it("reports its LAST closed bubble whole, past what the row's summary holds", async () => {
        const long = `${"Found-it;".repeat(700)}THE-END`;
        const id = await spawned(daemon(runtime([], () => [{ kind: "delta", text: "Let me look around first." }, { kind: "text_end" }, ...says(long)])), { prompt: "go", ...SONNET });
        expect(await settled(id)).toMatchObject({ matched: { status: "completed" } });
        expect(rowOf(id)?.summary).toHaveLength(500);
        expect(childReportOf(actors, id)).toBe(long);
    });

    it("is journalled while its turn runs, so a container recreate resumes it while its parent waits", async () => {
        const gate = gated();
        const id = await spawned(daemon(runtime([], () => gate.promise.then(() => says("Done.")))), { prompt: "go", ...SONNET });
        await waitFor(() => expect(turnRunOf(actors, id)?.journalled).toBe(true), SETTLES);
        expect(actors.state(id)?.journal?.entry).toMatchObject({ kind: "turn", turn: { conversationId: id, prompt: "go" } });
        gate.resolve();
        await settled(id);
    });

    it("waits by itself for a reset as long as the sandbox's horizon, ninety minutes where it has fallbacks to move to", async () => {
        const services = daemon();
        const plain = await spawned(services, { prompt: "go", ...SONNET });
        const moving = await spawned(services, { prompt: "go", ...CURSOR, fallbacks: [SONNET] });
        expect(childRerunHorizonMs(actors, plain)).toBeGreaterThan(90 * 60_000);
        expect(childRerunHorizonMs(actors, moving)).toBe(90 * 60_000);
        expect(childRerunHorizonMs(actors, parent.conversationId)).toBeUndefined();
    });
});

describe("placing a child on the fleet", () => {
    // Twelve slots, a third of them taken, beside one with nothing running.
    const rig = { id: "rig", online: true, inFlight: 4 };
    const roomier = { id: "other", online: true, cpus: 32 };
    it.each<[string, NonNullable<Parameters<typeof spawnServices>[1]>, Partial<ChildSpawnSpec>, string | undefined]>([
        ["a ready runner, with nobody asking", [rig], {}, "rig"],
        ["the runner with the most room", [rig, roomier], {}, "other"],
        ["the machine the caller named over a roomier one", [rig, roomier], { on: "rig" }, "rig"],
        ["this sandbox when every machine is full", [{ ...rig, inFlight: 12 }], {}, undefined],
        ["this sandbox when `here` is asked for", [rig], { on: "here" }, undefined],
        // A runner's sign-ins are this sandbox's (runners/sign-ins/reach.ts), whichever loop reads them.
        ["a runner on its provider's own loop", [rig], { provider: "codex" }, "rig"],
        ["this sandbox when the only runner's build cannot use its sign-in", [{ ...rig, older: true }], { provider: "codex" }, undefined],
        ["the runner whose build can, over a roomier one whose cannot", [rig, { ...roomier, older: true }], { provider: "codex" }, "rig"],
        ["this sandbox when the only runner's build takes no subagent", [{ ...rig, beforePolicy: true }], {}, undefined],
        ["the runner whose build takes one, over a roomier one whose does not", [rig, { ...roomier, beforePolicy: true }], {}, "rig"],
        ["a runner on any build under the claude-code harness", [{ ...rig, older: true }], { provider: "codex", harness: "claude-code" }, "rig"],
    ])("sends it to %s", async (_where, fleet, spec, runner) => {
        const turns: TurnInput[] = [];
        await settled(await spawned(daemon(runtime(turns), {}, spawnServices({}, fleet, actors)), { prompt: "go", ...SONNET, ...spec }));
        expect(turns[0]?.placement).toEqual(runner === undefined ? undefined : { kind: "runner", id: runner });
    });

    // Moving one would cost a sync and the tools only this sandbox has, for nothing.
    it("keeps a child nobody placed here while this sandbox is calm", async () => {
        const turns: TurnInput[] = [];
        await settled(await spawned(daemon(runtime(turns), {}, spawnServices({}, [rig], actors, undefined, HERE_CALM)), { prompt: "go", ...SONNET }));
        expect(turns[0]?.placement).toBeUndefined();
    });

    // 2026-10-28: a Codex and a Devin child named onto a runner failed there asking to "connect" accounts that were connected.
    it("refuses a machine named for a sign-in its build cannot use, and takes it on one that can", async () => {
        const on = (fleet: Parameters<typeof spawnServices>[1]) => spawnChild(daemon(runtime(), {}, spawnServices({}, fleet, actors)), parent, { prompt: "go", ...CURSOR, on: "rig" });
        expect(await on([{ ...rig, older: true }])).toMatchObject({ ok: false, message: expect.stringContaining("older build") });
        const child = await on([rig]);
        expect(child).toMatchObject({ ok: true });
        await settled(child.ok ? child.id : "");
    });

    // 2026-12-28: it started on omen, was refused there as its turn was sent, and went on here, which ended its parent's wait.
    it("refuses a machine named whose build takes no subagent and cannot be updated first, before the child takes a seat", async () => {
        const turns: TurnInput[] = [];
        const refused = await spawnChild(daemon(runtime(turns), {}, spawnServices({}, [{ ...rig, beforePolicy: true }], actors)), parent, { prompt: "go", ...SONNET, on: "rig" });
        // Nothing here says which computer this runner is on, so nothing can update it.
        expect(refused).toEqual({ ok: false, message: expect.stringMatching(/takes no subagent\. This sandbox does not know which computer it runs on/) });
        expect(turns).toEqual([]);
    });
});

// Every supervisor mutation consults the owner's guardrail after outside content (guard/actions.ts childSpawn,
// `agents.spawnAfterOutside`, item the provider); a child beyond every gate marks the parent's own turn bit.
describe("the spawn guardrail and the floors", () => {
    const under = (document: Partial<Guardrails>, turns: TurnInput[] = []): Services => daemon(runtime(turns), { guardrails: guardrailsAt(document) });
    const go = { prompt: "go", ...SONNET };

    it("holds or refuses a move only after outside content, by the owner's posture, the use case and the provider's own item", async () => {
        const secure = under({ posture: "secure" });
        const child = await spawned(secure, go);
        await settled(child);
        tainted("webchat");
        expect(await spawnChild(secure, parent, go)).toMatchObject({ ok: false, message: expect.stringContaining("webchat") });
        expect(await sendToChild(secure, parent, child, "more")).toMatchObject({ ok: false, message: expect.stringContaining("webchat") });
        expect(await spawnChild(under({ useCases: { "agents.spawnAfterOutside": "never" } }), parent, go)).toMatchObject({ ok: false });
        // Comfort for every provider but the one the owner set to ask; with no live turn there is nowhere to ask them.
        const cursorAsks = under({ items: { "agents.spawnAfterOutside:cursor": "ask" } });
        expect(await spawnChild(cursorAsks, parent, { prompt: "go", ...CURSOR })).toMatchObject({ ok: false, message: expect.stringContaining("outside a live turn") });
        await settled(await spawned(cursorAsks, go));
    });

    // 2026-12-02: a child a tainted parent briefed started clean, and its mail, off-list secret and device delete met no queue.
    it("starts the turns of a tainted parent's child tainted, naming the parent's source", async () => {
        const turns: TurnInput[] = [];
        const services = under({ posture: "comfort" }, turns);
        tainted("a fetched page");
        const id = await spawned(services, go);
        await settled(id);
        expect(await sendToChild(services, parent, id, "more")).toMatchObject({ ok: true });
        await settled(id);
        clearTurnTaint(parent.conversationId);
        await settled(await spawned(services, go));
        const relayed = "a fetched page, relayed by `conv-parent`";
        expect(turns.map((turn) => turn.outsideWake)).toEqual([relayed, relayed, undefined]);
    });

    // No loop today is beyond every gate, so the floor that taints the parent for one is pinned on its rule.
    it("a child on a runtime beyond every gate marks the parent's own turn bit; any seam at all does not", () => {
        publishTurnTaint(parent.conversationId, createTurnTaint());
        composeRuntimeFloor(parent.conversationId, "some-agent", { rulebook: "approval" });
        composeRuntimeFloor(parent.conversationId, "some-agent", { rulebook: "hooks" });
        expect(conversationTaintSource(parent.conversationId)).toBeUndefined();
        composeRuntimeFloor(parent.conversationId, "some-agent", { rulebook: "none" });
        expect(conversationTaintSource(parent.conversationId)).toBe("runtime:some-agent");
    });
});

// A child's question is the parent's to answer, via the same request registry the child parked on; consent cards refuse
// by kind, so a parent can't approve its own child's action.
describe("the escalation ladder", () => {
    const PORT = "Which port should the server bind?";
    const question = (requestId: string): AgentEvent & { readonly requestId: string } => ({
        kind: "question",
        requestId,
        questions: [{ question: PORT, header: "Port", multiSelect: false, options: [{ label: "3000", description: "" }, { label: "8080", description: "" }] }],
    });
    // A child that parks on `card` and stays parked until the gate opens.
    const parksOn = (card: AgentEvent & { readonly requestId: string }, gate: Promise<void>, turns: TurnInput[] = []): TurnStarter["stream"] =>
        async function* parked(input) {
            turns.push(input);
            yield card;
            await gate;
            yield { kind: "resolved", requestId: card.requestId };
            yield* says("Bound to 8080.");
        };
    const picks = { [PORT]: ["8080"] };

    it("answers a child's question through the request registry, and the child carries on; every door refuses a stranger", async () => {
        const { id: requestId, wait } = cards.create("question", { kind: "question", requestId: "", cancelled: true });
        const asked = wait(new AbortController().signal);
        const gate = gated();
        const turns: TurnInput[] = [];
        const services = daemon(parksOn(question(requestId), gate.promise, turns));
        const id = await spawned(services, { prompt: "go", ...SONNET });
        await reads(id, "blocked");
        expect(rowOf(id)?.summary).toBe(PORT);
        expect(pendingQuestionOf(actors, id)).toMatchObject({ requestId, questions: [{ question: PORT }] });

        // Asserted while the child is live: a settled one refuses from every door regardless.
        const stranger = { conversationId: "conv-other" };
        for (const refused of [
            await answerChild(services, stranger, id, picks),
            await sendToChild(services, stranger, id, "do something else"),
            await mergeChild(services, stranger, id),
            await settleHeldChild(services, stranger, id),
            await cancelChild(services, stranger, id),
        ]) {
            expect(refused).toMatchObject({ ok: false, message: expect.stringContaining("No such child") });
        }
        expect(turns).toHaveLength(1);
        expect(pendingQuestionOf(actors, id)).toMatchObject({ requestId });

        expect(await answerChild(services, parent, id, picks)).toMatchObject({ ok: true });
        await expect(asked).resolves.toMatchObject({ reply: { kind: "question", answers: picks } });
        gate.resolve();
        expect(await settled(id)).toMatchObject({ matched: { status: "completed", summary: "Bound to 8080." } });
        expect(await answerChild(services, parent, id, picks)).toMatchObject({ ok: false });
    });

    // Before, it read "That question already settled." and the child stayed parked for good (2026-12-07).
    it("forwards its answer to the runner that minted a placed child's question", async () => {
        const requestId = "minted-on-omen";
        const forwarded: unknown[] = [];
        const gate = gated();
        const services = daemon(parksOn(question(requestId), gate.promise), {
            runnerHub: unstubbed<Services["runnerHub"]>("runnerHub", {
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
        const id = await spawned(services, { prompt: "go", ...SONNET });
        // What runner dispatch notes as the frame relays through (runner-dispatch.ts noteCards).
        noteRemoteRequest(requestId, { runnerId: "omen", conversationId: id });
        await reads(id, "blocked");
        expect(await answerChild(services, parent, id, picks)).toMatchObject({ ok: true });
        expect(forwarded).toEqual([{ kind: "question", requestId, answers: picks }]);
        gate.resolve();
        await settled(id);
    });

    // Otherwise the child sits blocked, holding its seat, until a person happens to look.
    it("wakes a parent that is not waiting with the question, once, and not one whose wait already took it", async () => {
        const gate = gated();
        const id = await spawned(daemon(parksOn(question("q-1"), gate.promise)), { prompt: "go", ...SONNET });
        await waitFor(() => expect(told).toEqual([expect.stringContaining(PORT)]), SETTLES);
        expect(told[0]).toContain(`answer(child: "${id}"`);
        // Reported by the wake, so a wait on any child has nothing new to say about it.
        expect(await waitForSubagent(actors, parent.conversationId, { until: ["blocked"], timeoutMs: 20 })).toMatchObject({ outcome: "timeout" });
        gate.resolve();
        await settled(id);

        const start = gated();
        const asks = parksOn(question("q-2"), Promise.resolve());
        const waiting = await spawned(
            daemon(async function* later(input, signal) {
                await start.promise;
                yield* asks(input, signal);
            }),
            { prompt: "go", ...SONNET },
        );
        const taken = waited(waiting, "blocked");
        start.resolve();
        expect(await taken).toMatchObject({ outcome: "blocked" });
        await settled(waiting);
        expect(told).toHaveLength(1);
    });

    it.each<[string, AgentEvent & { readonly requestId: string }]>([
        ["permission", { kind: "permission", requestId: "p-1", toolName: "Bash", title: "Run rm -rf build" }],
        ["plan", { kind: "plan", requestId: "plan-1", text: "do it" }],
    ])("leaves a %s card to the owner: the parent is not woken for it, shown nothing to answer, and refused if it tries", async (_kind, card) => {
        const gate = gated();
        const services = daemon(parksOn(card, gate.promise));
        const id = await spawned(services, { prompt: "go", ...SONNET });
        await waited(id, "blocked");
        expect(pendingQuestionOf(actors, id)).toBeUndefined();
        expect(await answerChild(services, parent, id, { anything: ["yes"] })).toMatchObject({ ok: false, message: expect.stringContaining("owner") });
        gate.resolve();
        await settled(id);
        expect(told).toEqual([]);
    });

    // It lives in the turn that started it, which no service call reaches, and `list` shows both kinds alike.
    it("says what an id naming an in-process subagent of this conversation is", async () => {
        noteSubagentTask({ conversationId: parent.conversationId, conversations: actors, subagentsDir: undefined }, { subtype: "task_started", task_id: "task-in", tool_use_id: "call-in", subagent_type: "Explore" });
        const services = daemon();
        for (const refused of [await sendToChild(services, parent, "call-in", "more"), await cancelChild(services, parent, "call-in"), await mergeChild(services, parent, "call-in")]) {
            expect(refused).toMatchObject({ ok: false, message: expect.stringContaining("in-process") });
        }
    });
});

describe("a follow-up", () => {
    // A person who writes in the child's chat may put it on another model, account or role. Its parent's next message goes
    // on from there, in that session, wearing the parent's role still: a role a person took up there is theirs alone.
    it("continues the child's session where its conversation now runs, wearing its parent's role", async () => {
        const turns: TurnInput[] = [];
        const { fleet, services, finished } = await onFleet((made) =>
            conversationTurn(made, async function* sessioned(input) {
                turns.push(input);
                yield { kind: "session", sessionId: `sess-${input.model}`, account: `acct-${input.model}` };
                yield { kind: "done" };
            }),
        );
        recordTurnStanding(fleet.conversations, parent.conversationId, standing({ role: { id: "marketing", name: "Marketing" } }));
        const id = await spawned(services, { prompt: "port it", ...SONNET, effort: "low" });
        await finished(id);
        await sendToChild(services, parent, id, "also handle nested arrays");
        await finished(id);
        services.turns.run(
            { conversationId: id, prompt: "Try the bigger model.", agent: "claude", model: "claude-opus-5-5", effort: "high", actsAs: "full-access", speaker: { kind: "person", email: "ada@example.com" } },
            { journalled: true },
        );
        await turnRunOf(fleet.conversations, id)?.waitUntilFinished();
        await sendToChild(services, parent, id, "and the lexer");
        await finished(id);
        expect(turns[1]).toMatchObject({ conversationId: id, prompt: "also handle nested arrays", sessionId: "sess-claude-sonnet-4-6", model: "claude-sonnet-4-6", isolated: true, unattended: true });
        expect(turns[3]).toMatchObject({ prompt: "and the lexer", model: "claude-opus-5-5", effort: "high", actsAs: "marketing", sessionId: "sess-claude-opus-5-5" });
        // Named by nobody for this turn, so where that account cannot serve the planner may move it (agents-store.ts conversationProfile).
        expect(turns[3]?.account).toBeUndefined();
    });

    // The owner can write in its chat, send it a land conflict, or the land check can send a failure back to it. The room a
    // turn is admitted with is held only briefly, so the message asks again before it starts: the door would otherwise judge
    // it afresh with its run already live, and the child would read as working with nothing running.
    it("waits for a turn somebody else started to end, asks for room again, and then runs, named by the child's task", async () => {
        const turns: TurnInput[] = [];
        const conflict = gated();
        const base = spawnServices({}, [], actors);
        const admitted: (string | undefined)[] = [];
        const services = daemon(
            runtime(turns, async (input) => {
                if (input.prompt === "Resolve the land conflict") {
                    await conflict.promise;
                }
                return says("Done.");
            }),
            {
                resources: {
                    ...base.resources,
                    admit: (request) => {
                        admitted.push(request.owner);
                        return base.resources.admit(request);
                    },
                },
            },
            base,
        );
        const id = await spawned(services, { prompt: "port it", description: "Port the parser", ...CURSOR });
        await settled(id);
        services.turns.run({ conversationId: id, prompt: "Resolve the land conflict" });
        await waitFor(() => expect(turns).toHaveLength(2), SETTLES);
        const before = admitted.length;
        expect(await sendToChild(services, parent, id, "Now the lexer too.")).toMatchObject({ ok: true });
        await reads(id, "pending");
        // One message waits at a time, rather than steering into the owner's turn.
        expect(await sendToChild(services, parent, id, "And the docs.")).toMatchObject({ ok: false });
        conflict.resolve();
        await settled(id);
        expect(prompts(turns)).toEqual(["port it", "Resolve the land conflict", "Now the lexer too."]);
        expect(rowOf(id)).toMatchObject({ status: "completed", description: "Port the parser" });
        expect(admitted.length - before).toBeGreaterThanOrEqual(2);
    });

    // A rewind holds the conversation with no run to wait out: the message was tried three times in one instant and dropped.
    it("waits for a person's rewind of its conversation to end too", async () => {
        const turns: TurnInput[] = [];
        const services = daemon(runtime(turns));
        const id = await spawned(services, { prompt: "port it", ...CURSOR });
        await settled(id);
        await actors.withRewindLease(id, async () => {
            expect(await sendToChild(services, parent, id, "Now the lexer too.")).toMatchObject({ ok: true });
            await reads(id, "pending");
        });
        expect(await settled(id)).toMatchObject({ matched: { status: "completed" } });
        expect(prompts(turns)).toEqual(["port it", "Now the lexer too."]);
    });
});

// The doors a shell or another sandbox reach the engine by, each judged off what the conversation's own turn recorded.
describe("who may spawn and hand work on", () => {
    it("answers the shell door with the supervisor a qualifying turn recorded, until a later turn takes it back", () => {
        const supervisor = unstubbed<ChildSupervisor>("supervisor", {});
        expect(supervisorFor(actors, "conv-armed")).toBeUndefined();
        armSupervisor(actors, "conv-armed", supervisor);
        expect(supervisorFor(actors, "conv-armed")).toBe(supervisor);
        disarmSupervisor(actors, "conv-armed");
        expect(supervisorFor(actors, "conv-armed")).toBeUndefined();
    });

    it("lets a lead hand work to another sandbox, and no spawned child or role that may not delegate", async () => {
        const asked: DelegateAsk[] = [];
        const linked = daemon(runtime(), {
            linkedChildren: unstubbed<Services["linkedChildren"]>("linkedChildren", {
                delegate: async (_parent, ask) => {
                    asked.push(ask);
                    return { ok: true, id: "linked-brave-otter-1" };
                },
            }),
        });
        const work = { to: "ops", task: "Count incidents." };
        actors.holdings(CHILDREN).hold("conv-lead", "sub-kid", childRecordOf({ prompt: "Port it", ...SONNET }, 1), "sub-kid");
        // Its own turn armed a supervisor to spawn helpers with.
        armSupervisor(actors, "sub-kid", unstubbed<ChildSupervisor>("supervisor", {}));
        expect(await childSupervisor(linked, { conversationId: "sub-kid" }).delegate(work)).toMatchObject({ ok: false });
        expect(await childSupervisor(linked, { conversationId: "conv-lead" }).delegate(work)).toEqual({ ok: true, id: "linked-brave-otter-1" });
        expect(asked).toEqual([work]);

        recordTurnStanding(actors, "conv-lean", standing({ role: { id: "reviewer", name: "Reviewer" }, powers: RolePowersSchema.parse({ delegate: false }) }));
        expect(handOffRefusal(actors, "conv-lean")).toContain("does not delegate");
        armSupervisor(actors, "conv-lead", unstubbed<ChildSupervisor>("supervisor", {}));
        expect(handOffRefusal(actors, "conv-lead")).toBeUndefined();
    });
});

describe("the budgets, enforced in the daemon", () => {
    const each = (...tasks: string[]): ChildSpawnSpec[] => tasks.map((prompt) => ({ prompt, ...SONNET }));

    // 2026-10-18: a spawn past the ceiling was refused, and a fan-out wider than it lost whatever its parent did not spawn
    // again. Spawned together, since the ledger was once read by two spawns before either wrote it.
    it("holds spawns past the live ceiling as pending and starts them one by one as children settle, but not one cancelled", async () => {
        const gate = gated();
        const turns: TurnInput[] = [];
        const services = daemon(runtime(turns, () => gate.promise.then(() => says("Done."))), {}, spawnServices({ subagentsAtOnce: 1 }, [], actors));
        const results = await Promise.all(each("one", "two", "three").map((spec) => spawnChild(services, parent, spec)));
        const waiting = results.flatMap((result) => (result.ok && result.held === true ? [result.id] : []));
        expect(results.every((result) => result.ok)).toBe(true);
        expect(waiting.map((id) => rowOf(id)?.status)).toEqual(["pending", "pending"]);
        const [cancelled = "", next = ""] = waiting;
        expect(await sendToChild(services, parent, next, "and the lexer")).toMatchObject({ ok: false });
        expect(await cancelChild(services, parent, cancelled)).toMatchObject({ ok: true });
        expect(await settled(cancelled)).toMatchObject({ matched: { status: "killed" } });
        await waitFor(() => expect(turns).toHaveLength(1), SETTLES);
        gate.resolve();
        await settled(next);
        expect(turns).toHaveLength(2);
        expect(turns.map((turn) => turn.conversationId)).not.toContain(cancelled);
    });

    // It was ended as failed, "not started", though nothing refused it.
    it("keeps a waiting spawn in line when another start takes the seat that freed for it", async () => {
        const turns: TurnInput[] = [];
        const gates: Record<string, PromiseWithResolvers<void>> = { one: gated(), three: gated() };
        const base = spawnServices({ subagentsAtOnce: 1 }, [], actors);
        let slow: PromiseWithResolvers<void> | undefined;
        const services = daemon(
            runtime(turns, async (input) => {
                await gates[input.prompt]?.promise;
                return says("Done.");
            }),
            {
                sandboxSettings: unstubbed<Services["sandboxSettings"]>("settings", {
                    get: async () => {
                        const held = slow;
                        slow = undefined;
                        await held?.promise;
                        return base.sandboxSettings.get();
                    },
                }),
            },
            base,
        );
        await spawned(services, { prompt: "one", ...SONNET });
        const waiting = await spawned(services, { prompt: "two", ...SONNET });
        await waitFor(() => expect(turns).toHaveLength(1), SETTLES);
        const reading = gated();
        slow = reading;
        gates["one"]?.resolve();
        // The waiting start is being let in: its read of the settings is under way.
        await waitFor(() => expect(slow).toBeUndefined(), SETTLES);
        expect(await spawnChild(services, parent, { prompt: "three", ...SONNET })).not.toHaveProperty("held");
        reading.resolve();
        await waitFor(() => expect(turns).toHaveLength(2), SETTLES);
        expect(rowOf(waiting)?.status).toBe("pending");
        gates["three"]?.resolve();
        expect(await settled(waiting)).toMatchObject({ matched: { status: "completed" } });
        expect(prompts(turns)).toEqual(["one", "three", "two"]);
    });

    // A waiting start's record is its parent's: the seat its running sibling frees must not start it, which would bring that
    // parent back.
    it("drops a spawn waiting for a seat with its disposed parent, which then never starts", async () => {
        const gate = gated();
        const turns: TurnInput[] = [];
        const services = daemon(runtime(turns, () => gate.promise.then(() => says("Done."))), {}, spawnServices({ subagentsAtOnce: 1 }, [], actors));
        const [first = ""] = [await spawned(services, { prompt: "one", ...SONNET }), await spawned(services, { prompt: "two", ...SONNET })];
        await waitFor(() => expect(turns).toHaveLength(1), SETTLES);
        await actors.dispose([parent.conversationId]);
        gate.resolve();
        await turnRunOf(actors, first)?.waitUntilFinished();
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(prompts(turns)).toEqual(["one"]);
        expect(actors.traces(parent.conversationId)).toEqual([]);
    });

    it("counts every concurrent spawn against the lifetime budget", async () => {
        const services = daemon(runtime(), {}, spawnServices({ subagentsPerTurn: 2 }, [], actors));
        const results = await Promise.all(each("one", "two", "three", "four").map((spec) => spawnChild(services, parent, spec)));
        expect(results.filter((result) => result.ok)).toHaveLength(2);
        await Promise.all(results.map((result) => (result.ok ? settled(result.id) : undefined)));
        expect(await spawnChild(services, parent, { prompt: "five", ...SONNET })).toMatchObject({ ok: false, message: expect.stringContaining("lifetime budget") });
    });

    // The seat is reserved before the child is assembled: a stranded one would refuse the parent forever.
    it("gives the seat back when the spawn throws before the turn starts", async () => {
        const services = daemon(runtime(), {}, spawnServices({ subagentsAtOnce: 1 }, [], actors));
        // Only the prompt explodes: provider and model are read first and gate admission before this path is reached.
        const exploding: ChildSpawnSpec = {
            description: "a spec that cannot be read",
            ...SONNET,
            get prompt(): string {
                throw new Error("boom");
            },
        };
        await expect(spawnChild(services, parent, exploding)).rejects.toThrow("boom");
        expect(await spawnChild(services, parent, { prompt: "ok", ...SONNET })).not.toHaveProperty("held");
    });

    // Keyed by the child's own conversation id, since a child gets the spawn tool too.
    it("refuses a chain deeper than the owner's setting", async () => {
        const services = daemon(runtime(), {}, spawnServices({ subagentDepth: 1 }, [], actors));
        const first = await spawned(services, { prompt: "one", ...SONNET });
        expect(await spawnChild(services, { conversationId: first }, { prompt: "two", ...SONNET })).toMatchObject({ ok: false, message: expect.stringContaining("depth") });
        await settled(first);
    });
});

// Nothing waits on the owner's card: the move comes back at once, held, and what they answer decides it later.
describe("a held supervisor call asks the owner where there is one to ask", () => {
    const HOLD: Partial<Guardrails> = { useCases: { "agents.spawnAfterOutside": "ask" } };
    const heldBy = (turns: TurnInput[] = [], guardrails: Partial<Guardrails> = HOLD): Services => daemon(runtime(turns), { guardrails: guardrailsAt(guardrails) });
    let release = (): void => {};
    beforeEach(() => {
        release = liveParent();
        tainted("webchat");
    });
    afterEach(() => release());

    const cardsUp = () => turnRunOf(actors, parent.conversationId)?.rows.flatMap((row) => row.permission ?? []) ?? [];
    const cardOf = (requestId: string) => cardsUp().find((card) => card.requestId === requestId);
    // The newest card on the parent's own frame log that has not settled, exactly what a client would answer.
    const cardUp = async (...seen: string[]): Promise<string> => {
        const pending = () => cardsUp().findLast((card) => card.status === "pending" && !seen.includes(card.requestId))?.requestId;
        await waitFor(() => expect(pending()).not.toBeUndefined(), SETTLES);
        return pending() ?? "";
    };
    const decide = (requestId: string, decision: "once" | "always" | "deny", child?: ChildRun) =>
        cards.resolve({ kind: "permission", requestId, decision, ...(child === undefined ? {} : { child }) });

    it("files the child as waiting, shows the owner what would start, and starts it as an unheld start would once they allow it", async () => {
        const turns: TurnInput[] = [];
        const spec = { prompt: "Port the parser to zig", description: "Port the parser", provider: "claude", model: "claude-opus-4-6", effort: "max", account: "work", on: "here" } as const;
        const result = await spawnChild(heldBy(turns), parent, spec);
        expect(result).toMatchObject({ ok: true, held: true });
        const id = result.ok ? result.id : "";
        expect(rowOf(id)?.status).toBe("pending");
        const requestId = await cardUp();
        const { prompt, description, ...run } = spec;
        expect(cardOf(requestId)?.child).toEqual({ move: "spawn", task: description, message: prompt, ...run });
        expect(turns).toEqual([]);
        decide(requestId, "once");
        await settled(id);
        expect(turns).toMatchObject([{ conversationId: id, title: "Port the parser", titleSource: "model", postures: { limit: "move" } }]);
        expect(cardOf(requestId)?.status).toBe("allowed");
        expect(told).toEqual([]);
    });

    it("ends a start nobody answered before the parent's turn ends as failed, never run", async () => {
        const turns: TurnInput[] = [];
        const id = await spawned(heldBy(turns), { prompt: "go", ...SONNET });
        await cardUp();
        release();
        expect(await settled(id)).toMatchObject({ matched: { status: "failed", error: expect.stringContaining("Nobody answered") } });
        expect(turns).toEqual([]);
    });

    it("ends a declined start as failed, never run, telling a parent that is not waiting once, and one that is by its wait alone", async () => {
        const turns: TurnInput[] = [];
        const services = heldBy(turns);
        const watched = await spawned(services, { prompt: "go", ...SONNET });
        const ended = settled(watched);
        const first = await cardUp();
        decide(first, "deny");
        expect(await ended).toMatchObject({ matched: { status: "failed", error: expect.stringContaining("declined") } });
        expect(told).toEqual([]);
        // Nothing can be sent under an id that never ran.
        expect(await sendToChild(services, parent, watched, "more")).toMatchObject({ ok: false });

        const unwatched = await spawned(services, { prompt: "go", ...SONNET });
        decide(await cardUp(first), "deny");
        await waitFor(() => expect(told).toEqual([expect.stringContaining(unwatched)]), SETTLES);
        // Said into its turn, so its next wait does not hand the same ending over again.
        expect(await waitForSubagent(actors, parent.conversationId, { until: ["finished"], timeoutMs: 1_000 })).toMatchObject({ outcome: "unknown-target" });
        expect(turns).toEqual([]);
    });

    // The owner's pick replaces the agent's whole: an effort or an account named for one model means nothing on another. It
    // overrides the agent's choice, never the owner's guardrails.
    it("starts the child on what the owner picked on the card, tells the parent so, and refuses a pick the guardrails refuse", async () => {
        const turns: TurnInput[] = [];
        const services = heldBy(turns, { ...HOLD, items: { "agents.spawnAfterOutside:cursor": "never" } });
        const id = await spawned(services, { prompt: "go", provider: "claude", model: "claude-opus-4-6", effort: "max", account: "work" });
        const requestId = await cardUp();
        decide(requestId, "once", { provider: "claude", model: "claude-haiku-4-5", fast: true });
        await settled(id);
        expect(turns[0]).toMatchObject({ agent: "claude", model: "claude-haiku-4-5", fast: true });
        expect(turns[0]).not.toHaveProperty("effort");
        expect(turns[0]).not.toHaveProperty("account");
        await waitFor(() => expect(told).toEqual([expect.stringContaining("claude/claude-haiku-4-5")]), SETTLES);
        expect(cardOf(requestId)?.child).toMatchObject({ model: "claude-haiku-4-5", proposed: { model: "claude-opus-4-6", effort: "max" } });

        const refused = await spawned(services, { prompt: "go", ...SONNET });
        decide(await cardUp(requestId), "once", CURSOR);
        expect(await settled(refused)).toMatchObject({ matched: { status: "failed", error: expect.stringContaining("cursor") } });
        expect(turns).toHaveLength(1);
    });

    // "For the rest of this turn" is one provider's, and one turn's; starts held side by side are one decision.
    it("takes a turn-long allow for the cards already waiting on that provider and later moves on it, until the turn ends", async () => {
        const turns: TurnInput[] = [];
        const services = heldBy(turns);
        const one = await spawned(services, { prompt: "one", ...SONNET });
        const first = await cardUp();
        const two = await spawned(services, { prompt: "two", ...SONNET });
        const second = await cardUp(first);
        await spawned(services, { prompt: "elsewhere", ...CURSOR });
        const third = await cardUp(first, second);
        decide(first, "always");
        await settled(one);
        await settled(two);
        expect([first, second, third].map((card) => cardOf(card)?.status)).toEqual(["always", "always", "pending"]);
        decide(third, "deny");
        const later = await spawnChild(services, parent, { prompt: "three", ...SONNET });
        expect(later).not.toHaveProperty("held");
        await settled(later.ok ? later.id : "");
        const over = turnRunOf(actors, parent.conversationId);
        release();
        await over?.waitUntilFinished();
        release = liveParent();
        expect(await spawnChild(heldBy(turns), parent, { prompt: "four", ...SONNET })).toMatchObject({ ok: true, held: true });
        decide(await cardUp(), "deny");
        expect(prompts(turns).toSorted()).toEqual(["one", "three", "two"]);
    });

    // A child already running keeps the run it was started on: an allow cannot move it.
    it("sends a held message once allowed, on the child's own run, and tells the parent of one declined", async () => {
        const turns: TurnInput[] = [];
        clearTurnTaint(parent.conversationId);
        const services = heldBy(turns);
        const id = await spawned(services, { prompt: "Port the parser", ...SONNET, effort: "high" });
        await settled(id);
        tainted("webchat");
        expect(await sendToChild(services, parent, id, "Now the lexer too.")).toMatchObject({ ok: true });
        // One message waits on the owner at a time.
        expect(await sendToChild(services, parent, id, "And the docs.")).toMatchObject({ ok: false });
        const requestId = await cardUp();
        expect(cardOf(requestId)?.child).toMatchObject({ move: "send", child: id, task: "Port the parser", message: "Now the lexer too.", ...SONNET, effort: "high" });
        decide(requestId, "once", CURSOR);
        await waitFor(() => expect(turns).toHaveLength(2), SETTLES);
        await settled(id);
        expect(turns[1]).toMatchObject({ prompt: "Now the lexer too.", agent: "claude", model: "claude-sonnet-4-6", effort: "high" });

        await sendToChild(services, parent, id, "And the docs.");
        decide(await cardUp(requestId), "deny");
        await waitFor(() => expect(told).toEqual([expect.stringContaining("declined")]), SETTLES);
        expect(turns).toHaveLength(2);
    });

    // The prompt is what a start really allows: a cut is marked, and what it left out still shows by section.
    it("quotes a long prompt to a whole word, marked as cut, and names its sections off the whole of it", () => {
        const prompt = `## Background\n${"The repo is a game. ".repeat(40)}\n\n## Goal\nFix the stair.\n\n\`\`\`sh\n# not a heading\n\`\`\`\n\n### Done when ###\nIt passes.`;
        const quote = quoted(prompt);
        expect(quote).toEndWith("…");
        expect(prompt[quote.length - 1]).toMatch(/\s/u);
        expect(headingsOf(prompt)).toEqual(["Background", "Goal", "Done when"]);
    });
});

// A turn that starts on a child without its parent (the sandbox's own re-run, a watch it left, another conversation's
// message) is still the parent's to supervise; a person's own turn in the child's chat stays theirs.
describe("a turn the child did not get from its parent", () => {
    const RERUN = "go (sent again)";
    // A child whose first turn stops on a wall the sandbox re-runs it past, and whose re-run ends once the gate opens.
    const stopping = (gate: Promise<void> = Promise.resolve(), turns: TurnInput[] = []) =>
        runtime(turns, async (input) => {
            if (input.prompt === "go") {
                return fails("You're out of usage.", { autoResume: "scheduled" });
            }
            await gate;
            return says("Done on the re-run.");
        });
    const go = { prompt: "go", description: "Port the parser", ...SONNET };
    const startsAgain = (services: Services, id: string, speaker: DomainEventMap["run.started"]["speaker"] = { kind: "sandbox" }): void => {
        expect(services.turns.run({ conversationId: id, prompt: RERUN })).not.toBe("busy");
        adoptChildTurn(services, { conversationId: id, speaker, prompt: RERUN, resume: "limit", errand: undefined });
    };

    it("pauses a child whose turn the sandbox runs again by itself, and hands the parent the re-run's own ending", async () => {
        const gate = gated();
        const services = daemon(stopping(gate.promise));
        const id = await spawned(services, go);
        // The parent's wait for an ending keeps covering it, and a wait for a move hands it over with how to stop it.
        expect(await waited(id, "blocked")).toMatchObject({ matched: { status: "paused", error: expect.stringContaining(`agents stop ${id}`) } });
        const ended = settled(id);
        startsAgain(services, id);
        expect(rowOf(id)).toMatchObject({ status: "running", description: "Port the parser" });
        expect(told).toEqual([expect.stringContaining(`\`${id}\` ("Port the parser") is working`)]);
        // It is the child's live turn now: a message does not start a second one, nor move it elsewhere.
        expect(await sendToChild(services, parent, id, "also the lexer")).toMatchObject({ ok: false, message: expect.stringContaining("mid-turn") });
        expect(await sendToChild(services, parent, id, "also the lexer", CURSOR)).toMatchObject({ ok: false, message: expect.stringContaining("mid-turn") });
        gate.resolve();
        expect(await ended).toMatchObject({ matched: { status: "completed", summary: "Done on the re-run." } });
    });

    it("leaves a person's own turn in the child's chat to them", async () => {
        const gate = gated();
        const services = daemon(runtime([], async (input) => {
            await (input.prompt === RERUN ? gate.promise : undefined);
            return says("Done.");
        }));
        const id = await spawned(services, go);
        await settled(id);
        startsAgain(services, id, { kind: "person", email: "owner@example.com" });
        expect(rowOf(id)?.status).toBe("completed");
        expect(told).toEqual([]);
        gate.resolve();
    });

    // Three children of one parent at once (2026-11-19): the turn let go of the conversation on a refused credential, its
    // re-run started while that turn's transcript was still being written, and only then did the turn settle. The re-run
    // went unfollowed for hours, the child reading as paused while it worked.
    it("follows a re-run that starts while the turn before it is still being written down", async () => {
        const recording = gated();
        const gate = gated();
        let writes = 0;
        const services = daemon(stopping(gate.promise), {
            transcripts: unstubbed<Services["transcripts"]>("transcripts", {
                append: async () => {
                    writes += 1;
                    await (writes === 1 ? recording.promise : undefined);
                },
            }),
        });
        const id = await spawned(services, go);
        await waitFor(() => expect([turnRunOf(actors, id)?.done, writes]).toEqual([true, 1]), SETTLES);
        startsAgain(services, id);
        recording.resolve();
        await waitFor(() => expect(told).toEqual([expect.stringContaining("is working")]), SETTLES);
        expect(rowOf(id)?.status).toBe("running");
        gate.resolve();
        expect(await settled(id)).toMatchObject({ matched: { status: "completed", summary: "Done on the re-run." } });
    });

    // 2026-10-20: said once the event drops it, not at a slow look's second miss 30 to 45 seconds on.
    it("a paused child whose re-run is dropped ends as failed within seconds, and its parent is told", async () => {
        const id = await spawned(daemon(stopping()), go);
        await waited(id, "blocked");
        jest.useFakeTimers();
        await actors.send(id, { kind: "resume-dropped" }).settled;
        jest.advanceTimersByTime(5_000);
        expect(rowOf(id)?.status).toBe("failed");
        expect(told).toEqual([expect.stringContaining("stays stopped")]);
    });

    // Its first turn was refused before a model said a word, so the message opens on the task it never read.
    it("a message to a paused child is the turn it waits on from then, taking over the row", async () => {
        const turns: TurnInput[] = [];
        const services = daemon(stopping(undefined, turns));
        const id = await spawned(services, go);
        await waited(id, "blocked");
        expect(await sendToChild(services, parent, id, "Carry on on another account.")).toMatchObject({ ok: true });
        expect(await settled(id)).toMatchObject({ matched: { status: "completed", description: "Port the parser" } });
        expect(prompts(turns)).toEqual(["go", expect.stringMatching(/^go\n[^]*Carry on on another account\.$/u)]);
    });
});

// Over the real registry and the daemon's own classification of the refusal. Fifteen children once sat in the owner's
// Attention lane after a spent allowance, each waiting for a press, while their parent armed a watch of its own to resume
// them: a child's own answer books the re-run at the reset instead.
describe("a child whose allowance runs out", () => {
    // Ahead of now and inside a child's horizon: a reset already past when the turn is refused is never booked.
    const RESETS_AT = Math.ceil(Date.now() / 60_000) * 60 + 2 * 60 * 60;
    const LUNA = { provider: "codex", model: "gpt-5.1-codex" } as const;

    // The refusal classified as the daemon's turn classifies it (stream-agent.ts), and the hold a real turn's exit records
    // ahead of its settle (settle-turn.ts recordResumes), which the resume pass fires and the card's booking reads.
    const refusedFor = (settings: Services["sandboxSettings"]) =>
        async function* refused(input: RoutedTurn, fleet: Fleet): AsyncGenerator<AgentEvent> {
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
                    breakPolicy: (conversationId, ending) => breakPolicyFor({ agents: fleet.agents, sandboxSettings: settings }, conversationId, ending),
                    reopensAt: async () => undefined,
                    standingReopensAt: async () => undefined,
                    limitWay: async () => undefined,
                    stopLadder: () => ({ made: 0, nextAt: undefined }),
                    awaitingVerification: async () => [],
                },
            );
            if (held !== undefined) {
                fleet.conversations.send(held.input.conversationId, { kind: "turn-held", held });
            }
            yield frame;
            yield { kind: "done" };
        };

    // A sandbox whose standing answer waits for a person's press.
    const refusing = async () => {
        const over: SpawnOverrides = { turnBreaks: { limit: "wait" } };
        const refused = refusedFor(spawnServices(over).sandboxSettings);
        const { fleet, services, finished } = await onFleet((made) => conversationTurn(made, (input) => refused(input, made)), over);
        return { fleet, services, finished, held: (id: string) => fleet.conversations.state(id)?.resume.held };
    };
    const paused = async () => {
        const over = await refusing();
        const id = await spawned(over.services, { prompt: "Review the audit", ...LUNA });
        await waited(id, "blocked", over.fleet.conversations);
        expect(over.held(id)).toMatchObject({ reason: "limit", fired: false });
        const onFile = async (): Promise<string | undefined> => (await ledgerOf(over.services).list()).find((entry) => entry.id === id)?.state;
        return { ...over, id, onFile };
    };
    const family = (services: Services) => familyOf(services, [parent.conversationId]);

    it("books its own re-run at the reset, and its parent's report leads with it, which a wait does not hand back again", async () => {
        const { fleet, services } = await refusing();
        const ended = new Promise<DomainEventMap["run.settled"]>((resolve) => services.events.subscribe("run.settled", resolve));
        const id = await spawned(services, { prompt: "Review the audit", description: "Test audit reviewer", ...LUNA });
        const run = await ended;
        // Booked, which is what keeps the card out of the Attention lane.
        expect(fleet.agents.get(id)).toMatchObject({ failureCode: "rate_limit", limitResetsAt: RESETS_AT, limitHeld: true, next: { kind: "rerun" } });
        expect(run.rerun).toEqual({ at: RESETS_AT });

        // Delivered as boot-schedulers.ts wires the report, before any wait of the parent's takes the ending.
        const heard = fakeTurns();
        await reportChildTurn(
            {
                doors: { turns: heard.turns },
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
            run,
        );
        const report = heard.started[0]?.prompt ?? "";
        expect(agentWordsOf(report)).toMatchObject({ kind: "child", from: id, title: "Test audit reviewer", failed: true });
        expect(report).toMatch(/Paused, not finished\.[^]*The turn failed: You've hit your usage limit\./u);
        // The report handed the pause over: a wait parks until the child moves on, rather than looping on the same answer.
        expect(await waitForSubagent(fleet.conversations, parent.conversationId, { target: id, until: ["blocked", "finished"], timeoutMs: 30 })).toMatchObject({
            outcome: "timeout",
            matched: { status: "paused" },
        });
    });

    // A parent that gives the task to another agent cancels the original first, so the re-run never redoes it.
    it("a parent's cancel drops the booked re-run, so the child never runs the task a second time", async () => {
        const { fleet, services, finished, held, id } = await paused();
        expect(await cancelChild(services, parent, id)).toMatchObject({ ok: true });
        expect(held(id)).toBeUndefined();
        // Nor does its card go on saying a re-run is booked, which would hold it, and its parent's card, in Active.
        expect(fleet.agents.get(id)?.next).toBeUndefined();
        expect(await finished(id)).toMatchObject({ matched: { status: "killed" } });
        expect(await cancelChild(services, parent, id)).toMatchObject({ ok: false });
    });

    // Issue #62: a refused turn the stop ladder was to retry reads "resuming"; cancelled, it read so for good.
    it("a cancelled retry leaves the card stopped, not resuming, and a resuming left behind is cancelled too", async () => {
        const { fleet, services, held, id } = await paused();
        await fleet.conversations.send(id, { kind: "turn-held", held: { input: { conversationId: id, prompt: "Review the audit" }, reason: "stopped", ran: true } }).settled;
        // The second time, some other path left the card promising a resume with nothing booked.
        for (const left of ["booked", "nothing booked"]) {
            fleet.conversations.send(id, { kind: "resume-promised" });
            expect([left, fleet.agents.get(id)?.status]).toEqual([left, "resuming"]);
            expect(await cancelChild(services, parent, id)).toMatchObject({ ok: true });
            expect(held(id)).toBeUndefined();
            expect(fleet.agents.get(id)?.status).toBe("stopped");
        }
        expect(await cancelChild(services, parent, id)).toMatchObject({ ok: false });
    });

    // Nothing re-runs for a parent that will never read the report, and no boot puts the pause back off the child's file.
    it("a parent archived or purged cancels its paused child as its own cancel would, and strikes the pause off its file", async () => {
        const { fleet, services, finished, held, id, onFile } = await paused();
        expect(await onFile()).toBe("paused");
        expect(await cancelFamily(services, family(services), "archived")).toEqual([{ child: id, parent: parent.conversationId, move: { kind: "cancel" } }]);
        expect(held(id)).toBeUndefined();
        expect(await finished(id)).toMatchObject({ matched: { status: "killed" } });
        expect(await onFile()).toBe("settled");
        // Its conversation stays; only what it would have run again is gone.
        expect(fleet.agents.get(id)).toMatchObject({ id });
        expect(await cancelFamily(services, family(services), "purged")).toEqual([]);
    });

    // Its row and its record are its parent's, and go with it: the re-run nobody waits on now is its conversation's own.
    it("a parent discarded with a paused child takes the child's booked re-run with it", async () => {
        const { fleet, services, held, id } = await paused();
        const below = family(services);
        await fleet.conversations.dispose([parent.conversationId]);
        expect(await cancelFamily(services, below, "discarded")).toMatchObject([{ child: id, move: { kind: "cancel" } }]);
        expect(held(id)).toBeUndefined();
    });

    // After a restart the registry still names the parent of a child the daemon holds no record of.
    it("a parent leaving drops the re-run booked for a child it lost track of, and never a person's own", async () => {
        const { fleet, services, held, id } = await paused();
        resetChildrenForTest(fleet.conversations);
        const hold = (speaker?: TurnInput["speaker"]) =>
            fleet.conversations.send(id, { kind: "turn-held", held: { input: { conversationId: id, prompt: "Review", ...(speaker === undefined ? {} : { speaker }) }, reason: "limit", ran: true } }).settled;
        await hold({ kind: "person", email: "owner@example.com" });
        expect(await cancelFamily(services, family(services), "discarded")).toEqual([]);
        expect(held(id)).toMatchObject({ fired: false });
        await hold();
        expect(await cancelFamily(services, family(services), "discarded")).toMatchObject([{ child: id, move: { kind: "halt", drop: true } }]);
        expect(held(id)).toBeUndefined();
    });

    it("leaves a conversation nobody spawned to the sandbox's answer, which waits for a press", async () => {
        const { fleet, services } = await refusing();
        services.turns.run({ conversationId: "top-1", prompt: "Review the audit", agent: "codex", model: "gpt-5.1-codex" });
        await turnRunOf(fleet.conversations, "top-1")?.waitUntilFinished();
        const summary = fleet.agents.get("top-1");
        expect(summary).toMatchObject({ failureCode: "rate_limit", limitHeld: true });
        expect(summary?.next).toBeUndefined();
    });
});

describe("on a box short of memory", () => {
    const GIB = 1024 ** 3;
    // `oomKills` is the kernel's running count.
    const box = (freeGib: number, oomKills = 0): MemoryReading => ({ limitBytes: 16 * GIB, usedBytes: (16 - freeGib) * GIB, swapBytes: 0, stallPercent: 0, oomKills });
    const boxed = (read: () => MemoryReading, turns: TurnInput[] = []): Services => daemon(runtime(turns), {}, spawnServices({}, [], actors, read));
    const go = { prompt: "go", ...SONNET };

    // (2026-11-30, ADEMark C1) A lead's fourth child waited minutes for memory while its spawn had answered "Started".
    it("holds a child as pending, its spawn saying why, and runs its turn once there is room", async () => {
        let free = 1;
        const turns: TurnInput[] = [];
        const services = boxed(() => box(free), turns);
        const result = await spawnChild(services, parent, go);
        expect(result).toMatchObject({ ok: true, held: true, note: expect.stringContaining("Waiting for memory") });
        const id = result.ok ? result.id : "";
        expect(rowOf(id)).toMatchObject({ status: "pending", summary: expect.stringContaining("Waiting for memory") });
        // Queued is not mid-turn: there is nothing to steer yet.
        expect(await sendToChild(services, parent, id, "also do the docs")).toMatchObject({ ok: false });
        expect(turns).toEqual([]);
        free = 8;
        services.resources.changed();
        await settled(id);
        expect(prompts(turns)).toEqual(["go"]);
        expect(await spawnChild(services, parent, go)).not.toHaveProperty("held");
    });

    // 2026-12-01, ADEMark C1: four children refused as their turns began kept the room their starts were admitted with for
    // ninety seconds, and the lead's four retries waited for memory behind them.
    it("four children refused as their turns begin hand their room back, so four retries start at once", async () => {
        // Room for four children of a parent nobody watches (0.75 GiB each, a person's 1 GiB beside the last), not five.
        const services = daemon(runtime([], (input) => (input.prompt === "refused" ? fails("The privacy shield refuses this provider for subagents.", { code: "privacy-unshielded" }) : says("On it."))), {}, spawnServices({}, [], actors, () => box(4)));
        for (const prompt of ["refused", "retry"]) {
            // The parent's own turn answers on the lane between its spawns, so no canary holds any of them.
            FAN_OUT.served(SONNET);
            const four = await Promise.all([1, 2, 3, 4].map(() => spawnChild(services, parent, { prompt, ...SONNET })));
            expect(four.map((each) => (each.ok ? (each.held ?? false) : each.message))).toEqual([false, false, false, false]);
            await Promise.all(four.map((each) => (each.ok ? settled(each.id) : undefined)));
            expect((await services.resources.snapshot()).reservedBytes).toBe(0);
        }
    });

    // (2026-11-30, ADEMark C1) A person waiting on a lead's fan-out waits on every child of it: its children leave no
    // person's turn free beside them, while a child of a turn nobody watches still does.
    it("lets a child of a watched turn start on its own cost, and keeps a person's turn free beside an unwatched one's", async () => {
        // 1.25 GiB free: an agent turn's 0.75 GiB fits; with a person's 1 GiB beside it, it does not.
        const release = liveParent();
        try {
            recordTurnStanding(actors, parent.conversationId, standing());
            const watched = await spawnChild(boxed(() => box(1.25)), parent, go);
            expect(watched).not.toHaveProperty("held");
            await settled(watched.ok ? watched.id : "");
            recordTurnStanding(actors, parent.conversationId, standing({ unattended: true }));
            const services = boxed(() => box(1.25));
            const unwatched = await spawnChild(services, parent, { prompt: "go", ...CURSOR });
            expect(unwatched).toMatchObject({ ok: true, held: true });
            await cancelChild(services, parent, unwatched.ok ? unwatched.id : "");
        } finally {
            release();
        }
    });

    // 2026-11-17, the shinobi-society audit: children "waited 10 minutes for room and did not start", one of them four
    // times in a row, each handed to its parent as failed.
    it("keeps a child waiting past the budget's own deadline, saying where it stands in line, and a cancel takes it out at once", async () => {
        let free = 1;
        const turns: TurnInput[] = [];
        const services = daemon(runtime(turns), { resources: budgetOn(() => box(free), { waitDeadlineMs: 5 }) });
        const first = await spawned(services, { prompt: "one", ...SONNET });
        // On another provider, so the fan-out governor does not hold it until the first one's provider answers.
        const second = await spawned(services, { prompt: "two", ...CURSOR });
        await waitFor(() => expect(rowOf(second)?.summary).toContain("second of 2"), SETTLES);
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect([rowOf(first)?.status, rowOf(second)?.status]).toEqual(["pending", "pending"]);
        await cancelChild(services, parent, first);
        await reads(first, "killed");
        await waitFor(() => expect(rowOf(second)?.summary).not.toContain("of 2"), SETTLES);
        free = 8;
        services.resources.changed();
        await settled(second);
        expect(prompts(turns)).toEqual(["two"]);
    });

    // sub-pillow-27hp (shinobi-society, 2026-11-17) was refused for room before its first turn; its parent then sent it on,
    // and it answered "I don't have the original brief". Its parent's turn ended hours ago, so no report would reach it.
    it("ends a child that waits out the ceiling unstarted, wakes its parent, and opens on its brief when sent on", async () => {
        const turns: TurnInput[] = [];
        const base = spawnServices({}, [], actors);
        let refusals = 1;
        const services = daemon(
            runtime(turns),
            {
                resources: {
                    ...base.resources,
                    admit: (request) => {
                        if (request.forTurn !== true || refusals === 0) {
                            return base.resources.admit(request);
                        }
                        refusals -= 1;
                        return Promise.resolve({ verdict: "refuse" as const, message: "held", waitedMs: ROOM_CEILING_MS });
                    },
                },
            },
            base,
        );
        const result = await spawnChild(services, parent, { prompt: "Add the VFX guards.", ...SONNET });
        expect(result).toMatchObject({ ok: true, held: true, note: expect.stringContaining("Not started") });
        const id = result.ok ? result.id : "";
        await waitFor(() => expect(told).toEqual([expect.stringContaining("did not start")]), SETTLES);
        expect(rowOf(id)?.status).toBe("failed");

        await sendToChild(services, parent, id, "There is room now: carry on.");
        await settled(id);
        // A model answered a turn that carried it: what its parent says next is its own words again.
        await sendToChild(services, parent, id, "Now the results table.");
        await settled(id);
        expect(prompts(turns)).toEqual([expect.stringMatching(/^Add the VFX guards\.\n\n[^]*\n\nThere is room now: carry on\.$/u), "Now the results table."]);
    });

    it("starts a child placed on a runner at once, holding nothing here", async () => {
        const services = daemon(runtime(), {}, spawnServices({}, [{ id: "rig", online: true }], actors, () => box(1)));
        expect(await settled(await spawned(services, go))).toMatchObject({ matched: { status: "completed" } });
        expect((await services.resources.snapshot()).reservedBytes).toBe(0);
    });

    it("reports a child its runtime only warned about as finished", async () => {
        const advisory: AgentEvent = { kind: "error", code: "codex-advisory", message: "Codex couldn't save diagnostic logs to its local database." };
        const id = await spawned(daemon(runtime([], () => [advisory, ...says("Ported.")])), go);
        expect(await settled(id)).toMatchObject({ matched: { status: "completed" } });
        expect(rowOf(id)?.error).toBeUndefined();
    });

    // netd's lines for the processes it killed (memory-records.ts MEMORY_KILLS_FILE), and the kernel's own count. Any kill
    // of the last few minutes used to make a child's dead runtime memory's: a runaway killed elsewhere says nothing of it.
    const SIGKILLED = "Claude Code process terminated by signal SIGKILL";
    it.each<[string, string, "kernel" | "own" | "another's" | undefined, string, RegExp]>([
        ["the kernel's OOM killer moved", SIGKILLED, "kernel", "killed", /ran out of memory/u],
        ["a process of its own was killed for memory", SIGKILLED, "own", "killed", /ran out of memory[^]*cargo/u],
        ["another conversation's process was", SIGKILLED, "another's", "killed", /^Killed from outside/u],
        ["there was memory to spare", "Claude Code process exited with code 143", undefined, "killed", /^Killed from outside/u],
        ["it failed on its own", "Claude Code process exited with code 1", undefined, "failed", /^Claude Code process exited with code 1/u],
    ])("names a dead runtime's cause when %s, with the way back", async (_when, message, kill, status, error) => {
        const root = await mkdtemp(join(tmpdir(), "child-kills-"));
        await mkdir(logsRoot(root), { recursive: true });
        let oomKills = 3;
        const base = spawnServices({}, [], actors, () => box(8, oomKills));
        const body = runtime([], async (input) => {
            oomKills += kill === "kernel" ? 1 : 0;
            if (kill === "own" || kill === "another's") {
                const killed: MemoryKill = { at: Date.now() - 20_000, killer: "netd-guard", pid: 4242, comm: "cargo", rssBytes: 12 * GIB, owner: kill === "own" ? (input.conversationId ?? "") : "calm-otter-x1y2", jobId: "job-7" };
                await writeFile(join(logsRoot(root), MEMORY_KILLS_FILE), `${JSON.stringify(killed)}\n`);
            }
            return fails(message);
        });
        const id = await spawned(daemon(body, { config: unstubbed<Services["config"]>("config", { ...base.config, historyRoot: root }) }, base), go);
        await settled(id);
        expect(rowOf(id)).toMatchObject({ status, error: expect.stringMatching(error) });
    });
});

// 2026-10-20: ten Opus children went onto the one Claude account reading most room and stopped together when its five-hour
// window ran out. Each start asks the fan-out planner (agent/run/spend/budget-planner.ts), which places it or holds it.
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
    // Two Claude accounts with a sliver of their window left, both refused outright while `spent`.
    const budgeted = (body: TurnStarter["stream"], spent = () => false, over: Partial<Services> = {}): Services => {
        // The parent's own turn answered on the lane, so no canary stands in the way: only the budget does.
        FAN_OUT.served(OPUS);
        return daemon(body, {
            claudeStore: unstubbed<Services["claudeStore"]>("claudeStore", {
                // SAFETY: the serviceability facts read only each account's id and label off the store's rows.
                list: async () => ["radarsu", "artur"].map((id) => ({ id, label: `${id}@example.com` })) as Awaited<ReturnType<Services["claudeStore"]["list"]>>,
            }),
            claudeSeats: unstubbed<Services["claudeSeats"]>("claudeSeats", { read: async () => ({}) }),
            accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => ({ radarsu: nearlySpent("radarsu"), artur: nearlySpent("artur") }) }),
            // SAFETY: no routed provider holds an account here; every key the listing reads is an empty list.
            cliProxy: unstubbed<Services["cliProxy"]>("cliProxy", { accounts: async () => ({ codex: [], kimi: [], gemini: [], grok: [] }) as Awaited<ReturnType<Services["cliProxy"]["accounts"]>> }),
            providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", {
                onFile: async () => (spent() ? { claude: ["radarsu", "artur"].map((account) => claudeLimitRefusal({ account, at: Date.now(), resetsAt: S + 3600 })) } : {}),
            }),
            runOuts: { read: async () => ({}), record: async () => {} },
            burnRates: { ready: async () => {}, tokensPerPoint: () => undefined, modelPace: () => undefined, reading: async () => {}, turnEnded: async () => {} },
            headroom: unstubbed<Services["headroom"]>("headroom", { refresh: async () => {} }),
            accountReach: async () => ACCOUNTS_ALL,
            ...over,
        });
    };
    const holdKind = (id: string) => actors.holdings(CHILDREN).get(id)?.startHold?.kind;
    // A runtime whose first turn ends once the gate opens.
    const firstHeld = (turns: TurnInput[], gate: Promise<void>) =>
        runtime(turns, async () => {
            await (turns.length === 1 ? gate : undefined);
            return says("On it.");
        });

    it("starts the first child on an account even short, holds the rest under their own ids across a spent window, and starts them once it reopens", async () => {
        const turns: TurnInput[] = [];
        const gate = gated();
        let spent = false;
        const services = budgeted(firstHeld(turns, gate.promise), () => spent);
        const first = await spawned(services, { prompt: "first", ...OPUS });
        const second = await spawnChild(services, parent, { prompt: "second", ...OPUS });
        expect(second).toMatchObject({ ok: true, held: true });
        const secondId = second.ok ? second.id : "";
        const review = await spawned(services, { prompt: "review", ...OPUS, after: [secondId] });
        spent = true;
        gate.resolve();
        await settled(first);
        await waitFor(() => expect(rowOf(secondId)?.summary).toContain("retry after"), SETTLES);
        expect([holdKind(secondId), holdKind(review)]).toEqual(["lane", "after"]);
        expect(turns).toHaveLength(1);
        spent = false;
        FAN_OUT.reconsider("claude");
        await settled(review);
        expect(turns.map((turn) => [turn.prompt, typeof turn.account])).toEqual([["first", "string"], ["second", "string"], ["review", "string"]]);
    });

    it("gives memory back and keeps the original seat when the window runs out during a memory wait", async () => {
        const turns: TurnInput[] = [];
        let spent = false;
        let ranOut = false;
        const base = spawnServices({}, [], actors);
        const services = budgeted(runtime(turns), () => spent, {
            resources: {
                ...base.resources,
                admit: async (request) => {
                    const answer = await base.resources.admit(request);
                    if (request.forTurn === true && !ranOut) {
                        ranOut = true;
                        spent = true;
                        return { verdict: "run", waitedMs: 20 * 60_000 };
                    }
                    return answer;
                },
            },
        });
        const seats = () => actors.holdings(SEATS).get(parent.conversationId);
        const id = await spawned(services, { prompt: "original brief", ...OPUS });
        await waitFor(() => expect(holdKind(id)).toBe("lane"), SETTLES);
        expect((await base.resources.snapshot()).reservedBytes).toBe(0);
        expect(turns).toEqual([]);
        expect(seats()).toEqual({ live: 1, total: 1 });
        spent = false;
        FAN_OUT.reconsider("claude");
        await settled(id);
        expect(prompts(turns)).toEqual(["original brief"]);
        expect(seats()).toEqual({ live: 0, total: 1 });
    });

    // Handed back with only "no available account", its parent had to go and look up where the task could run.
    it("tells the parent when a start that waited comes back, and what is connected, once every account is spent past its wait", async () => {
        const turns: TurnInput[] = [];
        const gate = gated();
        let refused: readonly string[] = [];
        const services = budgeted(firstHeld(turns, gate.promise), () => false, {
            providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", {
                onFile: async () => ({ claude: refused.map((account) => claudeLimitRefusal({ account, at: Date.now(), resetsAt: S + 72 * 3_600 })) }),
            }),
        });
        const first = await spawned(services, { prompt: "first", ...OPUS });
        const second = await spawned(services, { prompt: "second", ...OPUS });
        refused = ["radarsu", "artur"];
        gate.resolve();
        await settled(first);
        expect(await settled(second)).toMatchObject({ matched: { status: "failed", error: expect.stringMatching(/out of allowance: /u) } });
        expect(turns).toHaveLength(1);
    });

    // The account a start was placed on is the planner's pick, never the parent's: one that ran out while the start waited
    // held it for hours, or refused it for good, beside another with room.
    describe("starts on another account when the one it was placed on ran out", () => {
        // Each child's admission in turn waits twenty minutes for memory, its accounts refused as listed by the end of it.
        const waitingForRoom = (turns: TurnInput[], refusedAfter: (readonly string[])[], resetsAt: number, body = runtime(turns)) => {
            const at = { refused: [] as readonly string[] };
            const { resources } = spawnServices({}, [], actors);
            const services = budgeted(body, () => false, {
                providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", {
                    onFile: async () => ({ claude: at.refused.map((account) => claudeLimitRefusal({ account, at: Date.now(), resetsAt })) }),
                }),
                resources: {
                    ...resources,
                    admit: async (request) => {
                        const answer = await resources.admit(request);
                        const refused = request.forTurn === true ? refusedAfter.shift() : undefined;
                        at.refused = refused ?? at.refused;
                        return refused === undefined ? answer : { verdict: "run", waitedMs: 20 * 60_000 };
                    },
                },
            });
            return { at, services };
        };
        const ranOn = (turns: readonly TurnInput[]) => turns.map((turn) => [turn.prompt, turn.account]);

        it("while it waited for memory, whose reset is past what a child waits for", async () => {
            const turns: TurnInput[] = [];
            const { services } = waitingForRoom(turns, [["radarsu"]], S + 72 * 3_600);
            expect(await settled(await spawned(services, { prompt: "brief", ...OPUS }))).toMatchObject({ matched: { status: "completed" } });
            expect(ranOn(turns)).toEqual([["brief", "artur"]]);
        });

        it("after its lane let it go once, and it is back there waiting", async () => {
            const turns: TurnInput[] = [];
            const gate = gated();
            const { at, services } = waitingForRoom(turns, [[], ["radarsu", "artur"]], S + 3_600, firstHeld(turns, gate.promise));
            const first = await spawned(services, { prompt: "first", ...OPUS });
            const second = await spawned(services, { prompt: "second", ...OPUS });
            gate.resolve();
            await settled(first);
            await waitFor(() => expect(rowOf(second)?.summary).toContain("retry after"), SETTLES);
            at.refused = ["radarsu"];
            FAN_OUT.reconsider("claude");
            await settled(second);
            expect(ranOn(turns)).toEqual([["first", "radarsu"], ["second", "artur"]]);
        });
    });

    // 2026-12-25: with one account run out, four children were moved onto the one their parent had been told to leave alone.
    it("starts a child on an account it may run on: neither one its spawn keeps it off, nor one its parent's reach leaves out", async () => {
        const startedOn = async (spec: Partial<ChildSpawnSpec>, accountReach: Services["accountReach"] = async () => ACCOUNTS_ALL) => {
            const turns: TurnInput[] = [];
            const services = budgeted(runtime(turns), () => false, { accountReach });
            await settled(await spawned(services, { prompt: "go", ...OPUS, ...spec }));
            return turns.map((turn) => [turn.account, turn.postures?.avoidAccounts]);
        };
        expect(await startedOn({ avoidAccounts: ["Radarsu@example.com"] })).toEqual([["artur", ["claude:radarsu"]]]);
        expect(await startedOn({ avoidAccounts: ["artur"] })).toEqual([["radarsu", ["claude:artur"]]]);
        const parentKeepsOff = async (id: string | undefined) => (id === parent.conversationId ? keepingOff(ACCOUNTS_ALL, new Set(["claude:radarsu"])) : ACCOUNTS_ALL);
        expect(await startedOn({}, parentKeepsOff)).toEqual([["artur", undefined]]);
    });

    it("refuses a child kept off an account nobody connected, or off every one it could run on", async () => {
        const turns: TurnInput[] = [];
        const services = budgeted(runtime(turns));
        const start = (avoidAccounts: readonly string[]) => spawnChild(services, parent, { prompt: "go", ...OPUS, avoidAccounts });
        expect(await start(["mian"])).toMatchObject({ ok: false, message: expect.stringMatching(/"mian".*"radarsu@example.com" \(Claude Code\), "artur@example.com" \(Claude Code\)/u) });
        expect(await start(["radarsu", "artur"])).toMatchObject({ ok: false, message: expect.stringContaining("no account this child may run on") });
        expect(turns).toEqual([]);
    });

    // 2026-12-14: a parent moved four children off a spent Gemini onto Kimi in five seconds, and a move never asked the
    // budget, so all four went at once onto a window nothing had measured.
    it("refuses to move a child onto a provider whose accounts cannot carry it, and leaves it where it was", async () => {
        const turns: TurnInput[] = [];
        const gate = gated();
        const services = budgeted(firstHeld(turns, gate.promise));
        const first = await spawned(services, { prompt: "architect 1", ...OPUS });
        const elsewhere = await spawned(services, { prompt: "ws3", ...CURSOR });
        await settled(elsewhere);
        expect(await sendToChild(services, parent, elsewhere, "Carry on.", OPUS)).toMatchObject({ ok: false, message: expect.stringContaining("stays on cursor/composer-2.5") });
        gate.resolve();
        await settled(first);
        expect(prompts(turns)).toEqual(["architect 1", "ws3"]);
    });
});

describe("the fan-out governor", () => {
    it("starts one child on a lane nothing has proven, and the rest once it is answered, but not one cancelled", async () => {
        const turns: TurnInput[] = [];
        const gate = gated();
        const services = daemon(runtime(turns, () => gate.promise.then(() => says("On it."))));
        const first = await spawnChild(services, parent, { prompt: "ws1", ...CURSOR });
        expect(first).not.toHaveProperty("held");
        const second = await spawnChild(services, parent, { prompt: "ws2", ...CURSOR });
        expect(second).toMatchObject({ ok: true, held: true });
        const third = await spawned(services, { prompt: "ws3", ...CURSOR });
        expect(await cancelChild(services, parent, third)).toMatchObject({ ok: true });
        gate.resolve();
        await settled(second.ok ? second.id : "");
        await settled(third);
        expect(prompts(turns)).toEqual(["ws1", "ws2"]);
    });

    // 2026-12-01, ADEMark C1: a lead's children on its own model waited behind a canary, although its own turn had just been
    // answered on that model to ask for them.
    it("starts every child a live parent spawns on its own lane at once, with no canary", async () => {
        const turns: TurnInput[] = [];
        const gate = gated();
        const services = daemon(runtime(turns, () => gate.promise.then(() => says("On it."))));
        const release = liveParent();
        const lead = { ...parent, lane: { provider: "cursor", model: "opus" } };
        for (const prompt of ["ws1", "ws2"]) {
            expect(await spawnChild(services, lead, { prompt, provider: "cursor", model: "claude-opus-5-5" })).not.toHaveProperty("held");
        }
        await waitFor(() => expect(turns).toHaveLength(2), SETTLES);
        gate.resolve();
        release();
    });

    // It was refused as "waiting on the owner's card" and the child started anyway.
    it("keeps a cancel that lands while a held child is being started, which then never starts", async () => {
        const turns: TurnInput[] = [];
        const [answer, gate, rechecked] = [gated(), gated(), gated()];
        let rechecking = false;
        const services = daemon(runtime(turns, () => answer.promise.then(() => says("On it."))), {
            // The held start's own re-check of the records, parked until the cancel is in.
            providerAccounts: async () => {
                if (rechecking) {
                    rechecked.resolve();
                    await gate.promise;
                }
                return [];
            },
        });
        await spawned(services, { prompt: "ws1", ...CURSOR });
        const held = await spawned(services, { prompt: "ws2", ...CURSOR });
        rechecking = true;
        answer.resolve();
        await rechecked.promise;
        expect(await cancelChild(services, parent, held)).toMatchObject({ ok: true });
        gate.resolve();
        expect(await settled(held)).toMatchObject({ matched: { status: "killed" } });
        expect(prompts(turns)).toEqual(["ws1"]);
    });
});

// 2026-10-17: a parent whose children were refused on four providers rescued their work by hand, re-spawning twelve of
// them, because `send` could only continue a child where it was.
describe("moving a child to another provider", () => {
    const REFUSED = "[role_forbidden] Cloud Agent is not available for non-billable admins.";
    const refusedOnCursor = (turns: TurnInput[]) => runtime(turns, (input) => (input.agent === "cursor" ? fails(REFUSED, { code: "account-not-entitled" }) : says("Done on claude.")));

    // Left half-moved by a refused admission, the child's next plain send ran on the new provider, its session forgotten.
    it("runs its next turn there in a fresh session, or stays where it was with its session when that turn cannot start", async () => {
        const turns: TurnInput[] = [];
        const over: SpawnOverrides = { subagentsPerTurn: 1 };
        const { services, finished } = await onFleet((fleet) => conversationTurn(fleet, async function* sessioned(input) {
            turns.push(input);
            yield { kind: "session", sessionId: `${input.agent}-session` };
            yield { kind: "done" };
        }), over);
        const id = await spawned(services, { prompt: "ws3", ...CURSOR });
        await finished(id);
        expect(await sendToChild(services, parent, id, "Carry on.", SONNET)).toMatchObject({ ok: false, message: expect.stringContaining("lifetime budget") });
        over.subagentsPerTurn = 5;
        expect(await sendToChild(services, parent, id, "Carry on.")).toMatchObject({ ok: true });
        await finished(id);
        expect(turns[1]).toMatchObject({ agent: "cursor", model: "composer-2.5", sessionId: "cursor-session" });
        expect(await sendToChild(services, parent, id, "Carry on there.", SONNET)).toMatchObject({ ok: true });
        await finished(id);
        expect(turns[2]).toMatchObject({ prompt: "Carry on there.", agent: "claude", model: "claude-sonnet-4-6" });
        expect(turns[2]?.sessionId).toBeUndefined();
    });

    it("moves itself onto the next of its fallbacks when its account is refused outright", async () => {
        const turns: TurnInput[] = [];
        const id = await spawned(daemon(refusedOnCursor(turns)), { prompt: "ws4", ...CURSOR, fallbacks: [SONNET] });
        await waitFor(() => expect(turns.map((turn) => turn.agent)).toEqual(["cursor", "claude"]), SETTLES);
        expect(turns[1]?.prompt).toContain("[role_forbidden]");
        expect(await settled(id)).toMatchObject({ matched: { status: "completed" } });
    });

    // The refused turn is over and the next one is not filed yet: a cancel here answered that nothing ran, and the move
    // went ahead.
    it("ends as cancelled when its parent cancels it while it is moving, and its next turn never starts", async () => {
        const turns: TurnInput[] = [];
        const [moving, gate] = [gated(), gated()];
        const base = spawnServices({}, [], actors);
        const services = daemon(refusedOnCursor(turns), {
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
        });
        const id = await spawned(services, { prompt: "ws5", ...CURSOR, fallbacks: [SONNET] });
        await moving.promise;
        expect(await cancelChild(services, parent, id)).toMatchObject({ ok: true });
        gate.resolve();
        expect(await settled(id)).toMatchObject({ matched: { status: "killed" } });
        expect(turns).toHaveLength(1);
    });
});

// 2026-10-18: a parent's supervision of its children lived in this process's memory, so after a restart `send`, `answer`
// and `cancel` answered "No such child" and a parked wait answered unknown-target while the child worked on.
describe("a child across a daemon restart", () => {
    const task = { prompt: "Port the parser", description: "Port the parser", ...SONNET };
    // A registry that names the parent (as `over` has it) and every `sub-` child of it.
    const registry = (over: Parameters<typeof conversationEntry>[0] | undefined = {}) =>
        unstubbed<Services["agents"]>("agents", {
            entry: (id: string) => {
                if (id === parent.conversationId) {
                    return over === undefined ? undefined : conversationEntry({ id, ...over });
                }
                return id.startsWith("sub-") ? conversationEntry({ id, identity: { startedBy: childActor(parent.conversationId) } }) : undefined;
            },
        });
    const restartable = async (body?: TurnStarter["stream"], over: Partial<Services> = {}, limits: SpawnOverrides = {}) => {
        const root = await mkdtemp(join(tmpdir(), "spawned-children-"));
        const files = spawnedChildren(root, { warn: () => {} });
        const services = daemon(body, { config: unstubbed<Services["config"]>("config", { historyRoot: root }), agents: registry(), ...over }, spawnServices(limits, [], actors));
        return {
            services,
            files,
            // One child as its file held it when the daemon went down.
            onFile: (id: string, held: Partial<Parameters<typeof files.write>[1]>): void =>
                files.write(id, { parent: parent.conversationId, spec: task, depth: 1, cwd: "", opened: false, startedAt: 1_000, state: "running", turns: 1, at: Date.now(), ...held }),
        };
    };
    // What a restart leaves of this process's memory: nothing. The boot reads the files back, then settles what was cut.
    const boot = async (services: Services, files: { readonly list: () => Promise<unknown> }, between?: () => Promise<void> | void) => {
        await files.list();
        resetSubagents(actors);
        resetChildrenForTest(actors);
        const [restoring, cut] = await readKinds(services, [spawnedChildrenInFlight, cutChildrenInFlight]);
        await restoring?.recover(RESUMES);
        await between?.();
        await cut?.recover(RESUMES);
    };

    it("is reachable again: its ending answers a wait naming it, counts as handed over to a wait on any, and a send continues it", async () => {
        const turns: TurnInput[] = [];
        const { services, files } = await restartable(runtime(turns, () => says("Ported.")));
        const id = await spawned(services, task);
        await settled(id);
        await boot(services, files);
        expect(await waitForSubagent(actors, parent.conversationId, { until: ["finished"], timeoutMs: 100 })).toMatchObject({ outcome: "unknown-target" });
        expect(await settled(id)).toMatchObject({ matched: { status: "completed", summary: "Ported.", description: "Port the parser" } });
        expect(childReportOf(actors, id)).toBe("Ported.");
        expect(await sendToChild(services, parent, id, "also the lexer")).toMatchObject({ ok: true });
        await waitFor(() => expect(prompts(turns)).toEqual(["Port the parser", "also the lexer"]), SETTLES);
        expect(turns[1]).toMatchObject({ conversationId: id, agent: "claude", model: "claude-sonnet-4-6", isolated: true, unattended: true });
    });

    it("whose turn the restart cut and nothing resumed stays stopped, said on its row, its file and to its parent", async () => {
        const { services, files, onFile } = await restartable();
        onFile("sub-cut", { opened: true });
        await boot(services, files, () => expect(rowOf("sub-cut")?.status).toBe("pending"));
        expect(rowOf("sub-cut")?.status).toBe("failed");
        expect(told).toEqual([expect.stringContaining("stays stopped")]);
        expect(await files.list()).toMatchObject([{ id: "sub-cut", state: "settled", ending: { status: "failed" } }]);
    });

    it("whose cut turn came back is followed to its end, and its report reaches the parent's wait", async () => {
        const gate = gated();
        const { services, files, onFile } = await restartable(runtime([], () => gate.promise.then(() => says("Ported after the restart."))));
        onFile("sub-resumed", {});
        // The turn journal resumes it, as the boot does once the records are back.
        await boot(services, files, () => void services.turns.run({ conversationId: "sub-resumed", prompt: "Port the parser" }));
        expect(rowOf("sub-resumed")?.status).toBe("running");
        expect(told).toEqual([]);
        gate.resolve();
        expect(await settled("sub-resumed")).toMatchObject({ matched: { status: "completed", summary: "Ported after the restart." } });
    });

    // It had read nothing and spent nothing, so it does not stay stopped until its parent sends it "carry on".
    it("whose brief no model had read when the restart cut it starts again by itself, from its task", async () => {
        const turns: TurnInput[] = [];
        const { services, files, onFile } = await restartable(runtime(turns));
        onFile("sub-unread", { briefRead: false });
        await boot(services, files);
        expect(await settled("sub-unread")).toMatchObject({ matched: { status: "completed" } });
        expect(prompts(turns)).toEqual(["Port the parser"]);
        expect(told).toHaveLength(1);
        expect(await files.list()).toMatchObject([{ state: "settled", briefRead: true }]);
    });

    // 2026-12-26: a child 90 minutes in its wait for memory had no conversation yet, and the restart struck it off as gone.
    it("still waiting for memory to open its conversation when the restart cut it starts again by itself", async () => {
        const turns: TurnInput[] = [];
        const known = registry();
        const agents = unstubbed<Services["agents"]>("agents", { entry: (id: string) => (id === "sub-waiting" ? undefined : known.entry(id)) });
        const { services, files, onFile } = await restartable(runtime(turns), { agents });
        onFile("sub-waiting", { opened: false, briefRead: false });
        await boot(services, files);
        expect(await settled("sub-waiting")).toMatchObject({ matched: { status: "completed" } });
        expect(prompts(turns)).toEqual(["Port the parser"]);
    });

    it("refused for room before its first turn still opens on its brief when sent on after a restart", async () => {
        const turns: TurnInput[] = [];
        const { services, files, onFile } = await restartable(runtime(turns));
        onFile("sub-refused", { state: "settled", briefRead: false, ending: { status: "failed", at: Date.now() } });
        await boot(services, files);
        await sendToChild(services, parent, "sub-refused", "There is room now: carry on.");
        await waitFor(() => expect(prompts(turns)).toEqual([expect.stringMatching(/^Port the parser\n[^]*carry on\.$/u)]), SETTLES);
        await settled("sub-refused");
    });

    // 2026-11-07: a booked Continue made a parent's record unreadable to one build, whose boot read the parent as gone and
    // struck its four subagents off for good; the build that read the record again found none of them its own.
    it("whose parent's record this build cannot read stays on file unrestored, and comes back with the build that reads it", async () => {
        const { services, files, onFile } = await restartable();
        onFile("sub-kept", {});
        const unreadable = unstubbed<Services>("services", {
            ...services,
            agents: unstubbed<Services["agents"]>("agents", { entry: (id: string) => (id === "sub-kept" ? conversationEntry({ id, identity: { startedBy: childActor(parent.conversationId) } }) : undefined) }),
            conversationUnits: unstubbed<Services["conversationUnits"]>("conversationUnits", { owners: { has: (id: string) => id === parent.conversationId, any: () => true, recreated: false } }),
        });
        await boot(unreadable, files);
        expect(rowOf("sub-kept")).toBeUndefined();
        expect(await files.list()).toMatchObject([{ id: "sub-kept", state: "running" }]);
        await boot(services, files, () => expect(rowOf("sub-kept")?.status).toBe("pending"));
    });

    it("strikes off a child whose parent was archived", async () => {
        const { services, files, onFile } = await restartable(undefined, { agents: registry({ archivedAt: 5 }) });
        onFile("sub-orphan", { state: "settled" });
        await boot(services, files);
        expect(listSubagentSessions(actors)).toEqual([]);
        expect(await files.list()).toEqual([]);
    });

    // 2026-10-20: a second ledger of pauses told the parent "a restart drops that booking" while the re-run's hold had come
    // back with the restart, and nothing watched the restored pause.
    it.each([
        ["with its re-run booked again is paused on the same watch: its parent hears nothing until the re-run is dropped", true],
        ["with no re-run back stays stopped", false],
    ])("paused %s, and it is said once", async (_what, booked) => {
        const { services, files, onFile } = await restartable();
        onFile("sub-paused", { state: "paused", pausedOn: "You've hit your usage limit." });
        // The re-run it booked comes back with its conversation's entry (limit-hold.ts).
        const reopensAt = Math.ceil(Date.now() / 1_000) + 2 * 60 * 60;
        const comesBack = async () => {
            await actors.send("sub-paused", { kind: "turn-held", held: { input: { conversationId: "sub-paused", prompt: "Port the parser" }, reason: "limit", ran: true, reopensAt } }).settled;
            jest.useFakeTimers();
        };
        await boot(services, files, booked ? comesBack : undefined);
        if (booked) {
            expect([rowOf("sub-paused")?.status, told]).toEqual(["paused", []]);
            expect(await files.list()).toMatchObject([{ state: "paused" }]);
            await actors.send("sub-paused", { kind: "resume-dropped" }).settled;
            jest.advanceTimersByTime(5_000);
        }
        expect(rowOf("sub-paused")).toMatchObject({ status: "failed", error: expect.stringContaining("You've hit your usage limit.") });
        expect(told).toEqual([expect.stringContaining("stays stopped")]);
        expect(await files.list()).toMatchObject([{ state: "settled", ending: { status: "failed" } }]);
    });

    it("counts the turns its parent spent before the restart against the lifetime budget", async () => {
        const { services, files, onFile } = await restartable(undefined, {}, { subagentsPerTurn: 3 });
        onFile("sub-spent", { state: "settled", turns: 3 });
        await boot(services, files);
        expect(await spawnChild(services, parent, { prompt: "more", ...SONNET })).toMatchObject({ ok: false, message: expect.stringContaining("lifetime budget") });
    });
});

describe("a child spawned with a result schema", () => {
    const schema = {
        type: "object",
        properties: { verdict: { type: "string", enum: ["real", "false-positive"] }, line: { type: "integer" } },
        required: ["verdict", "line"],
        additionalProperties: false,
    };
    const verify = { prompt: "Verify finding 3", ...SONNET, result: { schema } };
    const REAL = { verdict: "real", line: 41 };

    // 2026-12-22, `onion-ekt2`: Gemini handed its finished page in and was refused for capacity on its closing words; the
    // parent read a failure with no value and went looking for the page by hand.
    it.each([
        ["finishes", "completed", says("It is real: the bound is off by one.")],
        ["fails after it", "failed", [{ kind: "delta", text: '```json\n{"verdict": "false-positive", "line": 7}\n```' }, { kind: "text_end" }, ...fails("No capacity available for this model")] as const],
    ] as const)("is told the contract after its task, and its tool's value is what a wait hands over when its turn %s", async (_how, status, events) => {
        const turns: TurnInput[] = [];
        const gate = gated();
        const services = daemon(runtime(turns, () => gate.promise.then(() => events)));
        const id = await spawned(services, verify);
        await waitFor(() => expect(turns).toHaveLength(1), SETTLES);
        expect(turns[0]?.prompt).toMatch(/^Verify finding 3\n\n---\n/u);
        const door = childResultDoor(services, id);
        expect(door?.take({ verdict: "maybe", line: 3 })).toHaveProperty("error");
        expect(door?.take(REAL)).toEqual({ value: REAL });
        gate.resolve();
        expect(await settled(id)).toMatchObject({ matched: { status } });
        expect(childResultOf(actors, id)).toEqual({ value: REAL });
        expect(childTurnResult(actors, id, "Closing.", status === "completed")).toEqual({ value: REAL });
    });

    it.each<[string, readonly AgentEvent[], unknown]>([
        ["the JSON value its last message ends on", says('Checked.\n```json\n{"verdict": "false-positive", "line": 7}\n```'), { value: { verdict: "false-positive", line: 7 } }],
        ["why there is none", says("Looks fine to me."), { error: expect.any(String) }],
        ["nothing off a failed turn's words", [{ kind: "delta", text: '{"verdict": "real", "line": 7}' }, { kind: "text_end" }, ...fails("No capacity")], undefined],
    ])("that never calls its tool is read for %s", async (_what, events, result) => {
        const id = await spawned(daemon(runtime([], () => events)), verify);
        await settled(id);
        expect(childResultOf(actors, id)).toEqual(result as never);
    });

    it("is refused before anything starts when the schema reaches past the subset, and a child without one gets no result door", async () => {
        const services = daemon();
        expect(await spawnChild(services, parent, { ...verify, result: { schema: { type: "string", pattern: "^x+$" } } })).toMatchObject({ ok: false, message: expect.stringContaining("pattern") });
        expect(listSubagentSessions(actors)).toEqual([]);
        const id = await spawned(services, { prompt: "go", ...SONNET });
        expect(childResultDoor(services, id)).toBeUndefined();
        await settled(id);
    });
});
