import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import type { AgentDomainPolicy } from "@intentic/sandbox-contract/schemas/settings";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { Services } from "../../../../composition.js";
import { beginTurn } from "../../../../conversations/actor/conversation-actors.testing.js";
import type { FleetStore } from "../../../../conversations/registry/agents-registry.js";
import { fleetStoreOver, memoryFleet } from "../../../../conversations/registry/agents-registry.testing.js";
import { type PersistedAgent, sqliteAgentsStore } from "../../../../conversations/registry/agents-store.js";
import { RUNTIME_ADAPTERS } from "../../../../runtimes/runtime-table.js";
import { createDomainEvents } from "../../../../seams/domain-events.js";
import type { Said, TurnInput, TurnStarter } from "../../../../seams/turn-starter.js";
import { transcriptPageOf } from "../../../../sessions/agent-transcript.js";
import { conversationsDbPath, openConversationsDb } from "../../../../store/conversations-db.js";
import { sqliteTurnJournal } from "../../../../store/journals/turn-journal.js";
import { createAgentExecutionService } from "../../../../workload/agent-execution.js";
import { AGENT_DOMAIN_NOT_READY } from "../../../../workload/domain/agent-domain-rollout.js";
import { conversationIdentity } from "../../placement/turn-placement.js";
import { streamAgent } from "../../stream-agent.js";
import { interruptedTurnsInFlight } from "../recovery/cut-turns.js";
import { drainBehindTurns, turnDoors } from "../turn-doors.js";

// A MESSAGE IS ON DISK BEFORE ITS SENDER IS TOLD IT WENT (2026-12-29). A send answered `started` while its turn was
// still being routed and let in, and only the turn's `begin` wrote anything down: a daemon that died in between lost the
// words, whose sender had dropped its own copy at the answer. Words that had waited in the queue were taken off it just
// as early. Every test here runs over a database file, and reads it as the next daemon would.

const PROFILE = { agent: "claude", harness: "native" } as const;
const OFF = { resume: false, why: "off" } as const;

const words = (messageId: string, prompt: string, voice: Said["voice"] = "person", conversationId = "c1"): Said => ({
    voice,
    turn: { conversationId, messageId, prompt, ...PROFILE, ...(voice === "person" ? { actor: "alice" } : {}) },
});

const freshRoot = (): string => mkdtempSync(join(tmpdir(), "sent-words-"));

// What the next daemon would find: every conversation's row, and the turn each has in flight.
const onDisk = (root: string) => {
    const db = openConversationsDb(conversationsDbPath(root));
    const rows = new Map<string, PersistedAgent>(
        sqliteAgentsStore(db)
            .load()
            .map((entry) => [entry.id, entry]),
    );
    return {
        ids: [...rows.keys()],
        waits: (id = "c1"): string[] => (rows.get(id)?.queue?.items ?? []).map((item) => item.id),
        held: (id = "c1"): string | undefined => rows.get(id)?.queue?.paused,
        journalled: async (): Promise<(string | undefined)[]> =>
            (await sqliteTurnJournal(db).list()).map((entry) => (entry.kind === "turn" ? entry.turn.messageId : undefined)),
    };
};

type Body = (services: Services) => TurnStarter["stream"];

// One daemon over the files at `root`: the real fleet, journal, admission, runs and drains, around a turn that `body` runs.
const daemonOver = async (root: string, body: Body, over: Partial<Services> = {}, store?: FleetStore) => {
    const db = openConversationsDb(conversationsDbPath(root));
    const { agents, conversations } = memoryFleet(store ?? fleetStoreOver(db));
    await agents.init();
    const rows: TranscriptRow[] = [];
    const services: Services = unstubbed<Services>("services", {
        adapters: RUNTIME_ADAPTERS,
        agents,
        conversations,
        turnJournal: sqliteTurnJournal(db),
        events: createDomainEvents(() => {}),
        runnerParent: {},
        workspace: unstubbed<Services["workspace"]>("workspace", { root: "/nowhere/sent-words" }),
        config: unstubbed<Services["config"]>("config", { historyRoot: root }),
        activity: unstubbed<Services["activity"]>("activity", { append: async () => {} }),
        sessions: unstubbed<Services["sessions"]>("sessions", { readTail: async () => [] }),
        usage: unstubbed<Services["usage"]>("usage", { turns: async () => [], record: async () => {} }),
        transcripts: unstubbed<Services["transcripts"]>("transcripts", {
            page: (_agent, window) => transcriptPageOf(rows, window),
            count: async () => rows.length,
            append: async (_agent, added) => void rows.push(...added),
        }),
        logger: unstubbed<Services["logger"]>("logger", { info: () => {}, warn: () => {}, error: () => {} }),
        turns: turnDoors(
            () => services,
            (input, signal) => body(services)(input, signal),
        ),
        ...over,
    });
    drainBehindTurns(services);
    return {
        services,
        agents,
        conversations,
        rows,
        turns: services.turns,
        // A boot after a daemon that died: what it left in flight, then what waits in its queues (cut-turns.ts).
        boot: async (): Promise<void> => {
            const left = await interruptedTurnsInFlight.read(services);
            await left.recover(OFF);
        },
    };
};

