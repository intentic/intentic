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

const world = (options: { readonly historyRoot?: string } = {}) => {
    const historyRoot = options.historyRoot ?? mkdtempSync(join(tmpdir(), "problems-"));
    const live = new Map<string, AgentSummary>();
    const archived: string[] = [];
    const calls: string[] = [];
    const said: AttemptTurn[] = [];
    const owed: Record<string, OwedRow[] | undefined> = {};
    const blocks = memoryBlocks();
    const offLadder = new Set<string>();
    const settled: (() => void)[] = [];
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
        events: unstubbed<Services["events"]>("events", { subscribe: ((_kind: string, listener: () => void) => settled.push(listener)) as never }),
        logger: { info: () => undefined, warn: () => undefined } as never,
    });
    const problems = createProblems({
        services,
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
    return {
        problems,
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
        settle: () => settled.forEach((listener) => listener()),
        started: () => said.map(({ conversationId }) => conversationId),
    };
};

describe("a press", () => {
    test("with nobody on the problem opens attempt 1 with the brief, isolated, under the job, marked as carrying outside words", async () => {
        const { press, said } = world();
        expect(await press(problem("forge-1"))).toEqual({ kind: "started", conversationId: "forge-1", attempt: 1 });
        expect(said).toEqual([{ conversationId: "forge-1", prompt: "the whole brief of forge-1", title: "Fix forge-1", isolated: true, job: "forge-fix", outsideWake: "GitHub" }]);
    });

    // A second press used to send the opening prompt into the same session.
    test("on an attempt that ended carries on in it with the nudge, keeping its title", async () => {
        const { press, said, live } = world();
        live.set("forge-1", agent("forge-1", { status: "error", failure: "no capacity" }));
        expect(await press(problem("forge-1"))).toMatchObject({ kind: "started", conversationId: "forge-1", attempt: 1 });
        expect(said[0]).toMatchObject({ prompt: "carry on" });
        expect(said[0]).not.toHaveProperty("title");
    });

    // It never saw a word of its task, so "carry on" would name nothing.
    test("on an attempt turned away before it started sends the whole brief again, under the title it has", async () => {
        const { press, said, live } = world();
        live.set("forge-1", agent("forge-1", { status: "error", failureCode: "sandbox-memory-low" }));
        expect(await press(problem("forge-1"))).toMatchObject({ kind: "started", conversationId: "forge-1" });
        expect(said[0]).toMatchObject({ prompt: "the whole brief of forge-1" });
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
        const { problems, owed, live, started, settle } = world();
        owed[FORGE.job] = [
            { id: "forge-1", since: minutesAgo(40) },
            { id: "forge-2", since: minutesAgo(10) },
        ];
        owed[HEALTH.job] = [
            { id: "health-1", since: minutesAgo(30) },
            { id: "health-2", since: minutesAgo(20) },
        ];
        problems.owedChanged(FORGE);
        problems.owedChanged(HEALTH);
        await waitFor(() => expect(started()).toEqual(["forge-2", "health-2", "health-1"]), SETTLES);
        // Its fix held for review: room for the one left, whichever source's it is.
        live.set("health-2", agent("health-2", { status: "ready" }));
        settle();
        await waitFor(() => expect(started()).toEqual(["forge-2", "health-2", "health-1", "forge-1"]), SETTLES);
    });

    // (2026-12-23) Heard while the pass was still starting agents, before it knew one was left waiting: nothing woke it again.
    test("an agent that ends while a pass is still starting others makes room for the one that pass leaves waiting", async () => {
        const { problems, owed, live, started, settle, answers } = world();
        owed[FORGE.job] = [1, 2, 3, 4].map((each) => ({ id: `forge-${each}`, since: minutesAgo(each) }));
        answers["forge-3"] = async () => {
            live.set("forge-1", agent("forge-1", { status: "ready" }));
            settle();
            return undefined;
        };
        problems.owedChanged(FORGE);
        await waitFor(() => expect(started()).toEqual(["forge-1", "forge-2", "forge-3", "forge-4"]), SETTLES);
    });

    test("an agent somebody pressed for takes the room as one started here does; anybody else's conversation does not", async () => {
        const { problems, owed, live, started, historyRoot } = world();
        await recordExtensionConversation(historyRoot, "health-9", HEALTH.extension);
        live.set("health-9", agent("health-9"));
        live.set("quiet-otter-x1", agent("quiet-otter-x1"));
        owed[HEALTH.job] = [];
        owed[FORGE.job] = [1, 2, 3].map((each) => ({ id: `forge-${each}`, since: minutesAgo(each) }));
        problems.owedChanged(HEALTH);
        problems.owedChanged(FORGE);
        await problems.pass();
        expect(started()).toEqual(["forge-1", "forge-2"]);
    });

    test("twelve a day over every source together, counted across a restart", async () => {
        const before = world();
        const { historyRoot } = before;
        for (let each = 1; each <= 11; each += 1) {
            before.owed[FORGE.job] = [{ id: `forge-${each}`, since: Date.now() }];
            before.problems.owedChanged(FORGE);
            await before.problems.pass();
            before.live.set(`forge-${each}`, agent(`forge-${each}`, { status: "ready" }));
        }
        expect(before.said).toHaveLength(11);
        // The daemon starts again: another source finds two problems, and the day has one start left.
        const after = world({ historyRoot });
        after.owed[HEALTH.job] = [
            { id: "health-1", since: minutesAgo(1) },
            { id: "health-2", since: minutesAgo(2) },
        ];
        after.problems.owedChanged(HEALTH);
        await after.problems.pass();
        expect(after.started()).toEqual(["health-1"]);
        // A person's press is held to none of it.
        expect(await after.press(problem("health-2"))).toMatchObject({ kind: "started" });
    });

    test("a source whose job is on no rung is not asked, and one whose backend serves none is forgotten", async () => {
        const { problems, owed, offLadder, started } = world();
        offLadder.add(FORGE.job);
        owed[FORGE.job] = [{ id: "forge-1", since: Date.now() }];
        problems.owedChanged(FORGE);
        problems.owedChanged(HEALTH);
        await problems.pass();
        expect(started()).toEqual([]);
        // Placed on a rung, its next word starts it; the other is asked no more until it speaks.
        offLadder.clear();
        owed[HEALTH.job] = [{ id: "health-1", since: Date.now() }];
        await problems.pass();
        expect(started()).toEqual(["forge-1"]);
    });

    // Pipelines: main's repair and every other fix are two jobs, so two switches.
    test("one extension's two jobs are two sources, each by its own place on the ladder", async () => {
        const { problems, owed, offLadder, started, said } = world();
        const other: ProblemSource = { ...FORGE, job: "forge-triage" };
        offLadder.add(FORGE.job);
        owed[FORGE.job] = [{ id: "forge-1", since: Date.now() }];
        owed[other.job] = [{ id: "forge-2", since: Date.now() }];
        problems.owedChanged(FORGE);
        problems.owedChanged(other);
        await problems.pass();
        expect(started()).toEqual(["forge-2"]);
        expect(said[0]?.job).toBe("forge-triage");
        offLadder.clear();
        await problems.pass();
        expect(started()).toEqual(["forge-2", "forge-1"]);
    });

    test("a problem that needs no agent after all, or one the sandbox will not start, leaves its room to the next", async () => {
        const { problems, owed, started, needsNone, answers } = world();
        owed[FORGE.job] = [1, 2, 3, 4, 5].map((each) => ({ id: `forge-${each}`, since: minutesAgo(each) }));
        needsNone.add("forge-1");
        answers["forge-2"] = async () => {
            throw new Error("no model can serve");
        };
        problems.owedChanged(FORGE);
        await problems.pass();
        expect(started()).toEqual(["forge-3", "forge-4", "forge-5"]);
    });
});

describe("a problem somebody blocked brought", () => {
    const mallory = account(66, { shown: "mallory" });
    const block = (blocks: ReturnType<typeof world>["blocks"]) => blocks.add({ kind: "person" }, { all: [{ name: mallory.name, value: mallory.value }], kind: "spam", why: "Only links." });

    test("starts no agent by itself and takes nobody's room; lifting the block owes it one again", async () => {
        const { problems, owed, started, blocks } = world();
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
        await problems.pass();
        expect(started()).toEqual(["forge-9", "forge-1", "forge-2"]);
    });

    test("is caught where its source says who brought it only with the whole of it", async () => {
        const { problems, owed, started, known, blocks } = world();
        await block(blocks);
        known["forge-1"] = { parameters: [mallory] };
        owed[FORGE.job] = [{ id: "forge-1", since: minutesAgo(1) }];
        problems.owedChanged(FORGE);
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
