import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionOwedAnswer, ExtensionProblem } from "@intentic/sandbox-contract/protocol/raw/extension-problems";
import { fixAttemptId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { MessageReceipt } from "@intentic/sandbox-contract/schemas/agent";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { account, memoryBlocks } from "../../blocks/blocks-slice.testing.js";
import type { Services } from "../../composition.js";
import { recordExtensionConversation } from "../runtime/extension-conversations.js";
import type { FindingsNight } from "./findings-night.js";
import { everyFindingAtOnce, memoryNight } from "./findings-slice.testing.js";
import { type AttemptTurn, createProblems, type ProblemSource } from "./problems.js";

/* What a press on a problem does, whichever extension found it, and what the sandbox starts on by itself: over every
   source together, three at once and twelve a day, the day counted across restarts. */

const NO_ATTENTION = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
const agent = (id: string, over: Partial<AgentSummary> = {}): AgentSummary => ({ id, status: "running", provider: "claude", harness: "native", attention: { ...NO_ATTENTION }, updatedAt: 1_000, ...over });

const problem = (id: string, over: Partial<ExtensionProblem> = {}): ExtensionProblem => ({ id, title: `Fix ${id}`, brief: `the whole brief of ${id}`, nudge: "carry on", outside: "GitHub", ...over });

const FORGE: ProblemSource = { id: "intentic.forge-inbox", extension: "intentic.forge-inbox", job: "forge-fix" };
const HEALTH: ProblemSource = { id: "intentic.product-health", extension: "intentic.product-health", job: "product-health-fix" };

const minutesAgo = (minutes: number): number => Date.now() - minutes * 60_000;

type OwedRow = NonNullable<ExtensionOwedAnswer["owed"]>[number];

const world = (options: { readonly historyRoot?: string; readonly night?: FindingsNight } = {}) => {
    const historyRoot = options.historyRoot ?? mkdtempSync(join(tmpdir(), "problems-"));
    const live = new Map<string, AgentSummary>();
    const archived: string[] = [];
    const calls: string[] = [];
    const said: AttemptTurn[] = [];
    const owed: Record<string, OwedRow[] | undefined> = {};
    const blocks = memoryBlocks();
    const offLadder = new Set<string>();
    const heard: { readonly kind: string; readonly listener: () => void }[] = [];
    // What a start answers with instead of opening the conversation, by id; undefined opens it after all.
    const answers: Record<string, () => Promise<MessageReceipt | undefined>> = {};
    const needsNone = new Set<string>();
    // What a source says of a problem beyond its id, once asked for it whole.
    const known: Record<string, Partial<ExtensionProblem>> = {};
    let keepsAttempt: string | undefined;
    const services = unstubbed<Services>("services", {
        agents: unstubbed<Services["agents"]>("agents", { list: () => [...live.values()], ids: () => [...live.keys(), ...archived] }),
        blocks,
        config: { historyRoot } as Services["config"],
        events: unstubbed<Services["events"]>("events", { subscribe: ((kind: string, listener: () => void) => heard.push({ kind, listener })) as never }),
        logger: { info: () => undefined, warn: () => undefined } as never,
    });
    const problems = createProblems({
        services,
        night: options.night ?? everyFindingAtOnce(),
        stop: async (id) => void calls.push(`stop ${id}`),
        archive: async (id) => {
            calls.push(`archive ${id}`);
            if (keepsAttempt === undefined) {
                live.delete(id);
                archived.push(id);
            }
            return keepsAttempt;
        },
        onLadder: async (job) => !offLadder.has(job),
        owed: async (source) => owed[source.job],
        open: async (_source, id) => (needsNone.has(id) ? undefined : problem(id, known[id])),
        say: async (source, turn) => {
            const answer = await answers[turn.conversationId]?.();
            if (answer !== undefined) {
                return answer;
            }
            await recordExtensionConversation(historyRoot, turn.conversationId, source.extension);
            return say(turn);
        },
        passDelayMs: 1,
    });
    const say = async (turn: AttemptTurn): Promise<MessageReceipt> => {
        calls.push(`say ${turn.conversationId}`);
        said.push(turn);
        live.set(turn.conversationId, agent(turn.conversationId));
        return { delivered: "started", run: `run-${said.length}` };
    };
    // What a source finds: its problems by how many minutes ago each last moved, and a word that they moved.
    const finds = (source: ProblemSource, found: Readonly<Record<string, number>>): void => {
        owed[source.job] = Object.entries(found).map(([id, minutes]) => ({ id, since: Date.now() - minutes * 60_000 }));
        problems.owedChanged(source);
    };
    return {
        problems,
        finds,
        blocks,
        historyRoot,
        live,
        archived,
        calls,
        said,
        owed,
        offLadder,
        answers,
        needsNone,
        known,
        press: (of: ExtensionProblem, mode?: "continue" | "start-over", as = say) => problems.start(of, "forge-fix", mode, as),
        keep: (why: string) => (keepsAttempt = why),
        settle: (kind = "run.settled") => heard.filter((each) => each.kind === kind).forEach(({ listener }) => listener()),
        started: () => said.map(({ conversationId }) => conversationId),
    };
};

describe("a press", () => {
    test("with nobody on the problem opens attempt 1 with the brief, isolated, under the job, marked as carrying outside words", async () => {
        const { press, said } = world();
        expect(await press(problem("forge-1"))).toEqual({ kind: "started", conversationId: "forge-1", attempt: 1 });
        expect(said).toEqual([{ conversationId: "forge-1", prompt: "the whole brief of forge-1", title: "Fix forge-1", isolated: true, job: "forge-fix", outsideWake: "GitHub" }]);
    });

    test.each<[string, Partial<AgentSummary>, string]>([
        // A second press used to send the opening prompt into the same session.
        ["that ended carries on in it with the nudge", { status: "error", failure: "no capacity" }, "carry on"],
        // It never saw a word of its task, so "carry on" would name nothing.
        ["turned away before it started sends the whole brief again", { status: "error", failureCode: "sandbox-memory-low" }, "the whole brief of forge-1"],
    ])("on an attempt %s, under the title it has", async (_how, was, prompt) => {
        const { press, said, live } = world();
        live.set("forge-1", agent("forge-1", was));
        expect(await press(problem("forge-1"))).toMatchObject({ kind: "started", conversationId: "forge-1", attempt: 1 });
        expect(said).toEqual([expect.objectContaining({ prompt })]);
        expect(said[0]).not.toHaveProperty("title");
    });

    // Stop before archive, since the archive refuses a running conversation; then the next number, past the archive.
    test("that starts over stops the running attempt, files it away and opens the next under its number, the title cut to fit", async () => {
        const { press, said, live, calls } = world();
        live.set("forge-1", agent("forge-1"));
        const second = fixAttemptId("forge-1", 2);
        expect(await press(problem("forge-1", { title: "x".repeat(90) }), "start-over")).toEqual({ kind: "started", conversationId: second, attempt: 2 });
        expect(calls).toEqual(["stop forge-1", "archive forge-1", `say ${second}`]);
        expect(said[0]?.title).toHaveLength(80);
    });

    test("on an attempt landed or filed away opens the next one", async () => {
        const { press, live, archived } = world();
        live.set("forge-1", agent("forge-1", { status: "landed" }));
        archived.push("forge-2");
        expect(await press(problem("forge-1"))).toMatchObject({ conversationId: fixAttemptId("forge-1", 2) });
        expect(await press(problem("forge-2"))).toMatchObject({ conversationId: fixAttemptId("forge-2", 2) });
    });

    test("on an attempt still in play starts nothing, and says why in the stance's own words", async () => {
        const { press, live, calls } = world();
        live.set("forge-1", agent("forge-1", { status: "awaiting", attention: { ...NO_ATTENTION, question: true } }));
        expect(await press(problem("forge-1"))).toMatchObject({ kind: "busy", conversationId: "forge-1", reason: expect.stringContaining("asked you something") });
        expect(calls).toEqual([]);
    });

    test("whose words went into a turn already there is busy; one the sandbox will not start, or whose earlier attempt it will not file away, is refused in its words", async () => {
        const { press, live, keep } = world();
        expect(await press(problem("forge-1"), undefined, async () => ({ delivered: "steered" }))).toMatchObject({ kind: "busy", conversationId: "forge-1" });
        const refuse = async (): Promise<never> => {
            throw new Error("no model can serve");
        };
        expect(await press(problem("forge-1"), undefined, refuse)).toEqual({ kind: "refused", reason: "no model can serve" });
        live.set("forge-2", agent("forge-2", { status: "stopped" }));
        keep("it is still stopping");
        expect(await press(problem("forge-2"), "start-over")).toEqual({ kind: "refused", reason: "The earlier attempt could not be set aside: it is still stopping" });
    });

    test("twice at once opens one attempt, not two", async () => {
        const { press, said } = world();
        const both = await Promise.all([press(problem("forge-1")), press(problem("forge-1"))]);
        expect(both.map(({ kind }) => kind)).toEqual(["started", "busy"]);
        expect(said).toHaveLength(1);
    });
});

describe("the starts nobody pressed for", () => {
    test("the newest across every source, three at once between them all, the next once one ends", async () => {
        const { finds, live, started, settle } = world();
        finds(FORGE, { "forge-1": 40, "forge-2": 10 });
        finds(HEALTH, { "health-1": 30, "health-2": 20 });
        await waitFor(() => expect(started()).toEqual(["forge-2", "health-2", "health-1"]), SETTLES);
        // Its fix held for review: room for the one left, whichever source's it is.
        live.set("health-2", agent("health-2", { status: "ready" }));
        settle();
        await waitFor(() => expect(started()).toEqual(["forge-2", "health-2", "health-1", "forge-1"]), SETTLES);
    });

    // (2026-12-23) Heard while the pass was still starting agents, before it knew one was left waiting: nothing woke it again.
    test("an agent that ends while a pass is still starting others makes room for the one that pass leaves waiting", async () => {
        const { finds, live, started, settle, answers } = world();
        answers["forge-3"] = async () => {
            live.set("forge-1", agent("forge-1", { status: "ready" }));
            settle();
            return undefined;
        };
        finds(FORGE, { "forge-1": 1, "forge-2": 2, "forge-3": 3, "forge-4": 4 });
        await waitFor(() => expect(started()).toEqual(["forge-1", "forge-2", "forge-3", "forge-4"]), SETTLES);
    });

    test("an agent somebody pressed for takes the room as one started here does; anybody else's conversation does not", async () => {
        const { problems, finds, live, started, historyRoot } = world();
        await recordExtensionConversation(historyRoot, "health-9", HEALTH.extension);
        live.set("health-9", agent("health-9"));
        live.set("quiet-otter-x1", agent("quiet-otter-x1"));
        finds(HEALTH, {});
        finds(FORGE, { "forge-1": 1, "forge-2": 2, "forge-3": 3 });
        await problems.pass();
        expect(started()).toEqual(["forge-1", "forge-2"]);
    });

    test("twelve a day over every source together, counted across a restart", async () => {
        const before = world();
        const { historyRoot } = before;
        for (let each = 1; each <= 11; each += 1) {
            before.finds(FORGE, { [`forge-${each}`]: 0 });
            await before.problems.pass();
            before.live.set(`forge-${each}`, agent(`forge-${each}`, { status: "ready" }));
        }
        expect(before.said).toHaveLength(11);
        // The daemon starts again: another source finds two problems, and the day has one start left.
        const after = world({ historyRoot });
        after.finds(HEALTH, { "health-1": 1, "health-2": 2 });
        await after.problems.pass();
        expect(after.started()).toEqual(["health-1"]);
        // A person's press is held to none of it.
        expect(await after.press(problem("health-2"))).toMatchObject({ kind: "started" });
    });

    // Pipelines: main's repair and every other fix are two jobs of one extension, so two switches.
    test("each job by its own place on the ladder: one on no rung is not asked, and one whose backend serves none is forgotten", async () => {
        const { problems, finds, owed, offLadder, started, said } = world();
        offLadder.add(FORGE.job);
        finds(FORGE, { "forge-1": 0 });
        finds({ ...FORGE, job: "forge-triage" }, { "forge-2": 0 });
        problems.owedChanged(HEALTH);
        await problems.pass();
        expect(said.map(({ conversationId, job }) => [conversationId, job])).toEqual([["forge-2", "forge-triage"]]);
        // Placed on a rung, the job's problem starts at the next look; the forgotten one is asked no more until it speaks.
        offLadder.clear();
        owed[HEALTH.job] = [{ id: "health-1", since: Date.now() }];
        await problems.pass();
        expect(started()).toEqual(["forge-2", "forge-1"]);
    });

    test("a problem that needs no agent after all, or one the sandbox will not start, leaves its room to the next", async () => {
        const { problems, finds, started, needsNone, answers } = world();
        needsNone.add("forge-1");
        answers["forge-2"] = async () => {
            throw new Error("no model can serve");
        };
        finds(FORGE, { "forge-1": 1, "forge-2": 2, "forge-3": 3, "forge-4": 4, "forge-5": 5 });
        await problems.pass();
        expect(started()).toEqual(["forge-3", "forge-4", "forge-5"]);
    });
});

describe("a problem somebody blocked brought", () => {
    const mallory = account(66, { shown: "mallory" });
    const block = (blocks: ReturnType<typeof world>["blocks"]) => blocks.add({ kind: "person" }, { all: [{ name: mallory.name, value: mallory.value }], kind: "spam", why: "Only links." });

    test("starts no agent by itself and takes nobody's room; lifting the block owes it one again", async () => {
        const { problems, owed, started, settle, blocks } = world();
        const { id } = await block(blocks);
        const since = minutesAgo(1);
        owed[FORGE.job] = [
            ...[1, 2, 3, 4].map((each) => ({ id: `forge-${each}`, since, title: `Links ${each}`, parameters: [mallory] })),
            { id: "forge-9", since: minutesAgo(9), title: "A bug", parameters: [account(1)] },
        ];
        problems.owedChanged(FORGE);
        await problems.pass();
        expect(started()).toEqual(["forge-9"]);
        expect((await blocks.list())[0]).toMatchObject({ id, stopped: 4 });
        // Asked again on the next look, each is still one input stopped once.
        await problems.pass();
        expect((await blocks.list())[0]).toMatchObject({ stopped: 4 });
        await blocks.lift({ kind: "person" }, id);
        settle("block.lifted");
        await waitFor(() => expect(started()).toEqual(["forge-9", "forge-1", "forge-2"]), SETTLES);
    });

    test("is caught where its source says who brought it only with the whole of it", async () => {
        const { problems, finds, started, known, blocks } = world();
        await block(blocks);
        known["forge-1"] = { parameters: [mallory] };
        finds(FORGE, { "forge-1": 1 });
        await problems.pass();
        expect(started()).toEqual([]);
    });

    test("is still a person's to press on, and the agent they put on it may flag whoever brought it", async () => {
        const { press, started, blocks } = world();
        await block(blocks);
        expect(await press(problem("forge-1", { parameters: [mallory, account(1)] }))).toMatchObject({ kind: "started" });
        expect(started()).toEqual(["forge-1"]);
        expect((await blocks.flaggable("forge-1")).map(({ value }) => value)).toEqual(["66", "1"]);
    });
});

test("what was found waits for the night, an urgent one starts at once, and a press on the night starts the rest", async () => {
    const night = memoryNight();
    const { problems, owed, started, live } = world({ night });
    owed["forge-fix"] = [
        { id: "forge-1", since: minutesAgo(3), title: "An issue" },
        { id: "forge-2", since: minutesAgo(2), title: "A failing pull request", urgent: true },
        // An attempt was made at it, so it is nobody's to start and nothing to show.
        { id: "forge-3", since: minutesAgo(1) },
    ];
    live.set("forge-3", agent("forge-3", { status: "idle" }));
    problems.owedChanged(FORGE);
    await waitFor(() => expect(started()).toEqual(["forge-2"]), SETTLES);
    expect((await night.view()).waiting).toMatchObject([{ id: "forge-1", title: "An issue", source: "intentic.forge-inbox" }]);
    await night.startNow();
    await waitFor(() => expect(started()).toEqual(["forge-2", "forge-1"]), SETTLES);
});