// A turn that gets no further than what comes before its `begin`, or than its `begin`, until its daemon dies.
const stuckBefore: Body = () =>
    async function* () {
        await new Promise<never>(() => undefined);
        yield { kind: "done" };
    };
const begun = async (services: Services, input: TurnInput & { readonly conversationId: string }): Promise<void> => {
    await beginTurn(services.conversations, conversationIdentity(input, input.conversationId, { isolated: false, runner: undefined }), Date.now());
};
const stuckAfter: Body = (services) =>
    async function* (input) {
        await begun(services, input);
        await new Promise<never>(() => undefined);
        yield { kind: "done" };
    };
// A turn that runs to its end, noting the words it ran on.
const runsTo =
    (ran: string[]): Body =>
    (services) =>
        async function* (input) {
            await begun(services, input);
            ran.push(input.prompt);
            await services.conversations.send(input.conversationId, { kind: "settle" }).settled;
            yield { kind: "done" };
        };

// A conversation that has run a turn before, at rest.
const withEarlierTurn = async (root: string): Promise<void> => {
    const { conversations } = memoryFleet(fleetStoreOver(openConversationsDb(conversationsDbPath(root))));
    await beginTurn(conversations, { conversationId: "c1", isolated: false, prompt: "earlier", profile: PROFILE }, 1);
    await conversations.send("c1", { kind: "settle" }, 2).settled;
};

// Every boot after the crash: the first runs what was left, and the one after it finds nothing to run again.
const ranAfterCrash = async (root: string, turns: number): Promise<string[]> => {
    const ran: string[] = [];
    const next = await daemonOver(root, runsTo(ran));
    await next.boot();
    await waitFor(() => expect(ran).toHaveLength(turns), SETTLES);
    await waitFor(async () => expect(await onDisk(root).journalled()).toEqual([]), SETTLES);
    expect(onDisk(root).waits()).toEqual([]);
    const after = await daemonOver(root, runsTo(ran));
    await after.boot();
    await Bun.sleep(20);
    return ran;
};

// What a sender was told went, in a daemon that dies before the turn begins: each way in, with what waits behind it.
const waiting = async ({ conversations }: Awaited<ReturnType<typeof daemonOver>>, ...said: readonly Said[]): Promise<void> => {
    for (const { voice, turn } of said) {
        await conversations.send("c1", { kind: "queue-joined", item: { id: turn.messageId ?? "", voice, queuedAt: 3, turn } }).settled;
    }
};
const WAYS_IN: readonly (readonly [
    name: string,
    send: (root: string) => Promise<Awaited<ReturnType<typeof daemonOver>>>,
    stored: readonly string[],
    runs: readonly string[],
])[] = [
    [
        "a message sent to a conversation at rest",
        async (root) => {
            await withEarlierTurn(root);
            const daemon = await daemonOver(root, stuckBefore);
            expect(await daemon.turns.say(words("m1", "fix the parser"))).toMatchObject({ delivered: "started" });
            return daemon;
        },
        ["m1"],
        ["fix the parser"],
    ],
    [
        "the message that opens a conversation, and one said while its turn is on its way",
        async (root) => {
            const daemon = await daemonOver(root, stuckBefore);
            expect(await daemon.turns.say(words("m1", "start a parser"))).toMatchObject({ delivered: "started" });
            expect(await daemon.turns.say(words("w1", "a job finished", "sandbox"))).toEqual({ delivered: "queued" });
            // On no board before its turn begins, as ever.
            expect(daemon.agents.ids()).toEqual([]);
            return daemon;
        },
        ["m1", "w1"],
        ["start a parser", "a job finished"],
    ],
    [
        "a message whose turn comes after it waited, ahead of the one behind it",
        async (root) => {
            await withEarlierTurn(root);
            const daemon = await daemonOver(root, stuckBefore);
            await waiting(daemon, words("m1", "fix the parser"), words("w1", "a job finished", "sandbox"));
            await daemon.turns.drain("c1");
            // No window draws it as waiting any more: it is on its way.
            expect(daemon.conversations.queued("c1").items.map((item) => item.id)).toEqual(["w1"]);
            return daemon;
        },
        ["m1", "w1"],
        ["fix the parser", "a job finished"],
    ],
    [
        "a Continue that waited for its time",
        async (root) => {
            await withEarlierTurn(root);
            const daemon = await daemonOver(root, stuckBefore);
            const item = {
                id: "go-on",
                voice: "person",
                queuedAt: Date.now(),
                turn: { conversationId: "c1", messageId: "go-on", prompt: "", ...PROFILE },
                continues: true,
            } as const;
            await daemon.conversations.send("c1", { kind: "queue-scheduled", item, booking: { until: Date.now() + 60_000 } }).settled;
            await daemon.turns.drain("c1", {});
            expect(daemon.conversations.queued("c1").items).toEqual([]);
            return daemon;
        },
        ["go-on"],
        [expect.stringContaining("ontinue") as string],
    ],
];

