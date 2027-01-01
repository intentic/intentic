import { IN_MEMORY } from "@intentic/base/sqlite";
import { ARTIFACTS_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { TranscriptPatch, TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { clipTitle } from "@intentic/sandbox-contract/ids/conversation-ids";
import { AgentTurnSchema } from "@intentic/sandbox-contract/schemas/agent";
import { applyTranscriptPatch } from "@intentic/sandbox-contract/transcript-fold";
import { waitFor } from "@intentic/testing/bun";
import { beginTurn } from "../../../../conversations/actor/conversation-actors.testing.js";
import { type AttachEntry, type AttachHead, turnRunOf } from "../../../../conversations/actor/conversation-holdings.js";
import { fleetStoreOver, memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import { createDomainEvents, type DomainEventMap } from "../../../../seams/domain-events.js";
import { Mailbox, MAX_BACKLOG_FRAMES } from "../../../../seams/frame-backlog.js";
import type { ConversationTurn, TurnStarter } from "../../../../seams/turn-starter.js";
import { NO_RUN_LOG, type RunLogHead } from "../../../../sessions/run-log.js";
import { openConversationsDb } from "../../../../store/conversations-db.js";
import type { JournalledTurn } from "../../../../store/journals/turn-journal.js";
import { commandsOf, resetCommands } from "../../../providers/agent-commands.js";
import { type RunDeps, type RunOptions, startTurnRun, TurnRun } from "../turn-runs.js";

const fellBehind = (): Error => new Error("fell behind");
const aborted = (): Error => new DOMException("aborted", "AbortError") as unknown as Error;
const opening = (): TranscriptRow[] => [{ role: "user", text: "do the thing", sentAt: 1 }];
// The rows as somebody holding the head and folding every patch that follows sees them.
const followed = (head: AttachHead, entries: readonly AttachEntry[]): TranscriptRow[] =>
    entries.reduce<TranscriptRow[]>((rows, entry) => (entry.kind === "patch" ? applyTranscriptPatch(rows, entry.patch) : rows), [...head.rows]);
const patchesOf = (entries: readonly AttachEntry[]): TranscriptPatch[] => entries.flatMap((entry) => (entry.kind === "patch" ? [entry.patch] : []));
const delta = (text: string): AgentEvent => ({ kind: "delta", text });
const QUESTIONS = [{ question: "which?", header: "Pick", multiSelect: false, options: [] }];
const REFUSED_AT_THE_DOOR = { kind: "error", code: "sandbox-memory-low", message: "Sandbox memory is low." } as const satisfies AgentEvent;

// Cranks a turn by hand over `deps`: the pump takes each frame as it is pushed.
const starter =
    (deps: RunDeps, body: (stream: TurnStarter["stream"]) => TurnStarter["stream"] = (stream) => stream) =>
    (conversationId: string, options: RunOptions = {}, over: Partial<ConversationTurn> = {}) => {
        const frames = new Mailbox<AgentEvent>([], undefined);
        const run = startTurnRun(
            deps,
            body(() => frames.drain(() => undefined)),
            { prompt: "do the thing", conversationId, ...over },
            { opening, ...options },
        );
        if (typeof run === "string") {
            throw new Error(`the start was refused: ${run}`);
        }
        const push = (...events: AgentEvent[]): void => events.forEach((event) => frames.push(event));
        // Everything the turn had to say, and then its end, once all of it is written down.
        const ends = async (...events: AgentEvent[]): Promise<void> => {
            push(...events, { kind: "done" });
            frames.close();
            await run.waitUntilRecorded();
        };
        const fails = async (error: Error): Promise<void> => {
            frames.cut(error);
            await run.waitUntilRecorded();
        };
        return { run, push, ends, fails };
    };
const deps = { conversations: memoryFleet().conversations, events: createDomainEvents(() => {}) };
const start = starter(deps);

describe("following a run", () => {
    it("hands each follower the rows and facts so far, then only what lands after, and they all end on the run's own rows", async () => {
        const run = new TurnRun(opening());
        const first = run.attach(fellBehind);
        expect(first.head).toMatchObject({ kind: "attached", run: run.id, startedAt: run.startedAt, seq: 0, unsent: true });
        run.push({ kind: "session", sessionId: "s1" });
        run.push(delta("a"));
        run.push({ kind: "plan", requestId: "p1", text: "the plan" });
        const late = run.attach(fellBehind);
        run.push({ kind: "resolved", requestId: "p1", reply: { kind: "plan", requestId: "p1", approve: true } });
        run.push(delta("b"));
        run.finish();
        run.recordedNow();

        const [whole, rest] = await Promise.all([Array.fromAsync(first.entries), Array.fromAsync(late.entries)]);
        expect(whole.map((entry) => entry.seq)).toEqual(whole.map((_, index) => index + 1));
        const session = { kind: "fact", seq: 1, fact: { kind: "session", sessionId: "s1" } } as const;
        expect(whole[0]).toEqual(session);
        expect(rest).toEqual([session, ...whole.slice(late.head.seq)]);
        expect(followed(first.head, whole)).toEqual([...run.rows]);
        expect(followed(late.head, rest)).toEqual([...run.rows]);
    });

    // Every row has one id, the same on the head, on every patch that changes it and on the rows the record takes: what
    // lets a reader update the row it holds instead of guessing.
    it("names every row by one id of its own, on the head, on each patch and on the settled rows", async () => {
        const run = new TurnRun(opening());
        const { head, entries } = run.attach(fellBehind);
        run.push(delta("a"));
        run.push({ kind: "plan", requestId: "p1", text: "the plan" });
        run.push({ kind: "resolved", requestId: "p1", reply: { kind: "plan", requestId: "p1", approve: true } });
        run.finish();
        run.recordedNow();
        const patches = patchesOf(await Array.fromAsync(entries));
        expect(patches.map((patch) => patch.op)).toContain("replace");
        patches.reduce<TranscriptRow[]>(
            (rows, patch) => {
                expect(patch.op === "append" ? patch.row.rowId : patch.rowId).toEqual(expect.any(String));
                if (patch.op !== "append") {
                    expect(patch.rowId).toBe(rows[patch.index]?.rowId);
                }
                return applyTranscriptPatch(rows, patch);
            },
            [...head.rows],
        );
        expect(new Set(run.rows.map((row) => row.rowId)).size).toBe(run.rows.length);
        expect(run.rows.map((row) => row.run)).toEqual(run.rows.map(() => run.id));
    });

    it("lets a dropped row's id go with it, and names the row after it by its own", async () => {
        const run = new TurnRun(opening());
        const [opened] = run.rows;
        const { entries } = run.attach(fellBehind);
        // Turned away at the door: the fold takes the user's bubble back (its queue keeps the words) and says why.
        run.push(REFUSED_AT_THE_DOOR);
        run.finish();
        run.recordedNow();
        expect(patchesOf(await Array.fromAsync(entries))[0]).toEqual({ op: "drop", index: 0, rowId: opened?.rowId });
        expect(run.rows.map((row) => row.role)).toEqual(["notice"]);
        expect(run.rows[0]?.rowId).not.toBe(opened?.rowId);
    });

    it("keeps the ids a run carried on after a restart drew under", () => {
        const rows = [
            { role: "user", text: "do the thing", sentAt: 1, rowId: "kept-user" },
            { role: "assistant", text: "half", rowId: "kept-reply" },
        ] as const;
        const { run } = start("c-carried", { continues: { id: "run-carried", startedAt: 1, rows } });
        expect([run.id, run.startedAt, run.rows.map((row) => row.rowId)]).toEqual(["run-carried", 1, ["kept-user", "kept-reply"]]);
    });

    /* A long turn gathers facts by the hundred that nothing later replaces (each file it wrote leaves one, saying its
       draft is over), and every attach replays them. Counted against the follower's bound, the replay alone cut it before
       its first frame, and nothing could follow that turn again: the chat sat idle under a card saying it ran, a message
       sent there was drawn nowhere, and the person sent it again (PostHog session 01a18343, 2026-10-28). */
    it("lets a window follow a run that has gathered more facts than a follower's bound, and lets go only of one that stopped reading", async () => {
        const run = new TurnRun(opening());
        const steps = MAX_BACKLOG_FRAMES * 2;
        for (let step = 0; step < steps; step += 1) {
            run.push({ kind: "file_draft", callId: `call-${step}`, path: "a.md", op: "write", at: 0, text: "", done: true });
        }
        const reading = run.attach(fellBehind);
        const stalled = run.attach(fellBehind);
        for (let step = 0; step < steps; step += 1) {
            expect((await reading.entries.next()).value).toMatchObject({ kind: "fact", fact: { kind: "file_draft", callId: `call-${step}` } });
        }
        for (let index = 0; index <= MAX_BACKLOG_FRAMES; index += 1) {
            run.push(delta("x"));
            await reading.entries.next();
        }
        await expect(stalled.entries.next()).rejects.toThrow("fell behind");
        expect([run.metrics().followers, run.done]).toEqual([1, false]);
    });

    it("ends a follower cut from outside with nothing it had queued, and one whose connection aborts with what it had", async () => {
        const run = new TurnRun(opening());
        const connection = new AbortController();
        const revoked = run.attach(fellBehind);
        const closed = run.attach(fellBehind, connection.signal);
        run.push(delta("a"));
        revoked.cut(new Error("authorization revoked"));
        connection.abort();
        run.push(delta("b"));
        await expect(revoked.entries.next()).rejects.toThrow("authorization revoked");
        expect((await Array.fromAsync(closed.entries)).map((entry) => entry.seq)).toEqual([1, 2]);
        expect([run.metrics().followers, run.done]).toEqual([0, false]);
    });
});

describe("starting a run", () => {
    it("is refused while the conversation's run is live, and allowed once it settles", async () => {
        const first = start("c-busy");
        expect(() => start("c-busy")).toThrow("busy");
        await first.ends();
        const second = start("c-busy");
        expect(turnRunOf(deps.conversations, "c-busy")?.id).toBe(second.run.id);
        await second.ends();
    });

    it("is refused on an archived conversation before the run exists, until a person's door reopens it", async () => {
        const { agents, conversations } = memoryFleet();
        await beginTurn(conversations, { conversationId: "c-filed", isolated: false, prompt: "go", profile: {} }, 1_000);
        await conversations.send("c-filed", { kind: "settle" }, 2_000).settled;
        await agents.setArchived(["c-filed"], 3_000);
        const startFiled = starter({ ...deps, conversations });
        expect(() => startFiled("c-filed")).toThrow("archived");
        expect(turnRunOf(conversations, "c-filed")).toBeUndefined();
        await agents.clearArchived(["c-filed"]);
        await startFiled("c-filed").ends();
    });

    it("waits for the transcript's preparation before it asks the provider anything", async () => {
        const order: string[] = [];
        let release = (): void => {};
        const before = new Promise<void>((resolve) => {
            release = () => {
                order.push("prepared");
                resolve();
            };
        });
        const asked = starter(deps, (stream) => (input, signal) => {
            order.push("asked");
            return stream(input, signal);
        });
        const { ends } = asked("c-before", { before });
        const ended = ends();
        await Promise.resolve();
        release();
        await ended;
        expect(order).toEqual(["prepared", "asked"]);
    });

    it("lets a finished run go once a late attach has had its time", async () => {
        jest.useFakeTimers();
        try {
            await start("c-retain").ends();
            jest.advanceTimersByTime(45_000);
            expect(turnRunOf(deps.conversations, "c-retain")).not.toBeUndefined();
            jest.advanceTimersByTime(20_000);
            expect(turnRunOf(deps.conversations, "c-retain")).toBeUndefined();
        } finally {
            jest.useRealTimers();
        }
    });

    // It is the Claude Code CLI that reads the slash, whichever provider it serves, so its list is filed as its own.
    it.each([
        ["native", "codex", "claude"],
        ["claude-code", "claude", "codex"],
    ] as const)("files the commands a Codex turn on the %s loop publishes under %s's, the last list whole", async (harness, own, other) => {
        resetCommands();
        const list = (name: string): AgentEvent => ({ kind: "commands", items: [{ name, description: name }] });
        await start("c-commands", {}, { agent: "codex", harness }).ends(list("review"), list("deploy"));
        expect(commandsOf(own).map((command) => command.name)).toEqual(["deploy"]);
        expect(commandsOf(other)).toEqual([]);
    });
});

describe("how a run ends", () => {
    it("says a thrown turn failed, and a stop stopped, with the card it caught pending cancelled first", async () => {
        const thrown = start("c-throw");
        await thrown.fails(new Error("adapter exploded"));
        expect(thrown.run.rows.at(-1)).toMatchObject({ role: "notice", noticeCode: { code: "failed", params: { message: "adapter exploded" } } });

        const stopped = start("c-stop");
        stopped.run.push({ kind: "question", requestId: "q1", questions: [] });
        await stopped.fails(aborted());
        expect(stopped.run.rows.slice(1)).toMatchObject([
            { role: "assistant", question: { requestId: "q1", status: "cancelled" } },
            { role: "notice", noticeCode: { code: "stopped" } },
        ]);
    });

    // 2026-12-28: a runtime told to stop while it works ends its stream instead of throwing, and that read as a finish:
    // nothing on the record said the turn was stopped, and a parent was told the subagent it had stopped "finished".
    it("says a turn stopped while its runtime worked was stopped, whoever reacts told so too, and one that ended first was not", async () => {
        const heard: DomainEventMap["run.settled"][] = [];
        const unsubscribe = deps.events.subscribe("run.settled", (settled) => heard.push(settled));
        const cut = start("c-stop-working");
        cut.push(delta("Reading the tests"));
        cut.run.cancel();
        await cut.ends();
        expect(cut.run.rows.at(-1)).toMatchObject({ role: "notice", noticeCode: { code: "stopped" } });
        const failed = start("c-stop-failed");
        failed.run.cancel();
        await failed.ends({ kind: "error", message: "usage limit reached" });
        const ended = start("c-ended");
        await ended.ends(delta("Done."));
        ended.run.cancel();
        unsubscribe();
        expect(heard).toMatchObject([
            { conversationId: "c-stop-working", stopped: true, closing: "Reading the tests" },
            { conversationId: "c-stop-failed", failure: "usage limit reached" },
            { conversationId: "c-ended", closing: "Done." },
        ]);
        expect(heard.map((settled) => settled.stopped)).toEqual([true, undefined, undefined]);
    });

    it("records plan feedback once, with no answer invented for an unmatched or cancelled card", () => {
        const run = new TurnRun(opening());
        const answer = (requestId: string, feedback: string): AgentEvent => ({
            kind: "resolved",
            requestId,
            reply: { kind: "plan", requestId, approve: false, feedback },
        });
        run.push({ kind: "plan", requestId: "p1", text: "the plan" });
        run.push(answer("p1", "smaller steps"));
        run.push(answer("p1", "smaller steps"));
        run.push(answer("missing", "not sent"));
        run.push({ kind: "plan", requestId: "p2", text: "another plan" });
        run.push({ kind: "resolved", requestId: "p2" });
        expect(run.rows.slice(1)).toMatchObject([
            { role: "assistant", plan: { requestId: "p1", status: "rejected" } },
            { role: "notice", noticeCode: { code: "keptPlanning" } },
            { role: "user", text: "smaller steps" },
            { role: "assistant", plan: { requestId: "p2", status: "cancelled" } },
        ]);
        expect(run.rows).toHaveLength(5);
    });

    it("tells whoever reacts the turn's run, its actor, its failure and its last words", async () => {
        const heard: DomainEventMap["run.settled"][] = [];
        const unsubscribe = deps.events.subscribe("run.settled", (settled) => heard.push(settled));
        const from = { actor: "agent:parent-1", speaker: { kind: "agent", conversationId: "parent-1" } } as const;
        const { run, ends } = start("c-settle", {}, from);
        await ends(delta("first thought"), { kind: "text_end" }, delta("Ported all 12 tests."), { kind: "error", code: "rate_limit", message: "usage limit reached" });
        unsubscribe();
        expect(heard).toEqual([
            {
                conversationId: "c-settle",
                run: run.id,
                ...from,
                failure: "usage limit reached",
                code: "rate_limit",
                ranOn: { provider: "claude", harness: "native" },
                closing: "Ported all 12 tests.",
            },
        ]);
    });

    it("settles a turn its runtime only warned about as one that did not fail", async () => {
        const heard: DomainEventMap["run.settled"][] = [];
        const unsubscribe = deps.events.subscribe("run.settled", (settled) => heard.push(settled));
        await start("c-warned").ends({ kind: "error", code: "codex-advisory", message: "Codex couldn't save diagnostic logs to its local database." }, delta("Done."));
        unsubscribe();
        expect(heard).toMatchObject([{ conversationId: "c-warned", closing: "Done." }]);
        expect(heard[0]?.failure).toBeUndefined();
    });
});

describe("the record", () => {
    it("takes the settled rows, their run and ids with them, and where steered words landed", async () => {
        const transcript = jest.fn(async () => true);
        const { run, ends } = start("c-sink", { transcript });
        await ends(delta("a"), { kind: "steer", text: "and", sentAt: 2 });
        expect(run.rows.map((row) => row.text)).toEqual(["do the thing", "a", "and"]);
        expect(transcript.mock.calls as unknown[]).toEqual([[[...run.rows], [2]]]);
    });

    // A reader that asks the record for the run as its stream ends must find it there, and what follows this run in its
    // conversation waits for the write too, or its rows land above this run's.
    it("is written before the run's streams end and before what waits on it goes on, a follower that came between included", async () => {
        let write = (): void => {};
        const order: string[] = [];
        const writing = new Promise<void>((resolve) => {
            write = () => {
                order.push("written");
                resolve();
            };
        });
        const { run, ends } = start("c-end-recorded", { transcript: () => writing });
        const ended = Promise.all([
            Array.fromAsync(run.attach(fellBehind).entries).then(() => order.push("follower ended")),
            Array.fromAsync(run.frames()).then(() => order.push("frames ended")),
            ends(delta("done it")).then(() => order.push("recorded")),
        ]);
        // The stop barrier is the run's finish: it does not wait on the record.
        await run.waitUntilFinished();
        expect([run.done, run.onRecord, order]).toEqual([true, false, []]);
        const late = run.attach(fellBehind);
        expect(late.head.rows.map((row) => row.text)).toEqual(["do the thing", "done it"]);
        const lateEnds = Array.fromAsync(late.entries).then((entries) => order.push(`late follower ended after ${entries.length}`));
        write();
        await Promise.all([ended, lateEnds]);
        expect(order[0]).toBe("written");
        expect(order.slice(1).sort()).toEqual(["follower ended", "frames ended", "late follower ended after 0", "recorded"]);
        expect(run.onRecord).toBe(true);
        expect(await Array.fromAsync(run.attach(fellBehind).entries)).toEqual([]);
    });

    it("keeps which artifacts its words name and which it left, told to whoever is watching", async () => {
        const artifacts = [{ name: "plan.md", path: `${ARTIFACTS_DIR}plan/plan.md` }];
        const made = [`${ARTIFACTS_DIR}plan/plan.md`, `${ARTIFACTS_DIR}plan/talk.mp4`];
        const recorded: TranscriptRow[] = [];
        const { run, ends } = start("c-names", {
            artifacts: { named: async (rows) => rows.map((row) => (row.role === "assistant" ? artifacts : [])), made: async () => made },
            transcript: async (rows) => void recorded.push(...rows),
        });
        const { head, entries } = run.attach(fellBehind);
        await ends(delta("See `plan.md`."));
        expect(recorded.map((row) => [row.artifacts, row.made])).toEqual([
            [undefined, undefined],
            [artifacts, made],
        ]);
        expect(followed(head, await Array.fromAsync(entries))).toEqual(recorded);
    });

    it("is written though looking the artifacts up fails, and a write that fails still ends the run and its streams", async () => {
        const gone = (): Promise<never> => Promise.reject(new Error("disk full"));
        const transcript = jest.fn(gone);
        const { run, ends } = start("c-names-fail", { artifacts: { named: gone, made: gone }, transcript });
        const { entries } = run.attach(fellBehind);
        await ends();
        await Array.fromAsync(entries);
        expect(transcript).toHaveBeenCalledTimes(1);
    });

    // A turn refused before it ran is not a turn: its message is back in the composer, so writing the pair down would put
    // those same words in the conversation once per press. Where no composer holds a copy (a fix press the sandbox started
    // itself lost its prompt with the refusal), whoever keeps the turn keeps the words.
    it("has nothing of a turn refused before it ran, unless the sandbox keeps its message to send again", async () => {
        const transcript = jest.fn(async () => true);
        const refused = start("c-unrun", { transcript });
        await refused.ends(REFUSED_AT_THE_DOOR);
        expect(transcript).not.toHaveBeenCalled();
        expect(refused.run.rows.map((row) => row.role)).toEqual(["notice"]);

        const held: string[] = [];
        const holdTurnedAway: RunOptions["holdTurnedAway"] = async ({ run }) => {
            held.push(run);
            return false;
        };
        const keeping = start("c-kept", { transcript, holdTurnedAway });
        const { entries } = keeping.run.attach(fellBehind);
        await keeping.ends(REFUSED_AT_THE_DOOR);
        expect(held).toEqual([keeping.run.id]);
        // Said on the fact itself, so an attached window knows the sandbox, not its composer, has the words.
        expect(await Array.fromAsync(entries)).toContainEqual(expect.objectContaining({ fact: { ...REFUSED_AT_THE_DOOR, held: { ran: false } } }));
        expect(transcript).toHaveBeenCalledTimes(1);
        expect(keeping.run.rows).toMatchObject([
            { role: "user", text: "do the thing" },
            { role: "notice", noticeAction: "sendAnyway", sandboxHeld: true },
        ]);

        // A refusal after the turn had spoken ended a turn that happened: there is nothing to hold for a press.
        await start("c-spoke", { holdTurnedAway }).ends(delta("on it"), REFUSED_AT_THE_DOOR);
        expect(held).toHaveLength(1);
    });

    // Whoever handed the work over (another sandbox, a lead) reads this to know whether to hand it over again.
    it.each([
        [true, {}],
        [false, undefined],
    ])("says of a kept turn whether the sandbox sends it again by itself: %p", async (again, rerun) => {
        const events = createDomainEvents(() => {});
        const heard: DomainEventMap["run.settled"][] = [];
        events.subscribe("run.settled", (settled) => heard.push(settled));
        const asked = jest.fn(async () => again);
        await starter({ conversations: memoryFleet().conversations, events })("c-again", { holdTurnedAway: asked }).ends(REFUSED_AT_THE_DOOR);
        expect(asked).toHaveBeenCalledWith(expect.objectContaining({ code: "sandbox-memory-low" }));
        await waitFor(() => expect(heard).toHaveLength(1));
        expect(heard[0]?.rerun).toEqual(rerun);
    });
});

// The entry a restart resumes a turn from, over the real store on an in-memory database, with the turn body as
// streamAgent opens one: `begin` claims the conversation before any frame goes out.
describe("the journal", () => {
    const journalledFleet = (putTurn: (entry: JournalledTurn) => void = () => undefined) => {
        const store = fleetStoreOver(openConversationsDb(IN_MEMORY));
        const writes: string[] = [];
        const entries: JournalledTurn[] = [];
        const { conversations } = memoryFleet({
            ...store,
            journal: {
                putTurn: (entry) => {
                    putTurn(entry);
                    store.journal.putTurn(entry);
                    entries.push(entry);
                    writes.push(entry.sessionId ?? "record");
                },
                deleteTurn: (conversationId) => {
                    store.journal.deleteTurn(conversationId);
                    writes.push("clear");
                },
            },
        });
        const fleetDeps = { conversations, events: createDomainEvents(() => {}) };
        const begin = (conversationId: string) =>
            conversations.send(conversationId, { kind: "begin", turn: { conversationId, isolated: false, prompt: "go", profile: {} } }).settled;
        const beginning = starter(
            fleetDeps,
            (stream) =>
                async function* (input, signal) {
                    const conversationId = input.conversationId ?? "";
                    await begin(conversationId);
                    yield* stream(input, signal);
                    await conversations.send(conversationId, { kind: "settle" }).settled;
                },
        );
        const startJournalled: typeof beginning = (id, options, over) => beginning(id, { journalled: true, ...options }, over);
        return { writes, entries, startJournalled, fleetDeps, begin };
    };
    const session = (sessionId: string): AgentEvent => ({ kind: "session", sessionId });

    it("is written as the turn begins, folds in its session, and is cleared last, for a failed turn too", async () => {
        const { writes, startJournalled } = journalledFleet();
        await startJournalled("c-journal").ends(session("sess-7"));
        await waitFor(() => expect(writes).toEqual(["record", "sess-7", "clear"]));
        const failing = startJournalled("c-journal-fail");
        await waitFor(() => expect(writes).toHaveLength(4));
        await failing.fails(new Error("adapter exploded"));
        await waitFor(() => expect(writes.slice(3)).toEqual(["record", "clear"]));
    });

    // 2026-12-22: an approved action's one-line summary (up to 200 characters) was its turn's title, and the journal's
    // reader refuses a title past 80, so those turns were the ones a restart would have lost.
    it("holds a turn the daemon named at length as one the next boot can read", async () => {
        const { entries, startJournalled } = journalledFleet();
        const title = "Message @noiceninja on X: invite to a Shinobi Society fight Short against @lopez_gillopez";
        await startJournalled("c-long-title", {}, { title }).ends();
        expect(AgentTurnSchema.safeParse(entries[0]?.turn).error).toBeUndefined();
        expect(entries[0]?.turn.title).toBe(clipTitle(title));
    });

    it("stands until the transcript has committed, and a run's end clears only its own, never the next turn's", async () => {
        const { writes, startJournalled } = journalledFleet();
        let commit = (): void => {};
        const writing = new Promise<void>((resolve) => {
            commit = resolve;
        });
        const transcript = jest.fn(() => writing);
        const firstEnds = startJournalled("c-next", { transcript }).ends();
        await waitFor(() => expect(transcript).toHaveBeenCalledTimes(1));
        expect(writes).toEqual(["record"]);

        // The first run is over and its transcript not yet down: the conversation's next turn may start, and files its row.
        const second = startJournalled("c-next");
        await waitFor(() => expect(writes).toEqual(["record", "record"]));
        commit();
        await firstEnds;
        await second.ends(session("sess-2"));
        await waitFor(() => expect(writes).toEqual(["record", "record", "sess-2", "clear"]));
    });

    // The rows a run draws go to disk as it draws them, so a death mid-turn leaves them for the boot to record. A record
    // that refused the settled rows used to cost the turn: the journal let it go all the same.
    it.each([
        [true, "takes the log away once the record has them"],
        [false, "keeps both the log and the turn, as settled, where the record refused them"],
    ])("logs a run's rows as it draws them (recorded: %p), and %s", async (lands) => {
        const { entries, writes, startJournalled } = journalledFleet();
        const heard: { head?: RunLogHead; patches: TranscriptPatch[]; flushes: number; closed?: boolean } = { patches: [], flushes: 0 };
        const log: RunOptions["log"] = (head) => {
            heard.head = head;
            return {
                ...NO_RUN_LOG,
                append: (patches) => void heard.patches.push(...patches),
                flush: async () => void (heard.flushes += 1),
                close: async (recorded) => void (heard.closed = recorded),
            };
        };
        const { run, push, ends } = startJournalled("c-logged", { transcript: async () => lands, log });
        push(delta("halfway"));
        await waitFor(() => expect(heard.patches).toContainEqual(expect.objectContaining({ op: "text", text: "halfway" })));
        expect(heard.head).toMatchObject({ run: run.id, startedAt: run.startedAt });
        // A card parks the turn: what it drew goes to disk at once rather than on the next tick.
        push({ kind: "question", requestId: "r-q", questions: QUESTIONS });
        await waitFor(() => expect(heard.flushes).toBe(1));
        await ends({ kind: "resolved", requestId: "r-q" });
        expect(heard.closed).toBe(lands);
        if (lands) {
            await waitFor(() => expect(writes.at(-1)).toBe("clear"));
        } else {
            await waitFor(() => expect(entries.at(-1)?.run).toMatchObject({ settled: true, rows: [...run.rows] }));
            expect(writes).not.toContain("clear");
        }
    });

    // A card can be raised outside the turn generator, onto the run itself; a restart must find it all the same. A gate's
    // ask is a need, which outlives a restart by its own record, and both handovers die with the container.
    it("holds each card a restart can restore while it is up, beside the session, and no other", async () => {
        const { entries, startJournalled } = journalledFleet();
        const { run, ends } = startJournalled("c-parked");
        await waitFor(() => expect(entries).toHaveLength(1));
        const permission = { kind: "permission", toolName: "Bash", title: "Run it?" } as const;
        for (const event of [
            session("sess-3"),
            { kind: "plan", requestId: "r-plan", text: "the plan" },
            { kind: "browser_help", requestId: "r-b", session: "b-1", account: "acc", message: "captcha" },
            { kind: "terminal_help", requestId: "r-t", session: "agent-t1", message: "type the one-time password" },
            { ...permission, requestId: "need-a1b2c" },
            { ...permission, requestId: "r-gate" },
            { kind: "resolved", requestId: "r-plan" },
            { kind: "resolved", requestId: "r-gate" },
        ] satisfies AgentEvent[]) {
            run.push(event);
        }
        await ends(session("sess-3"));
        const cards = entries.slice(1).map((entry) => (entry.parked ?? []).map((card) => card.requestId));
        expect(cards).toEqual([["r-plan"], ["r-plan", "r-gate"], ["r-gate"], [], []]);
        expect(entries.at(-1)?.sessionId).toBe("sess-3");
    });

    it("costs the turn nothing when it cannot be written", async () => {
        const { startJournalled } = journalledFleet((entry) => {
            if (entry.sessionId !== undefined) {
                throw new Error("disk full");
            }
        });
        const { run, ends } = startJournalled("c-journal-broken");
        await ends(session("sess-9"), delta("on it"));
        expect(run.rows.map((row) => row.text)).toEqual(["do the thing", "on it"]);
    });

    it("holds nothing of a turn that never began, not even for the next one's begin", async () => {
        const { writes, fleetDeps, begin } = journalledFleet();
        await starter(fleetDeps)("c-never", { journalled: true }).ends();
        await begin("c-never");
        expect(writes).toEqual([]);
    });
});

test("a card the turn waits on is announced; one the sandbox answered as it raised it is drawn and announced to nobody", async () => {
    const awaiting: string[] = [];
    const card = (requestId: string) => ({ kind: "question", requestId, questions: QUESTIONS }) as const;
    const { run, ends } = start("c-alone", { observer: { awaiting: (_kind, requestId) => void awaiting.push(requestId), settled: () => undefined } });
    await ends({ ...card("q-alone"), answeredAlone: true }, { kind: "resolved", requestId: "q-alone" }, card("q-waits"));
    expect(awaiting).toEqual(["q-waits"]);
    expect(run.rows.flatMap((row) => row.question?.requestId ?? [])).toEqual(["q-alone", "q-waits"]);
});