test.each(WAYS_IN)("%s is on disk from the answer until its turn is", async (_name, send, stored) => {
    const root = freshRoot();
    const { conversations } = await send(root);
    expect(conversations.state("c1")?.phase.kind).toBe("starting");
    expect(onDisk(root).waits()).toEqual([...stored]);
});

test.each(WAYS_IN)("%s runs once, in its order, after a crash before its turn was stored", async (_name, send, _stored, runs) => {
    const root = freshRoot();
    await send(root);
    expect(await ranAfterCrash(root, runs.length)).toEqual([...runs]);
});

test("a message sent again after the crash, its answer lost with the daemon, is met with the one on disk", async () => {
    const root = freshRoot();
    await withEarlierTurn(root);
    await (await daemonOver(root, stuckBefore)).turns.say(words("m1", "fix the parser"));

    const ran: string[] = [];
    const next = await daemonOver(root, runsTo(ran));
    expect(await next.turns.say(words("m1", "fix the parser"))).toEqual({ delivered: "queued", duplicate: true });
    await next.boot();
    await waitFor(() => expect(ran).toEqual(["fix the parser"]), SETTLES);
    expect(await next.turns.say(words("m1", "fix the parser"))).toMatchObject({ delivered: "started", duplicate: true });
    expect(ran).toEqual(["fix the parser"]);
});

test("a message that could not be stored is not answered as sent, and nothing runs on it", async () => {
    const root = freshRoot();
    await withEarlierTurn(root);
    const ran: string[] = [];
    const store = fleetStoreOver(openConversationsDb(conversationsDbPath(root)));
    let full = true;
    const { turns, services } = await daemonOver(
        root,
        runsTo(ran),
        {},
        {
            ...store,
            transaction: (work) => {
                if (full) {
                    throw new Error("database or disk is full");
                }
                return store.transaction(work);
            },
        },
    );
    const settled = new Promise<void>((resolve) => {
        services.events.subscribe("run.settled", () => resolve());
    });
    await expect(turns.say(words("m1", "fix the parser"))).rejects.toThrow("database or disk is full");
    full = false;
    await settled;
    expect(ran).toEqual([]);
    // The next write there is, which owes the disk nothing of the message it was told went nowhere.
    await services.agents.markAllSeen({ email: "alice@example.com" }, 9);
    expect(onDisk(root).waits()).toEqual([]);
});

test("once its turn is stored the message is the turn's alone, and a crash then is any cut turn's", async () => {
    const root = freshRoot();
    const { turns, conversations } = await daemonOver(root, stuckAfter);
    await turns.say(words("m1", "start a parser"));
    await waitFor(() => expect(conversations.state("c1")?.phase.kind).toBe("running"));
    expect(onDisk(root).waits()).toEqual([]);
    expect(await onDisk(root).journalled()).toEqual(["m1"]);

    const ran: string[] = [];
    const next = await daemonOver(root, runsTo(ran));
    await next.boot();
    await waitFor(async () => expect(await onDisk(root).journalled()).toEqual([]), SETTLES);
    // The owner's setting is off, so it stands on the record as cut short, and nothing sends it again.
    expect(ran).toEqual([]);
    expect(next.rows.filter((row) => row.role === "user").map((row) => row.messageId)).toEqual(["m1"]);
});

test("a message stopped before its turn began waits for a press after a crash, and does not run by itself", async () => {
    const root = freshRoot();
    await withEarlierTurn(root);
    const { turns, conversations } = await daemonOver(root, stuckBefore);
    await turns.say(words("m1", "fix the parser"));
    void turns.stop({ conversationId: "c1", messageId: "m1" });
    await waitFor(() => expect(onDisk(root).held()).toBe("stopped"));
    expect(conversations.queued("c1").items).toEqual([]);

    const ran: string[] = [];
    const next = await daemonOver(root, runsTo(ran));
    await next.boot();
    await Bun.sleep(20);
    expect(ran).toEqual([]);
    expect(next.conversations.queued("c1")).toMatchObject({ items: [{ id: "m1" }], paused: "stopped" });
});

// The real way in, whose policy read the test holds open: a turn it refuses never begins.
const refusing = async (root: string) => {
    const gate = Promise.withResolvers<void>();
    const read = async (): Promise<AgentDomainPolicy> => {
        await gate.promise;
        return { agentDomain: "unprivileged" };
    };
    const daemon = await daemonOver(root, (services) => (input, signal) => streamAgent(services, input, signal), {
        agentDomainPolicy: unstubbed<Services["agentDomainPolicy"]>("agentDomainPolicy", { get: read }),
        agentExecution: createAgentExecutionService(read),
    });
    const settled = new Promise<void>((resolve) => {
        daemon.services.events.subscribe("run.settled", () => resolve());
    });
    return {
        ...daemon,
        refuse: async (): Promise<void> => {
            gate.resolve();
            await settled;
        },
    };
};

test("a message refused at the door is held in its conversation's queue once, on disk as in every window", async () => {
    const root = freshRoot();
    await withEarlierTurn(root);
    const { turns, conversations, rows, refuse } = await refusing(root);
    await turns.say(words("m1", "fix the parser"));
    expect(onDisk(root).waits()).toEqual(["m1"]);
    await refuse();
    await waitFor(() => expect(conversations.queued("c1")).toMatchObject({ items: [{ id: "m1" }], paused: "refused" }));
    await waitFor(() => expect(onDisk(root).held()).toBe("refused"));
    expect(onDisk(root).waits()).toEqual(["m1"]);
    expect(await onDisk(root).journalled()).toEqual([]);
    expect(rows).toEqual([]);
});

test("the sandbox's words refused at the door are its held turn's, and wait in no queue besides", async () => {
    const root = freshRoot();
    await withEarlierTurn(root);
    const { turns, conversations, rows, refuse } = await refusing(root);
    await turns.say(words("w1", "a job finished", "sandbox"));
    expect(onDisk(root).waits()).toEqual(["w1"]);
    await refuse();
    expect(conversations.state("c1")?.resume.held).toMatchObject({ reason: "door", input: { messageId: "w1" } });
    expect(onDisk(root).waits()).toEqual([]);
    expect(rows.map((row) => row.text)).toEqual(["a job finished", expect.stringContaining(AGENT_DOMAIN_NOT_READY)]);
});

test("a conversation whose first message is refused leaves nothing on disk", async () => {
    const root = freshRoot();
    const { turns, agents, conversations, refuse } = await refusing(root);
    await turns.say(words("m1", "start a parser"));
    expect(onDisk(root).ids).toEqual(["c1"]);
    await refuse();
    await waitFor(() => expect(conversations.queued("c1")).toMatchObject({ items: [{ id: "m1" }], paused: "refused" }));
    await waitFor(() => expect(onDisk(root).ids).toEqual([]));
    expect(agents.ids()).toEqual([]);
});

test("a conversation whose first turn fails before it begins leaves its message on the record alone", async () => {
    const root = freshRoot();
    const { turns, agents, rows } = await daemonOver(
        root,
        () =>
            async function* () {
                yield { kind: "error", message: 'No runner named "rog" is paired with this sandbox.', own: true };
                yield { kind: "done" };
            },
    );
    await turns.say(words("m1", "start a parser"));
    await waitFor(() => expect(onDisk(root).ids).toEqual([]));
    expect(rows.map((row) => row.messageId ?? row.role)).toEqual(["m1", "notice"]);
    expect(agents.ids()).toEqual([]);
});

// The turn before it is over but its record is still being written, so its journal row stands and the new run's goes
// over it at once: that row is what a restart runs the message from, and the queue no longer holds it.
test("a message sent while the last turn is still being recorded is in one place on disk", async () => {
    const root = freshRoot();
    const ran: string[] = [];
    const recording = Promise.withResolvers<void>();
    const held: Partial<Services> = {
        transcripts: unstubbed<Services["transcripts"]>("transcripts", {
            page: (_agent, window) => transcriptPageOf([], window),
            count: async () => 0,
            append: () => recording.promise,
        }),
    };
    const { turns, conversations } = await daemonOver(
        root,
        (services) => (input, signal) => (ran.length === 0 ? runsTo(ran) : stuckBefore)(services)(input, signal),
        held,
    );
    await turns.say(words("m1", "fix the parser"));
    await waitFor(() => expect(conversations.state("c1")?.phase.kind).toBe("idle"));
    expect(await turns.say(words("m2", "and its tests"))).toMatchObject({ delivered: "started" });
    expect(await onDisk(root).journalled()).toEqual(["m2"]);
    expect(onDisk(root).waits()).toEqual([]);
    recording.resolve();
});
