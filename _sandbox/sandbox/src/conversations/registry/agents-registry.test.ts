import { opt } from "../../opt.js";
import { IN_MEMORY } from "@intentic/base/sqlite";
import { waitFor } from "@intentic/testing/bun";
import { WORKSPACE_ROOT } from "@intentic/constants";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { laneOf } from "@intentic/sandbox-contract/models/agent-lanes";
import { memoryHeld } from "@intentic/sandbox-contract/models/agent-standing";
import type { AgentSummary, LandConflictReason } from "@intentic/sandbox-contract/schemas/agents";
import { handsOffRules } from "@intentic/sandbox-contract/schemas/sandbox-mode";
import { type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import type { ProgramAsk } from "@intentic/sandbox-contract/events/requests";
import { noteSubagentTask, resetSubagents, type SubagentTaskMessage } from "../../agent/subagents/subagents.js";
import { MAX_NOTE_LENGTH, MAX_SUBJECT_LENGTH } from "../../git/ops/commit-message.js";
import { beginTurn } from "../actor/conversation-actors.testing.js";
import { conversationEntry, isolatedAgent } from "./agents-store.testing.js";
import { fleetStoreOver } from "./agents-registry.testing.js";
import { noPresences } from "../land/tests/landed-presence.testing.js";
import type { BeginTurn } from "../actor/conversation-decide.js";
import { openConversationsDb } from "../../store/conversations-db.js";
import { createFleet, type Fleet, type FleetStore } from "./agents-registry.js";
import { OWNER_READER } from "../../auth/scope/read-markers.js";
import { restoreLimitHolds } from "../actor/limit-hold.js";
import { pino } from "pino";
import { type PersistedAgent, type Remover, sqliteAgentsStore, worktreeOf } from "./agents-store.js";
import { sqliteTurnCheckpoints } from "../../store/journals/turn-checkpoints.js";
import { type JournalledTurn, sqliteTurnJournal } from "../../store/journals/turn-journal.js";
import type { LandedPresence, LandedPresences } from "../land/landed-presence.js";
import type { LandStanding, LandStandings } from "../land/standing.js";
import { type HeldReading, reopenedBy, sendableAt } from "../actor/limit-booking.js";

// Hand-dialed stand-in for land standing; real derivation needs a git repo per case (standing.integration.test.ts).
// This suite only pins the projection: which half wins, and what each surface reads off it.
const standings = (): LandStandings & { set: (id: string, standing: LandStanding, causes?: readonly LandConflictReason[]) => void } => {
    const verdicts = new Map<string, { standing: LandStanding; causes: readonly LandConflictReason[] }>();
    return {
        of: (id) => verdicts.get(id)?.standing ?? "idle",
        causesOf: (id) => verdicts.get(id)?.causes ?? [],
        refresh: async () => false,
        forget: (ids) => {
            for (const id of ids) {
                verdicts.delete(id);
            }
        },
        set: (id, standing, causes = []) => verdicts.set(id, { standing, causes }),
    };
};

// Hand-dialed stand-in for landed presence; real derivation needs a git repo per case
// (landed-presence.integration.test.ts).
// `set` with no reading is a probe that read the agent and found nothing of it missing.
const presences = (): LandedPresences & {
    set: (id: string, presence: LandedPresence | undefined) => void;
    noted: () => Remover[];
    // Who the last refresh was told was at work in the main tree.
    active: () => readonly Remover[];
} => {
    const readings = new Map<string, LandedPresence>();
    const read = new Set<string>();
    const noted: Remover[] = [];
    let active: readonly Remover[] = [];
    return {
        ...noPresences(),
        refresh: async (_entries, working = []) => {
            active = working;
            return false;
        },
        active: () => active,
        of: (id) => readings.get(id),
        measured: (id) => read.has(id),
        note: (remover) => void noted.push(remover),
        noted: () => noted,
        forget: (ids) => {
            for (const id of ids) {
                readings.delete(id);
            }
        },
        metrics: () => ({}),
        set: (id, presence) => {
            read.add(id);
            if (presence === undefined) {
                readings.delete(id);
            } else {
                readings.set(id, presence);
            }
        },
    };
};

// The real store over an in-memory database, seeded with `initial`, and what the database holds right now.
const memoryStore = (
    initial: PersistedAgent[] = [],
): FleetStore & { saved: () => PersistedAgent[]; entry: (id: string) => PersistedAgent | undefined } => {
    const store = fleetStoreOver(openConversationsDb(IN_MEMORY));
    store.agents.save(initial);
    const saved = () => store.agents.load();
    return { ...store, saved, entry: (id) => saved().find((held) => held.id === id) };
};

const turn = (overrides: Partial<BeginTurn> = {}): BeginTurn => ({
    conversationId: "c1",
    isolated: true,
    prompt: "Fix the login bug",
    profile: { agent: "claude", harness: "native" },
    ...overrides,
});

// A fleet over an empty store with nothing landed, and the same with c1's first turn running.
const emptyFleet = async () => {
    const store = memoryStore();
    const { agents: registry, conversations } = createFleet(store, standings(), presences());
    await registry.init();
    return { store, registry, conversations };
};
const begunFleet = async () => {
    const fleet = await emptyFleet();
    await beginTurn(fleet.conversations, turn(), 1_000);
    return fleet;
};
type Conversations = Fleet["conversations"];
const settle = (conversations: Conversations, at: number): Promise<unknown> => conversations.send("c1", { kind: "settle" }, at).settled;
const frame = (conversations: Conversations, said: AgentEvent, at?: number): unknown => conversations.send("c1", { kind: "frame", frame: said }, at);
// A turn that says `frames` and settles; `over` is what it was sent with.
const ranTurn = async (
    conversations: Conversations,
    at: number,
    frames: readonly AgentEvent[] = [],
    over: Partial<BeginTurn> = {},
): Promise<void> => {
    expect(await beginTurn(conversations, turn(over), at)).toBe("begun");
    for (const said of frames) {
        frame(conversations, said, at);
    }
    await settle(conversations, at + 500);
};

const ROOT = { repo: "root", base: "a".repeat(40) };
// What a land reports: one that went through, unless it says otherwise.
const outcome = (over: Partial<Parameters<Fleet["agents"]["recordLanded"]>[1]> = {}): Parameters<Fleet["agents"]["recordLanded"]>[1] => ({
    landed: true,
    changed: true,
    repos: [ROOT],
    diff: { files: 1, insertions: 1, deletions: 0 },
    ...over,
});

describe("agents registry", () => {
    // Every tab asks at once after a restart, and a probe's cost is its git reads, so one runs at a time. A caller that
    // arrives mid-probe gets the one after it, which cannot have started before whatever that caller changed.
    it("shares one standings probe among the boards asking at once, and follows it with one more for the late ones", async () => {
        let started = 0;
        const releases: (() => void)[] = [];
        const gated = {
            ...standings(),
            refresh: async () => {
                started += 1;
                await new Promise<void>((resolve) => releases.push(resolve));
                return false;
            },
        };
        const { agents: registry } = createFleet(memoryStore(), gated, presences());
        // Loading probes once on its own; this is the probe the boards below arrive in the middle of.
        await registry.init();
        expect(started).toBe(1);
        const boards = Promise.all([registry.refreshStandings(), registry.refreshStandings(), registry.refreshStandings()]);
        releases.shift()?.();
        await waitFor(() => expect(releases).toHaveLength(1));
        releases.shift()?.();
        await boards;
        expect(started).toBe(2);
        const later = registry.refreshStandings();
        await waitFor(() => expect(releases).toHaveLength(1));
        releases.shift()?.();
        await later;
    });

    // A fleet of one entry whose probes are counted; the feed's own word comes through `report` once it is watched.
    const probedFleet = async (entry: PersistedAgent = isolatedAgent([{ repo: "intentic", base: "b0" }])) => {
        let count = 0;
        const counted = {
            ...standings(),
            refresh: async () => {
                count += 1;
                return false;
            },
        };
        const { agents: registry } = createFleet(memoryStore([entry]), counted, presences());
        await registry.init();
        let report: (what: "refs" | "files") => void = () => undefined;
        const watch = (): void => {
            registry.watchStandings((changed) => {
                report = changed;
                return () => undefined;
            });
        };
        // How many probes a roster read costs.
        const read = async (): Promise<number> => {
            const before = count;
            await registry.refreshStandings();
            return count - before;
        };
        return { watch, report: (what: "refs" | "files") => report(what), read };
    };

    it("probes on every roster read until a feed is watched, then on a reported change alone, or once a minute old", async () => {
        const { watch, report, read } = await probedFleet();
        // Without a feed nothing can say an answer still holds.
        expect([await read(), await read()]).toEqual([1, 1]);
        watch();
        await read();
        expect([await read(), await read()]).toEqual([0, 0]);
        report("refs");
        expect(await read()).toBe(1);

        jest.useFakeTimers();
        try {
            report("refs");
            await read();
            jest.setSystemTime(Date.now() + 60_000);
            expect(await read()).toBe(0);
            jest.setSystemTime(Date.now() + 1);
            expect(await read()).toBe(1);
        } finally {
            jest.useRealTimers();
        }
    });

    // A file batch arrives every few seconds while agents write; it can move a standing only through a stored
    // `workspace` blocker or a land the main tree has not absorbed, so for a board with neither it is no reason to
    // re-read git. A ref moving still always is.
    const REPO = { repo: "intentic", base: "b0" };
    const LANDED = { ...REPO, landedTip: "t1", landedHead: "h1" };
    const refused = (reason: LandConflictReason) =>
        isolatedAgent([REPO], { landing: { conflicts: [{ repo: "intentic", paths: [{ path: "a.ts", reason }], clean: 0 }] } });
    it.each<[string, PersistedAgent, number]>([
        ["nothing landed, nothing refused", isolatedAgent([REPO]), 0],
        ["a refusal whose only premise is a sha", refused("diverged"), 0],
        ["a refusal on the user's uncommitted edits", refused("workspace"), 1],
        ["a land the main tree has not absorbed", isolatedAgent([LANDED]), 1],
        ["an absorbed land", isolatedAgent([{ ...LANDED, absorbed: 3 }]), 0],
        [
            "a land into a parent's checkout",
            { ...isolatedAgent([LANDED]), placement: { kind: "worktree", branch: "agent/c1", repos: [LANDED], landedInto: "parent" } },
            0,
        ],
    ])("re-derives on a ref always, and on a file batch only while a reading looks at files: %s", async (_name, entry, onFiles) => {
        const { watch, report, read } = await probedFleet(entry);
        watch();
        await read();
        report("files");
        expect(await read()).toBe(onFiles);
        report("refs");
        expect(await read()).toBe(1);
    });

    // A probe under way began after every change the feed has reported since; the standings it is about to replace may
    // be from before the change it was started for, so a roster read arriving now waits for it.
    it("a roster read arriving mid-probe with nothing reported since waits for that probe's answer", async () => {
        const verdicts = standings();
        const releases: (() => void)[] = [];
        const gated = {
            ...verdicts,
            refresh: async () => {
                await new Promise<void>((resolve) => releases.push(resolve));
                verdicts.set("c1", "ready");
                return true;
            },
        };
        const { agents: registry } = createFleet(memoryStore([isolatedAgent([{ repo: "intentic", base: "b0" }])]), gated, presences());
        const loading = registry.init();
        await waitFor(() => expect(releases).toHaveLength(1));
        releases.shift()?.();
        await loading;
        registry.watchStandings(() => () => undefined);
        verdicts.set("c1", "idle");
        const first = registry.refreshStandings();
        await waitFor(() => expect(releases).toHaveLength(1));
        let answered = false;
        const second = registry.refreshStandings().then(() => {
            answered = true;
        });
        await new Promise((resolve) => setImmediate(resolve));
        expect(answered).toBe(false);
        releases.shift()?.();
        await Promise.all([first, second]);
        expect(registry.get("c1")?.status).toBe("ready");
    });

    // The board never re-reads the roster by itself, so a refusal whose blocker was cleared (the edits in its way
    // committed) must be re-probed and published on the feed's word, or the card keeps asking for edits already gone.
    it("re-probes and publishes a refusing card by itself once the feed reports a change", async () => {
        const verdicts = standings();
        let probes = 0;
        const clearing = {
            ...verdicts,
            refresh: async () => {
                probes += 1;
                // What the real probe finds once the edits in the way are committed.
                verdicts.set("c1", "ready");
                return true;
            },
        };
        const stuck = isolatedAgent([{ repo: "intentic", base: "b0" }], {
            landing: { conflicts: [{ repo: "intentic", paths: [{ path: "a.ts", reason: "workspace" }], clean: 0 }] },
        });
        const { agents: registry } = createFleet(memoryStore([stuck]), clearing, presences(), { refusalRecheckMs: 5 });
        await registry.init();
        verdicts.set("c1", "conflict", ["workspace"]);
        await waitFor(() => expect(probes).toBe(1));
        let report: (() => void) | undefined;
        registry.watchStandings((changed) => {
            report = () => changed("refs");
            return () => undefined;
        });
        const frames: AgentSummary[][] = [];
        registry.subscribe((agents) => frames.push(agents));
        expect(frames.at(-1)?.[0]?.status).toBe("conflict");

        report?.();
        report?.();
        await waitFor(() => expect(frames.at(-1)?.[0]?.status).toBe("ready"));
        // One burst of reports, one probe.
        expect(probes).toBe(2);
    });

    it("tells a wait for an entry not yet opened the moment its turn opens it, and gives up at its deadline", async () => {
        const { registry, conversations } = await emptyFleet();
        const waiting = registry.entryOpened("c1", 60_000);
        expect(await beginTurn(conversations, turn(), 1_000)).toBe("begun");
        expect((await waiting)?.id).toBe("c1");
        // One already there is answered at once; one that never opens, at the deadline.
        expect((await registry.entryOpened("c1", 0))?.id).toBe("c1");
        expect(await registry.entryOpened("never", 1)).toBeUndefined();
    });

    // The frame `begin` publishes is what moves every board's card out of the lane it was sent from, and it is read
    // off in-memory entries, so it must not wait on the write: this store's save is held open, and the card is
    // published anyway. Synchronously, even — `begin` reaches its broadcast before it returns the promise the write
    // is behind.
    it("publishes the running card before the roster write lands", async () => {
        const store = memoryStore();
        const frames: string[][] = [];
        // What the board had been sent at the moment each write came in.
        const publishedAtWrite: string[][][] = [];
        const watched: FleetStore = {
            ...store,
            agents: {
                ...store.agents,
                save: (entries) => {
                    publishedAtWrite.push([...frames]);
                    store.agents.save(entries);
                },
            },
        };
        const { agents: registry, conversations } = createFleet(watched, standings(), presences());
        await registry.init();
        const unsubscribe = registry.subscribe((agents) => frames.push(agents.map((agent) => agent.status)));

        expect(await beginTurn(conversations, turn(), 1_000)).toBe("begun");

        expect(publishedAtWrite).toEqual([[[], ["running"]]]);
        expect(store.saved().map((agent) => agent.id)).toEqual(["c1"]);
        unsubscribe();
    });

    // The card dates itself by `answeredAt`: a land pressed hours later (a settle with no turn, as land-by-hand sends)
    // must leave the reader's "how long has it sat" alone, though it moves `updatedAt`.
    it("dates the provider's last answer, which a later settle with no turn under it does not move", async () => {
        const { registry, conversations } = await emptyFleet();
        expect(await beginTurn(conversations, turn(), 1_000)).toBe("begun");
        conversations.send("c1", { kind: "frame", frame: { kind: "delta", text: "done" } }, 1_200);
        conversations.send("c1", { kind: "frame", frame: { kind: "error", message: "limit" } }, 1_300);
        await settle(conversations, 1_500);
        expect(registry.entry("c1")?.answeredAt).toBe(1_200);

        await settle(conversations, 9_000_000);
        expect(registry.entry("c1")).toMatchObject({ answeredAt: 1_200, updatedAt: 9_000_000 });
        expect(registry.list().find((agent) => agent.id === "c1")?.answeredAt).toBe(1_200);
    });

    // The card's hover reads the window's fill (AgentCard `tileHint`). Held only in memory, it was gone after every
    // restart and through every turn until its loop reported again (2026-12-18).
    it("keeps the window's fill from a settled turn for the session it measured", async () => {
        const { registry, conversations } = await emptyFleet();
        const card = () => registry.list().find((agent) => agent.id === "c1");
        expect(await beginTurn(conversations, turn(), 1_000)).toBe("begun");
        conversations.send("c1", { kind: "frame", frame: { kind: "session", sessionId: "sess-1" } }, 1_100);
        conversations.send("c1", { kind: "frame", frame: { kind: "context_usage", tokens: 40_000, contextWindow: 200_000 } }, 1_200);
        await settle(conversations, 1_500);
        expect(registry.entry("c1")?.context).toStrictEqual({ tokens: 40_000, window: 200_000, session: "sess-1" });

        // The next turn starts with no reading of its own, and the card keeps the last one meanwhile.
        expect(await beginTurn(conversations, turn(), 2_000)).toBe("begun");
        expect(card()).toMatchObject({ contextTokens: 40_000, contextWindow: 200_000 });
        await settle(conversations, 2_500);
        expect(registry.entry("c1")?.context?.tokens).toBe(40_000);

        // A fresh session's turn that reports nothing drops the old session's reading.
        await conversations.send("c1", { kind: "session-cleared" }).settled;
        expect(await beginTurn(conversations, turn(), 3_000)).toBe("begun");
        conversations.send("c1", { kind: "frame", frame: { kind: "session", sessionId: "sess-2" } }, 3_100);
        expect(card()?.contextTokens).toBeUndefined();
        await settle(conversations, 3_500);
        expect(registry.entry("c1")?.context).toBeUndefined();
    });

    // Where the prompt cache is: with the account and model of the last turn the provider answered (pick/cache-left.ts).
    it("keeps what the last answered turn ran on, through a pick, a land by hand and a turn refused before it was answered", async () => {
        const { registry, conversations } = await emptyFleet();
        const on = (account: string) => turn({ profile: { agent: "claude", harness: "native", account, model: "opus" } });
        const ranOn = () => registry.entry("c1")?.context;
        expect(await beginTurn(conversations, on("a"), 1_000)).toBe("begun");
        conversations.send("c1", { kind: "frame", frame: { kind: "session", sessionId: "sess-1", account: "a" } }, 1_100);
        conversations.send("c1", { kind: "frame", frame: { kind: "context_usage", tokens: 40_000, contextWindow: 200_000, cachedAt: 1_200, cacheTtlMs: 3_600_000 } }, 1_200);
        await settle(conversations, 1_500);
        const first = { tokens: 40_000, window: 200_000, session: "sess-1", account: "a", model: "opus" };
        expect(ranOn()).toStrictEqual(first);
        expect(registry.list()[0]?.promptCache).toEqual({ at: 1_200, ttlMs: 3_600_000 });

        await registry.switchAccount("c1", "b", undefined, { at: 2_000 });
        await settle(conversations, 2_100);
        expect(ranOn()).toStrictEqual(first);
        // The card says the next message leaves that cache behind.
        expect(registry.list()[0]?.promptCache).toEqual({ at: 1_200, ttlMs: 3_600_000, left: true });

        expect(await beginTurn(conversations, on("b"), 3_000)).toBe("begun");
        conversations.send("c1", { kind: "frame", frame: { kind: "error", message: "limit", code: "rate_limit" } }, 3_100);
        await settle(conversations, 3_200);
        expect(ranOn()).toStrictEqual(first);

        expect(await beginTurn(conversations, on("b"), 4_000)).toBe("begun");
        conversations.send("c1", { kind: "frame", frame: { kind: "delta", text: "done" } }, 4_100);
        await settle(conversations, 4_200);
        expect(ranOn()).toStrictEqual({ ...first, account: "b" });
    });

    it("writes the session id through to the store as the frame arrives, not at the finish that flushes it", async () => {
        const { store, registry, conversations } = await begunFleet();
        frame(conversations, { kind: "session", sessionId: "sess-1" });

        // Awaits `setTitle` to flush the fire-and-forget session write, like a persisting caller would.
        await registry.setTitle("c1", "Fix the login bug", "user");
        expect(store.entry("c1")?.sessionId).toBe("sess-1");

        // A session switch mid-turn (a handoff) moves the pointer with it.
        frame(conversations, { kind: "session", sessionId: "sess-2" });
        await settle(conversations, 2_000);
        expect(store.entry("c1")?.sessionId).toBe("sess-2");
    });

    // Stores the frame's account, not the request's: an account-less request is served by whichever connected account
    // has headroom.
    it("records the account that actually served the turn, whatever the request asked for", async () => {
        const { store, registry, conversations } = await emptyFleet();

        await beginTurn(conversations, turn(), 1_000);
        frame(conversations, { kind: "session", sessionId: "sess-1", account: "acct-work" });
        await registry.setTitle("c1", "Fix the login bug", "user");
        expect(store.entry("c1")).toMatchObject({ sessionId: "sess-1", profile: { account: "acct-work" } });

        // A frame naming no account does not clear a previously recorded one.
        frame(conversations, { kind: "session", sessionId: "sess-2" });
        await settle(conversations, 2_000);
        expect(store.entry("c1")).toMatchObject({ sessionId: "sess-2", profile: { account: "acct-work" } });
    });

    // An account belongs to the provider that minted it. Carried onto another provider's profile it would be latched into
    // that provider's next turn naming none, which then fell to whichever of its own accounts came first.
    it("carries no account across a provider change the turn named none for, and keeps it on the same provider", async () => {
        const { store, registry, conversations } = await emptyFleet();
        await beginTurn(conversations, turn({ profile: { agent: "claude", harness: "native", account: "acct-work" } }), 1_000);
        await settle(conversations, 2_000);

        await beginTurn(conversations, turn({ profile: { agent: "claude", harness: "native" } }), 3_000);
        await settle(conversations, 4_000);
        await registry.setTitle("c1", "Port the parser", "user");
        expect(store.entry("c1")?.profile).toMatchObject({ provider: "claude", account: "acct-work" });

        await beginTurn(conversations, turn({ profile: { agent: "codex", harness: "native" } }), 5_000);
        await settle(conversations, 6_000);
        await registry.setTitle("c1", "Port the parser, on Codex", "user");
        const moved = store.entry("c1")?.profile;
        expect(moved?.provider).toBe("codex");
        expect(moved?.account).toBeUndefined();
    });

    it("drops the previous provider's model and tier from the board and saved profile", async () => {
        const { store, registry, conversations } = await emptyFleet();
        await beginTurn(
            conversations,
            turn({ profile: { agent: "kimi", harness: "native", model: "kimi-k3.1-pro", effort: "high", thinking: true, fast: true } }),
            1_000,
        );
        frame(conversations, { kind: "session", sessionId: "kimi-session" });
        await settle(conversations, 2_000);

        await beginTurn(conversations, turn({ profile: { agent: "claude", harness: "native" } }), 3_000);
        expect(registry.get("c1")).toMatchObject({ provider: "claude", status: "running" });
        expect(conversations.sessionIdOf("c1")).toBeUndefined();
        expect([registry.get("c1")?.model, registry.get("c1")?.effort, registry.get("c1")?.thinking, registry.get("c1")?.fast]).toEqual([
            undefined,
            undefined,
            undefined,
            undefined,
        ]);
        await settle(conversations, 4_000);
        expect(store.entry("c1")?.profile).toEqual({ provider: "claude", harness: "native" });
        const reloaded = createFleet(store, standings(), presences()).agents;
        await reloaded.init();
        expect(reloaded.entry("c1")?.profile).toEqual({ provider: "claude", harness: "native" });
        expect(reloaded.entry("c1")?.sessionId).toBeUndefined();
    });

    it("clearSession drops the pointer so the next turn opens a fresh provider thread", async () => {
        const { conversations } = await begunFleet();
        frame(conversations, { kind: "session", sessionId: "sess-1" });
        expect(conversations.sessionIdOf("c1")).toBe("sess-1");

        await conversations.send("c1", { kind: "session-cleared" }).settled;
        // `sessionIdOf` checks the live pending id and the persisted one.
        expect(conversations.sessionIdOf("c1")).toBeUndefined();
        await settle(conversations, 2_000);
        expect(conversations.sessionIdOf("c1")).toBeUndefined();
    });

    it("latches placement to the conversation instead of accepting a later request's stale posture", async () => {
        const { registry, conversations } = await emptyFleet();

        await beginTurn(conversations, turn({ conversationId: "workspace", isolated: false }), 1_000);
        await conversations.send("workspace", { kind: "settle" }, 1_100).settled;
        await beginTurn(conversations, turn({ conversationId: "workspace", isolated: true }), 1_200);
        expect(registry.get("workspace")).not.toHaveProperty("branch");

        await beginTurn(conversations, turn({ conversationId: "isolated", isolated: true }), 2_000);
        await conversations.send("isolated", { kind: "settle" }, 2_100).settled;
        await beginTurn(conversations, turn({ conversationId: "isolated", isolated: false }), 2_200);
        expect(registry.get("isolated")?.branch).toBe("agent/isolated");
    });

    it("holds an ending's own answer across turns and clears it on null", async () => {
        const { registry, conversations } = await begunFleet();
        // Set mid-turn: the offer is typically pressed while the dead turn is still unwinding.
        expect((await registry.setBreakPolicy("c1", "outage", "retry"))?.outagePolicy).toBe("retry");
        await settle(conversations, 2_000);
        await beginTurn(conversations, turn({ prompt: "keep going" }), 3_000);
        expect(registry.get("c1")?.outagePolicy).toBe("retry");
        await settle(conversations, 4_000);
        // `wait` is a real answer ('stop resuming'), distinct from the default, which may itself be `retry`.
        expect((await registry.setBreakPolicy("c1", "outage", "wait"))?.outagePolicy).toBe("wait");
        // Only the named ending moves; the other two keep whatever this conversation already said.
        await registry.setBreakPolicy("c1", "limit", "move");
        expect((await registry.setBreakPolicy("c1", "outage", "retry"))?.limitPolicy).toBe("move");
        // null is what hands that one ending back to the default.
        expect((await registry.setBreakPolicy("c1", "outage", null))?.outagePolicy).toBeUndefined();
        expect(registry.entry("c1")?.postures.outage).toBeUndefined();
        expect(await registry.setBreakPolicy("nope", "outage", "retry")).toBeUndefined();
        // An answer the ending cannot take is refused rather than stored: no pass would ever read it.
        expect(await registry.setBreakPolicy("c1", "outage", "move")).toBeUndefined();
        expect(registry.entry("c1")?.postures.outage).toBeUndefined();
    });

    // A spawned child opens with its own answer to a spent allowance (children.ts). Only the opening turn's is read, so
    // what the owner answers since, a cleared override included, is never overwritten by a later turn carrying it again.
    it("opens with the answers its opening turn gives, and no later turn's replaces what the owner answered since", async () => {
        const { registry, conversations } = await emptyFleet();
        const opening = turn({ postures: { limit: "resend" } });
        await beginTurn(conversations, opening, 1_000);
        expect(registry.entry("c1")?.postures).toEqual({ limit: "resend" });
        expect(registry.get("c1")?.limitPolicy).toBe("resend");
        await settle(conversations, 2_000);

        await registry.setBreakPolicy("c1", "limit", "wait");
        await beginTurn(conversations, opening, 3_000);
        expect(registry.entry("c1")?.postures).toEqual({ limit: "wait" });
        await settle(conversations, 4_000);

        // Cleared is an answer too: the conversation inherits the sandbox's, and a turn carrying one does not arm it.
        await registry.setBreakPolicy("c1", "limit", null);
        await beginTurn(conversations, opening, 5_000);
        expect(registry.entry("c1")?.postures).toEqual({});
        expect(registry.get("c1")?.limitPolicy).toBeUndefined();
    });

    // A fork carries its source's unlanded files: one cut from a chat kept separate must not land them by itself.
    it("opens a fork held where its source is, which its owner can still answer", async () => {
        const { registry, conversations } = await emptyFleet();
        await beginTurn(conversations, turn(), 1_000);
        await registry.setAutoLand("c1", false);
        const fork = turn({ conversationId: "c2", forkedFrom: { conversationId: "c1", index: 0, files: "now" } });
        await beginTurn(conversations, fork, 2_000);
        expect(registry.get("c2")?.autoLand).toBe(false);
        await conversations.send("c2", { kind: "settle" }, 3_000).settled;
        await registry.setAutoLand("c2", null);
        await beginTurn(conversations, fork, 4_000);
        expect(registry.get("c2")?.autoLand).toBeUndefined();
    });

    it("leaves updatedAt on a settled card alone: observe must not steal recency from a fresher finish", async () => {
        const { registry, conversations } = await begunFleet();
        await settle(conversations, 2_000);
        frame(conversations, { kind: "delta", text: "a subagent frame on a parent that already settled" });
        expect(registry.get("c1")?.updatedAt).toBe(2_000);
    });

    // The queue is the one piece of a conversation's live state its entry carries: a restart must not lose a word of it.
    it("keeps what waits in the conversation's queue across a restart, held as it was, and shows it before any turn runs", async () => {
        const store = memoryStore();
        const first = createFleet(store, standings(), presences());
        await first.agents.init();
        await beginTurn(first.conversations, turn(), 1_000);
        const item = {
            id: "m-1",
            voice: "person",
            queuedAt: 1_500,
            turn: { conversationId: "c1", prompt: "and the docs", messageId: "m-1" },
        } as const;
        await first.conversations.send("c1", { kind: "queue-joined", item }).settled;
        await first.conversations.send("c1", { kind: "stop", ending: "stopped" }).settled;

        const after = createFleet(store, standings(), presences());
        await after.agents.init();
        expect(after.agents.get("c1")?.queue).toEqual({
            // Who will serve the words rides the view too: a request that names no one goes on the defaults.
            items: [
                { id: "m-1", text: "and the docs", voice: "person", queuedAt: 1_500, revision: 1, serves: { agent: "claude", harness: "native" } },
            ],
            revision: 2,
            paused: "stopped",
        });
        expect(after.conversations.queued("c1")).toEqual({ items: [{ ...item, revision: 1 }], revision: 2, paused: "stopped" });
    });

    // Dismissal settles immediately, unlike a stop. The card must never read `running` in between, even though the
    // transitional `dismissing` publish is skipped and finish's own broadcast covers the gap.
    it("publishes a dismissal at the press, under the ending it is heading for", async () => {
        const { store, registry, conversations } = await begunFleet();
        frame(conversations, { kind: "question", requestId: "q1", questions: [] });
        const frames: (string | undefined)[] = [];
        const unsubscribe = registry.subscribe((agents) => frames.push(agents[0]?.status));
        conversations.send("c1", { kind: "stop", ending: "dismissed" });
        expect(frames.at(-1)).toBe("dismissing");
        // The turn is still live; only the card's question is gone.
        expect(registry.get("c1")?.attention.question).toBe(false);
        expect(conversations.running("c1")).toBe(true);
        await settle(conversations, 2_000);
        expect(registry.get("c1")?.status).toBe("idle");
        expect(store.entry("c1")?.ending).toEqual({ kind: "idle" });
        // `dismissing` and `idle` are both filed under the Finished lane (`laneOf`), so the card never moves lanes.
        expect(frames.at(-1)).toBe("idle");
        expect(frames).not.toContain("running");
        unsubscribe();
    });

    // Guards the whole roster refresh in one `finally`; a repo throwing here must not silence any other conversation's
    // probe.
    it("a probe that throws cannot fail a turn, and does not silence the other one", async () => {
        const failing: LandStandings = {
            of: () => "idle",
            causesOf: () => [],
            refresh: async () => {
                throw new Error(`fatal: cannot change to '${WORKSPACE_ROOT}/deleted': No such file or directory`);
            },
            forget: () => {},
        };
        const moving = presences();
        // Presence refresh still succeeds; only standings is made to throw.
        const { agents: registry, conversations } = createFleet(memoryStore(), failing, { ...moving, refresh: async () => true });
        await registry.init();
        await beginTurn(conversations, turn(), 1_000);
        const frames: (string | undefined)[] = [];
        const unsubscribe = registry.subscribe((agents) => frames.push(agents[0]?.status));
        await expect(conversations.send("c1", { kind: "settle" }, 2_000).settled).resolves.toBeUndefined();
        await expect(registry.refreshStandings()).resolves.toBeUndefined();
        unsubscribe();
        expect(registry.get("c1")?.status).toBe("idle");
        expect(frames).toContain("idle");
    });

    // Precedence: live turn, then the last ending, then land standing; only `idle` yields. An error or interruption
    // outranks branch work, and a clean turn keeps no land verdict of its own.
    it("projects the land standing under a clean ending, and never over an error or an interruption", async () => {
        const store = memoryStore();
        const land = standings();
        const { agents: registry, conversations } = createFleet(store, land, presences());
        await registry.init();
        await beginTurn(conversations, turn(), 1_000);
        await settle(conversations, 2_000);
        expect(registry.get("c1")?.status).toBe("idle");

        land.set("c1", "conflict", ["workspace"]);
        expect(registry.get("c1")?.status).toBe("conflict");
        // `attention.conflict` reads the same derived verdict, not a stored status.
        expect(registry.get("c1")?.attention.conflict).toBe(true);
        // ...and the causes ride the same verdict, so a card can tell whose press clears it.
        expect(registry.get("c1")?.conflictCauses).toEqual(["workspace"]);
        // The land verdict is never persisted; the stored status stays `idle`.
        expect(store.entry("c1")?.ending).toEqual({ kind: "idle" });

        land.set("c1", "ready");
        expect(registry.get("c1")?.status).toBe("ready");
        expect(registry.get("c1")?.attention.conflict).toBe(false);
        // Nothing is refusing, so nothing names a cause: a list left here would offer a press about nothing.
        expect(registry.get("c1")?.conflictCauses).toBeUndefined();

        // An error outranks the branch's land standing.
        await beginTurn(conversations, turn(), 3_000);
        frame(conversations, { kind: "error", message: "boom" });
        await settle(conversations, 4_000);
        expect(registry.get("c1")?.status).toBe("error");
    });

    // The lease is what keeps a second press from rebasing the worktree the first land is reading; the status is what
    // the card wears meanwhile, above the ending the last turn wrote, below a live turn.
    it("a land lease reads as `landing` from the claim to the last release, and queues a second land behind the first", async () => {
        const { registry, conversations } = await begunFleet();
        frame(conversations, { kind: "error", message: "boom" });
        await settle(conversations, 2_000);
        expect(registry.get("c1")?.status).toBe("error");

        let release: () => void = () => undefined;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const first = conversations.withLandLease("c1", async () => {
            await gate;
            return "first";
        });
        // Claimed synchronously: a request asking right after the claim already sees it.
        expect(conversations.landing("c1")).toBe(true);
        expect(registry.get("c1")?.status).toBe("landing");

        let secondRan = false;
        const second = conversations.withLandLease("c1", async () => {
            secondRan = true;
            return "second";
        });
        await new Promise((resolve) => setImmediate(resolve));
        expect(secondRan).toBe(false);

        release();
        expect(await first).toBe("first");
        expect(await second).toBe("second");
        expect(conversations.landing("c1")).toBe(false);
        expect(registry.get("c1")?.status).toBe("error");
    });

    it("a land lease is released when its work throws, and a running turn keeps its own status over it", async () => {
        const { registry, conversations } = await begunFleet();
        await settle(conversations, 2_000);
        await expect(
            conversations.withLandLease("c1", async () => {
                throw new Error("git refused");
            }),
        ).rejects.toThrow("git refused");
        expect(conversations.landing("c1")).toBe(false);
        expect(registry.get("c1")?.status).toBe("idle");

        // A running turn's own end-of-turn land is still that turn running, not a card that stopped to land.
        await beginTurn(conversations, turn(), 3_000);
        let release: () => void = () => undefined;
        const lease = conversations.withLandLease(
            "c1",
            () =>
                new Promise<void>((resolve) => {
                    release = resolve;
                }),
        );
        expect(conversations.landing("c1")).toBe(true);
        expect(registry.get("c1")?.status).toBe("running");
        // The lease's work starts on the next tick; `release` is bound only once it has.
        await new Promise((resolve) => setImmediate(resolve));
        release();
        await lease;
        await settle(conversations, 4_000);
    });

    // A pressed Land waited on a git read of every live conversation, when the land moved one card's standing.
    it("recordLanded answers on the landed card's own standing, with the pass over the board following it", async () => {
        const read: string[][] = [];
        const board = Promise.withResolvers<boolean>();
        let landed = false;
        const own = {
            ...standings(),
            of: () => (landed ? ("landed" as const) : ("ready" as const)),
            refresh: async (entries: readonly { readonly id: string }[]) => {
                read.push(entries.map((entry) => entry.id));
                landed = true;
                return true;
            },
        };
        const { agents: registry, conversations } = createFleet(memoryStore(), own, { ...presences(), refresh: () => board.promise });
        void registry.init();
        await beginTurn(conversations, turn(), 1_000);
        await beginTurn(conversations, { ...turn(), conversationId: "c2" }, 1_000);
        await registry.recordWorktree("c1", [ROOT]);
        read.length = 0;
        landed = false;
        await registry.recordLanded("c1", outcome({ repos: [{ ...ROOT, landedTip: "b".repeat(40) }] }));
        expect(read).toEqual([["c1"]]);
        board.resolve(false);
    });

    // The sentence describes the claim at its landedTips: a later land that moves one puts different work in the tree,
    // and the old sentence would head its commit; a measure that moves none changes nothing it described.
    it("recordLanded retires the drafted message once a landedTip moves, and keeps it across a land that moves none", async () => {
        const { store, registry } = await begunFleet();
        await registry.recordWorktree("c1", [ROOT]);
        const landedAt = (tip: string, landed: boolean) =>
            registry.recordLanded("c1", outcome({ landed, changed: landed, repos: [{ ...ROOT, landedTip: tip }] }));
        await landedAt("b".repeat(40), true);
        await registry.setLandedSubject("c1", { subject: "fix: cascading markers", note: "Markers stop cascading." });
        registry.setLandedMessageDraft("c1", { startedAt: 1_500, steps: [], outcome: "written", finishedAt: 1_600 });

        await landedAt("b".repeat(40), false);
        expect(registry.get("c1")?.landedMessage).toEqual({ subject: "fix: cascading markers", note: "Markers stop cascading." });
        expect(registry.get("c1")?.landedMessageDraft?.outcome).toBe("written");

        await landedAt("c".repeat(40), true);
        expect(registry.get("c1")?.landedMessage).toBeUndefined();
        expect(registry.get("c1")?.landedMessageDraft).toBeUndefined();
        const saved = store.entry("c1");
        expect(saved?.landing.message).toBeUndefined();
    });

    it("setLandedSubject keeps the release note and the breaking warning whole, and bounds the subject by git's header limit rather than a card's width", async () => {
        const { store, registry } = await begunFleet();
        const note = "You can now create, edit, and manage custom skills for your agent directly in the sandbox, without editing a file by hand.";
        const breaking =
            "The old skills folder is no longer read — move anything you keep there into the skills panel before updating, or it stops loading.";
        await registry.setLandedSubject("c1", { subject: "f".repeat(120), note, breaking });
        const saved = () => store.entry("c1");
        expect(saved()?.landing.message?.note).toBe(note);
        expect(saved()?.landing.message?.breaking).toBe(breaking);
        expect(saved()?.landing.message?.subject).toHaveLength(MAX_SUBJECT_LENGTH);
        expect(MAX_SUBJECT_LENGTH).toBeGreaterThan(80);

        // Same cap enforced even if the model ignores the 'one sentence' guidance in the prompt.
        await registry.setLandedSubject("c1", { subject: "skills panel", note: "n".repeat(500) });
        expect(saved()?.landing.message?.note).toHaveLength(MAX_NOTE_LENGTH);
    });

    // A land that broke (git refused, or the checkout lost its link) is not the turn's failure: the next turn clears that,
    // and the card read Finished with a check mark while the work was still stuck on its branch.
    it("a land that broke stays on the card through later turns, until a land runs to a verdict", async () => {
        const { store, registry, conversations } = await begunFleet();
        await registry.recordWorktree("c1", [ROOT]);
        await registry.recordLandFailure("c1", { reason: "This agent's copy of the workspace lost its link", code: "unlinked" });
        await settle(conversations, 2_000);
        await beginTurn(conversations, turn({ prompt: "Continue" }), 3_000);
        await settle(conversations, 4_000);
        expect(registry.get("c1")?.landFailure).toEqual({
            reason: "This agent's copy of the workspace lost its link",
            code: "unlinked",
            at: expect.any(Number),
        });

        // A measure that holds the work on its branch says nothing of whether a land would now go through.
        const repos = [ROOT];
        await registry.recordLanded("c1", outcome({ landed: false, held: true, repos }));
        expect(store.entry("c1")?.landing.failure?.code).toBe("unlinked");

        await registry.recordLanded("c1", outcome({ repos: [{ ...ROOT, landedTip: "b".repeat(40) }] }));
        expect(registry.get("c1")?.landFailure).toBeUndefined();
        expect(store.entry("c1")?.landing.failure).toBeUndefined();
    });

    // A land into a project sandbox's folder is delivered to the folder on the computer too
    // (land/project-delivery.ts); what became of that speaks for one land, so the next land that moves the tips clears it.
    it("a land's delivery rides the card until the next land moves the tips", async () => {
        const { store, registry } = await begunFleet();
        await registry.recordWorktree("c1", [{ repo: "my-app", base: "a".repeat(40) }]);
        const landed = (tip: string) => ({
            landed: true,
            changed: true,
            repos: [{ repo: "my-app", base: "a".repeat(40), landedTip: tip }],
            diff: { files: 1, insertions: 1, deletions: 0 },
        });
        await registry.recordLanded("c1", landed("b".repeat(40)));
        const delivery = {
            state: "partial" as const,
            at: 2_000,
            project: "my-app",
            folder: "/home/ada/my-app",
            applied: 2,
            conflicts: [{ path: "src/app.ts", reason: "edited" as const }],
            point: "rp-1",
        };
        await registry.recordDelivery("c1", delivery);
        expect(registry.get("c1")?.delivery).toEqual(delivery);
        expect(store.entry("c1")?.landing.delivery).toEqual(delivery);

        // A measure that moves no tip is not a land: the delivery still speaks for the last one.
        await registry.recordLanded("c1", outcome({ ...landed("b".repeat(40)), landed: false, held: true }));
        expect(registry.get("c1")?.delivery).toEqual(delivery);

        await registry.recordLanded("c1", landed("c".repeat(40)));
        expect(registry.get("c1")?.delivery).toBeUndefined();
        expect(store.entry("c1")?.landing.delivery).toBeUndefined();
    });

    it("the oldest permission a running turn waits on rides the card with its line, and leaves with its release", async () => {
        const { registry, conversations } = await begunFleet();
        frame(conversations, { kind: "question", requestId: "q1", questions: [] });
        expect(registry.get("c1")?.permissionAsk).toBeUndefined();
        const program: ProgramAsk = { text: "pnpm build", language: "bash", truncated: false, spans: [] };
        frame(conversations, { kind: "permission", requestId: "perm1", toolName: "Bash", title: "Run `pnpm build`?", program });
        frame(conversations, { kind: "permission", requestId: "perm2", toolName: "WebFetch" });
        expect(registry.get("c1")?.permissionAsk).toEqual({ requestId: "perm1", ask: "Run `pnpm build`?", program });
        frame(conversations, { kind: "resolved", requestId: "perm1" });
        expect(registry.get("c1")?.permissionAsk).toEqual({ requestId: "perm2", ask: "WebFetch" });
        frame(conversations, { kind: "resolved", requestId: "perm2" });
        expect(registry.get("c1")?.permissionAsk).toBeUndefined();
    });

    // The probe names who took landed work out (landed-presence.ts); the card names an agent by its title, and the
    // record keeps the name across a restart until a reading finds nothing missing.
    it("who took landed work out rides the card, an agent by its title, and is kept on the record while it stands", async () => {
        const store = memoryStore();
        const probe = presences();
        const { agents: registry, conversations } = createFleet(store, standings(), probe);
        await registry.init();
        await beginTurn(conversations, turn({ conversationId: "orch", isolated: false, title: "Orchestrator" }), 500);
        await beginTurn(conversations, turn(), 1_000);
        await registry.recordWorktree("c1", [ROOT]);
        probe.set("c1", { landed: 2, present: 0, removedBy: { kind: "agent", id: "orch" } });
        await registry.refreshStandings();
        // A main-tree conversation whose turn runs is who the probe may name; a worktree one never takes work out by hand.
        expect(probe.active()).toEqual([{ kind: "agent", id: "orch" }]);
        expect(registry.get("c1")?.landedPresence).toEqual({
            landed: 2,
            present: 0,
            removedBy: { kind: "agent", id: "orch", title: "Orchestrator" },
        });
        expect(store.entry("c1")?.landing.removedBy).toEqual({ kind: "agent", id: "orch" });

        probe.set("c1", undefined);
        await registry.refreshStandings();
        expect(registry.get("c1")?.landedPresence).toBeUndefined();
        expect(store.entry("c1")?.landing.removedBy).toBeUndefined();
    });

    // Every surface that explains a conflict (standing, review, the resolve action) reads off the stored report; a
    // measure land touches none of that and must not clear it.
    it("a measure land settles the books without retiring the last refusal", async () => {
        const { store, registry } = await begunFleet();
        await registry.recordWorktree("c1", [ROOT]);
        const conflicts = [{ repo: "root", paths: [{ path: "app.ts", reason: "diverged" as const }], clean: 2 }];
        await registry.recordLanded("c1", outcome({ landed: false, diff: { files: 3, insertions: 10, deletions: 1 }, conflicts }));

        // Turn ended (stopped/dismissed): books settle, the delta stays on the branch, and the measure's own verdict
        // (the conflict still standing) is what the card keeps.
        await registry.recordLanded("c1", outcome({ landed: false, held: true, diff: { files: 4, insertions: 12, deletions: 1 }, conflicts }));
        const settled = store.entry("c1");
        expect(settled?.landing.conflicts).toEqual(conflicts);
        expect(settled?.landing.diff?.files).toBe(4);

        // A measure that found the delta applies is a verdict too: held, and no longer refused.
        await registry.recordLanded("c1", outcome({ landed: false, held: true, diff: { files: 4, insertions: 12, deletions: 1 } }));
        expect(store.entry("c1")?.landing.conflicts).toBeUndefined();
        await registry.recordLanded("c1", outcome({ landed: false, diff: { files: 3, insertions: 10, deletions: 1 }, conflicts }));

        // A real land still has the final say, clearing the conflict report.
        await registry.recordLanded(
            "c1",
            outcome({ repos: [{ ...ROOT, landedTip: "b".repeat(40) }], diff: { files: 4, insertions: 12, deletions: 1 } }),
        );
        expect(store.entry("c1")?.landing.conflicts).toBeUndefined();
    });

    // Needed so the next turn's plan re-states preamble notes a compaction summarized away (turn-plan.ts).
    it("files a compaction under the turn it happened in, once per turn, and persists it", async () => {
        const { store, registry, conversations } = await begunFleet();
        frame(conversations, { kind: "compact", trigger: "auto" });
        // Filed against the pre-increment count: the first turn is 0, turn 1 is the one retold.
        expect(registry.entry("c1")?.compactedTurn).toBe(0);
        await settle(conversations, 2_000);
        expect(registry.entry("c1")?.totals.turns).toBe(1);

        await beginTurn(conversations, turn({ prompt: "again" }), 3_000);
        frame(conversations, { kind: "compact", trigger: "auto" });
        frame(conversations, { kind: "compact", trigger: "manual" });
        expect(registry.entry("c1")?.compactedTurn).toBe(1);
        await settle(conversations, 4_000);

        expect(store.entry("c1")?.compactedTurn).toBe(1);
    });

    // Where a card belongs reads the standing of what it rides under, so a parent's progress can move its children's.
    it("says where each card belongs, and sends a child along when its parent's progress moved what it asks for", async () => {
        const { agents: registry, conversations } = createFleet(memoryStore(), standings(), presences(), { rosterWindowMs: 20 });
        await registry.init();
        await beginTurn(conversations, turn(), 1_000);
        await beginTurn(conversations, turn({ conversationId: "c2", prompt: "Port the tests", startedBy: "agent:c1" }), 1_000);
        await beginTurn(conversations, turn({ conversationId: "c3", prompt: "Unrelated" }), 1_000);
        conversations.send("c2", { kind: "frame", frame: { kind: "error", message: "boom" } }, 2_000);
        await conversations.send("c2", { kind: "settle" }, 2_000).settled;
        const boards = (agents: readonly AgentSummary[]) => Object.fromEntries(agents.map((agent) => [agent.id, agent.board]));
        const sends: ReturnType<typeof boards>[] = [];
        const unsubscribe = registry.subscribe((agents) => sends.push(boards(agents)), "changes");
        // A child stopped under a parent still at work is that parent's news first.
        expect(sends).toEqual([
            {
                c1: { lane: "active", why: "none" },
                c2: { lane: "attention", why: "error", rides: { under: "c1", asks: "active" } },
                c3: { lane: "active", why: "none" },
            },
        ]);

        const step = (id: string, at: number) =>
            conversations.send("c1", { kind: "frame", frame: { kind: "tool_call", id, name: id, category: "edit", status: "in_progress" } }, at);
        step("Read", 3_000);
        await waitFor(() => expect(sends).toHaveLength(2));
        // The parent moved past it, which its own progress alone says; the card beside them is not sent.
        expect(sends.at(-1)).toEqual({
            c1: { lane: "active", why: "none" },
            c2: { lane: "attention", why: "error", rides: { under: "c1", asks: "finished" } },
        });
        step("Edit", 4_000);
        await waitFor(() => expect(sends).toHaveLength(3));
        expect(sends.at(-1)).toEqual({ c1: { lane: "active", why: "none" } });
        // One card answered alone carries the place the listeners hold for it, and an archived one none.
        expect((await registry.markSeen("c2", OWNER_READER, 5_000))?.board).toEqual({
            lane: "attention",
            why: "error",
            rides: { under: "c1", asks: "finished" },
        });
        await registry.setArchived(["c2"], 6_000);
        expect(registry.get("c2")?.board).toBeUndefined();
        unsubscribe();
        expect(registry.get("c1")?.board).toBeUndefined();
    });

    // Each write path replaces `entries` wholesale; a write that carried the whole roster would let one overlapping change
    // land on top of another's and silently drop it.
    it("concurrent writes all survive the round-trip to disk", async () => {
        const { store, registry, conversations } = await emptyFleet();
        for (const id of ["c1", "c2", "c3"]) {
            await beginTurn(conversations, turn({ conversationId: id }), 1_000);
            await conversations.send(id, { kind: "settle" }, 2_000).settled;
        }

        await Promise.all([registry.setArchived(["c1"], 5_000), registry.setArchived(["c2"], 5_001), registry.markSeen("c3", OWNER_READER, 5_002)]);

        expect(store.entry("c1")?.archivedAt).toBe(5_000);
        expect(store.saved().find((entry) => entry.id === "c2")?.archivedAt).toBe(5_001);
        expect(store.saved().find((entry) => entry.id === "c3")?.social.seenAt).toBe(5_002);
    });

    // The probe reads the board alone and keeps its verdicts in memory, so a restart used to read every archived card as
    // idle, landed or not (shinobi-society, 2026-11-30). The standing is stamped as it is filed away; a row archived
    // before the stamp is read off its record, landed when a land of its went through.
    it("an archived card keeps its land standing across a restart", async () => {
        const repo = { repo: "root", base: "b0" };
        const store = memoryStore([
            isolatedAgent([repo], { id: "landed" }),
            isolatedAgent([repo], { id: "held" }),
            isolatedAgent([repo], { id: "empty" }),
            isolatedAgent([{ ...repo, landedTip: "t1" }], { id: "old-landed", archivedAt: 1_000 }),
            isolatedAgent([repo], { id: "old-empty", archivedAt: 1_000 }),
        ]);
        const verdicts = standings();
        verdicts.set("landed", "landed");
        verdicts.set("held", "ready");
        const { agents: first } = createFleet(store, verdicts, presences());
        await first.init();
        await first.setArchived(["landed", "held", "empty"], 5_000);

        const { agents: second } = createFleet(store, standings(), presences());
        await second.init();
        const statuses = Object.fromEntries(second.listArchived().map((agent) => [agent.id, agent.status]));
        expect(statuses).toEqual({ landed: "landed", held: "ready", empty: "idle", "old-landed": "landed", "old-empty": "idle" });
        expect(second.standingOf("held")).toBe("ready");

        // Back on the board, the live probe answers for it again.
        await second.clearArchived(["landed"]);
        expect(store.saved().find((entry) => entry.id === "landed")?.archivedStanding).toBeUndefined();
        expect(second.get("landed")?.status).toBe("idle");
    });

    // Only the exact (landedHead, landedTip) pair the scan measured may take the mark; anything else is stale.
    it("markLandingAbsorbed stamps the measured landing, persists it, and refuses every other row", async () => {
        const { store, registry, conversations } = await begunFleet();
        await settle(conversations, 2_000);
        await registry.recordLanded("c1", outcome({ repos: [{ repo: "root", base: "b1", landedTip: "t1", landedHead: "h1", landedAt: 3_000 }] }));

        // A mismatched hash (a stale scan racing a newer land) is a no-op.
        await registry.markLandingAbsorbed("c1", "root", "h0", "t1", 4);
        expect(worktreeOf(registry.entry("c1"))?.repos[0]?.absorbed).toBeUndefined();

        await registry.markLandingAbsorbed("c1", "root", "h1", "t1", 4);
        expect(worktreeOf(registry.entry("c1"))?.repos[0]?.absorbed).toBe(4);
        // Idempotent: a second mark, even with a different size, changes nothing.
        await registry.markLandingAbsorbed("c1", "root", "h1", "t1", 9);
        expect(worktreeOf(registry.entry("c1"))?.repos[0]?.absorbed).toBe(4);
        // Unknown agent or repo ids are silently ignored.
        await registry.markLandingAbsorbed("gone", "root", "h1", "t1", 1);
        await registry.markLandingAbsorbed("c1", "nested", "h1", "t1", 1);

        // Persists across a restart; the store round-trip is what this proves.
        const { agents: restarted } = createFleet(store, standings(), presences());
        await restarted.init();
        expect(worktreeOf(restarted.entry("c1"))?.repos[0]?.absorbed).toBe(4);

        // A fresh `recordLanded` row has no `absorbed` mark: a landing just landed cannot already be absorbed.
        await registry.recordLanded("c1", outcome({ repos: [{ repo: "root", base: "b1", landedTip: "t2", landedHead: "h2", landedAt: 5_000 }] }));
        expect(worktreeOf(registry.entry("c1"))?.repos[0]?.absorbed).toBeUndefined();
    });

    // The whole point of carrying the deadline: it has to outlive the turn that set it, since the entry it names goes
    // on expiring whether or not this conversation is running, and the card is read long after the turn ends.
    it("keeps the prompt-cache deadline past the end of the turn that measured it", async () => {
        const { registry, conversations } = await begunFleet();
        frame(conversations, { kind: "context_usage", tokens: 142_000, contextWindow: 200_000, cachedAt: 1_500, cacheTtlMs: 3_600_000 });
        await settle(conversations, 2_000);
        expect(registry.list()[0]?.promptCache).toEqual({ at: 1_500, ttlMs: 3_600_000 });
    });

    // What the opening turn says of the conversation stands, whatever a later turn's request carries. Naming a runner
    // forces a branch even if the request omits `isolated`: a remote conversation is isolated by construction.
    it("latches where it runs, what opened it and the settings it ran under to its turns, not to a later request's omissions", async () => {
        const { registry, conversations } = await emptyFleet();
        const origin = { automationId: "support", provider: "discord", channelId: "c-general", author: "alice" };
        const extension = { id: "acme.city-twin", job: "signs" };
        const settings = { model: "claude-sonnet-4-5-20250929", effort: "medium", thinking: false } as const;
        await ranTurn(conversations, 1_000, [], {
            runner: "rog",
            isolated: false,
            origin,
            extension,
            profile: { agent: "claude", harness: "native", ...settings },
        });
        await ranTurn(conversations, 2_000);
        await ranTurn(conversations, 3_000, [], { runner: "other", extension: { id: "acme.other" } });
        expect(worktreeOf(registry.entry("c1"))).toMatchObject({ runner: "rog", branch: "agent/c1" });
        expect(registry.get("c1")).toMatchObject({ origin, extension, ...settings });

        // One that ran here first never picks a runner up.
        await beginTurn(conversations, turn({ conversationId: "here" }), 4_000);
        await conversations.send("here", { kind: "settle" }, 4_500).settled;
        await beginTurn(conversations, turn({ conversationId: "here", runner: "rog" }), 5_000);
        expect(worktreeOf(registry.entry("here"))?.runner).toBeUndefined();
        // One from before a runner marked what it was sent takes the mark with its next turn, and keeps it.
        await ranTurn(conversations, 6_000, [], { dispatched: true });
        await ranTurn(conversations, 7_000);
        expect(worktreeOf(registry.entry("c1"))).toMatchObject({ dispatched: true, runner: "rog" });
        expect(worktreeOf(registry.entry("here"))?.dispatched).toBeUndefined();
    });

    it("releases a rewind's hold on the conversation when the rewind throws", async () => {
        const { conversations } = await emptyFleet();
        await expect(
            conversations.withRewindLease("c1", () => {
                throw new Error("restore blew up");
            }),
        ).rejects.toThrow("restore blew up");
        expect(await beginTurn(conversations, turn(), 3_000)).toBe("begun");
    });

    // Null is "inherit the sandbox setting", kept apart from a stored `false`.
    it("holds the conversation's own answers across turns and a restart, and clears one on null without touching the other", async () => {
        const { store, registry, conversations } = await begunFleet();
        // Set mid-turn; both are read as the turn ends.
        expect((await registry.setAutoLand("c1", false))?.autoLand).toBe(false);
        expect((await registry.setProceed("c1", true))?.proceedWithoutAsking).toBe(true);
        await settle(conversations, 2_000);
        await ranTurn(conversations, 3_000);
        const { agents: reloaded } = createFleet(store, standings(), presences());
        await reloaded.init();
        expect(reloaded.get("c1")).toMatchObject({ autoLand: false, proceedWithoutAsking: true });

        expect((await registry.setProceed("c1", null))?.proceedWithoutAsking).toBeUndefined();
        expect(registry.entry("c1")?.postures).toEqual({ autoLand: false });
        expect((await registry.setAutoLand("c1", null))?.autoLand).toBeUndefined();
        expect([await registry.setAutoLand("nope", true), await registry.setProceed("nope", true)]).toEqual([undefined, undefined]);
    });

    it("lists the accounts a conversation keeps off until each is let back on, by its own row or by a person's pick of it", async () => {
        const { store, registry, conversations } = await begunFleet();
        await registry.setAvoidAccount("c1", "claude:main", true);
        await registry.setAvoidAccount("c1", "claude:spare", true);
        expect((await registry.setAvoidAccount("c1", "claude:main", true))?.avoidAccounts).toEqual(["claude:spare", "claude:main"]);
        await settle(conversations, 2_000);
        const { agents: reloaded } = createFleet(store, standings(), presences());
        await reloaded.init();
        expect(reloaded.get("c1")?.avoidAccounts).toEqual(["claude:spare", "claude:main"]);

        // The sandbox's own move says nothing of the list; an account merged into another keeps its place on it.
        expect((await registry.switchAccount("c1", "main", undefined))?.avoidAccounts).toEqual(["claude:spare", "claude:main"]);
        await registry.repointAccount("main", "merged");
        expect(registry.entry("c1")?.postures.avoidAccounts).toEqual(["claude:spare", "claude:merged"]);
        expect((await registry.pick("c1", { agent: "claude", harness: "native", account: "merged" }, 5_000))?.avoidAccounts).toEqual(["claude:spare"]);
        expect((await registry.setAvoidAccount("c1", "claude:spare", false))?.avoidAccounts).toBeUndefined();
        expect(registry.entry("c1")?.postures).not.toHaveProperty("avoidAccounts");
    });

    it("adds up usage, turns and tool uses across turns, live while one runs, and never for a land", async () => {
        const { store, registry, conversations } = await begunFleet();
        const used = (id: string): AgentEvent => ({ kind: "tool_call", id, name: "Edit", category: "edit", status: "in_progress" });
        frame(conversations, used("t1"));
        frame(conversations, used("t2"));
        frame(conversations, { kind: "usage", costUsd: 0.5, inputTokens: 100, outputTokens: 50 });
        expect(registry.get("c1")?.toolUses).toBe(2);
        await settle(conversations, 2_000);
        // A land by hand settles with no turn under it.
        await settle(conversations, 3_000);
        expect(registry.get("c1")).toMatchObject({ turns: 1, toolUses: 2 });
        await ranTurn(conversations, 4_000, [used("t3"), { kind: "usage", costUsd: 0.25, inputTokens: 10, outputTokens: 5 }], { prompt: "again" });
        expect(registry.get("c1")).toMatchObject({
            title: "Fix the login bug",
            turns: 2,
            toolUses: 3,
            costUsd: 0.75,
            inputTokens: 110,
            outputTokens: 55,
        });
        expect(store.entry("c1")?.totals.costUsd).toBeCloseTo(0.75);
    });

    // Who may rename what is naming/title-policy.test.ts's; this is what a rename does to the card and the record.
    it("a name is stored, sent to every board and kept by a running turn's end, and its work word goes with the name it described", async () => {
        const { store, registry, conversations } = await begunFleet();
        const frames: (string | undefined)[] = [];
        const unsubscribe = registry.subscribe((agents) => frames.push(agents[0]?.title));
        const short = { subject: "Fleet board", detail: "broadcast" };
        expect(await registry.setTitle("c1", "Fleet board broadcast", "model", { action: "wire", short })).toMatchObject({
            title: "Fleet board broadcast",
            titleAction: "wire",
            titleShort: short,
        });
        // A plan's heading rides its own frame, and reaches the record with the next write.
        frame(conversations, { kind: "plan", requestId: "r0", text: "No heading, so nothing to name the job by." });
        expect(frames.at(-1)).toBe("Fleet board broadcast");
        frame(conversations, { kind: "plan", requestId: "r1", text: "## Fix the login submit handler\n\nFirst, read the form." });
        expect(frames.at(-1)).toBe("Fix the login submit handler");
        expect(registry.get("c1")).not.toHaveProperty("titleAction");
        expect(registry.get("c1")).not.toHaveProperty("titleShort");
        await waitFor(() => expect(store.entry("c1")?.social.title?.text).toBe("Fix the login submit handler"));

        const before = registry.get("c1")?.updatedAt;
        await registry.setTitle("c1", "  Login fix  ", "user");
        // Naming is not activity.
        expect(registry.get("c1")?.updatedAt).toBe(before);
        frame(conversations, { kind: "plan", requestId: "r2", text: "# Rewrite the form" });
        expect(frames.at(-1)).toBe("Login fix");
        // A second rename is no sideways move, and one that says nothing is refused.
        expect((await registry.setTitle("c1", "Login fix (round two)", "user"))?.title).toBe("Login fix (round two)");
        expect(await registry.setTitle("c1", " \u0000 ", "user")).toBeUndefined();
        expect(await registry.setTitle("nope", "x", "user")).toBeUndefined();
        await settle(conversations, 2_000);
        expect(store.entry("c1")?.social.title).toEqual({ text: "Login fix (round two)", source: "user" });
        unsubscribe();
    });

    // Counts come from the roster the fleet's own actors hold; `total` is kept on the entry, which a restart reads back.
    it("sends the fleet when a child is born and when it settles, not for its progress, and keeps the total across turns and restarts", async () => {
        const store = memoryStore();
        // No window, so every send is read the moment it happens.
        const { agents: registry, conversations } = createFleet(store, standings(), presences(), { rosterWindowMs: 0 });
        await registry.init();
        await beginTurn(conversations, turn(), 1_000);
        const child = (message: SubagentTaskMessage): void => {
            const born = noteSubagentTask({ conversationId: "c1", conversations, subagentsDir: undefined }, message);
            if (born === undefined) {
                throw new Error(`the subagent registry ignored a ${message.subtype}`);
            }
            frame(conversations, born);
        };
        const started = (id: string): SubagentTaskMessage => ({
            subtype: "task_started",
            task_id: id,
            tool_use_id: `call-${id}`,
            description: "Locate the handler",
            subagent_type: "Explore",
        });
        const frames: (AgentSummary["subagents"] | undefined)[] = [];
        const unsubscribe = registry.subscribe((agents) => frames.push(agents[0]?.subagents));
        child(started("a"));
        child({ subtype: "task_progress", task_id: "a", tool_use_id: "call-a", usage: { total_tokens: 9_000 } });
        child({ subtype: "task_updated", task_id: "a", patch: { status: "completed" } });
        expect(frames).toEqual([undefined, { running: 1, total: 1 }, { running: 0, total: 1 }]);
        unsubscribe();

        await settle(conversations, 2_000);
        resetSubagents(conversations);
        expect(registry.get("c1")?.subagents).toEqual({ running: 0, total: 1 });
        expect(store.entry("c1")?.totals.subagents).toBe(1);
        await beginTurn(conversations, turn(), 3_000);
        child(started("b"));
        expect(registry.get("c1")?.subagents).toEqual({ running: 1, total: 2 });
    });

    it("keeps each reader's own marker: the owner's on the card, a member's on the cards they are shown, neither moving the card", async () => {
        const { store, registry, conversations } = await begunFleet();
        await settle(conversations, 2_000);
        await beginTurn(conversations, turn({ conversationId: "c2" }), 2_000);
        const frames: (number | undefined)[] = [];
        const unsubscribe = registry.subscribe((agents) => frames.push(agents.find((agent) => agent.id === "c1")?.seenAt));
        await registry.markSeen("c1", OWNER_READER, 3_000);
        expect(frames.at(-1)).toBe(3_000);
        expect(registry.get("c1")).toMatchObject({ seenAt: 3_000, updatedAt: 2_000 });
        await registry.markAllSeen({ email: "bea@example.com" }, 9_000, (entry) => entry.id === "c2");
        // The next turn rebuilds the entry, and the markers with it.
        await ranTurn(conversations, 10_000);
        expect(store.entry("c1")?.social).toMatchObject({ seenAt: 3_000, seenBy: {} });
        expect(store.entry("c2")?.social.seenAt).toBeUndefined();
        expect(store.entry("c2")?.social.seenBy).toEqual({ "bea@example.com": 9_000 });
        expect(await registry.markSeen("nope", OWNER_READER, 6_000)).toBeUndefined();
        unsubscribe();
    });

    // `failure` is the only record of a session that died before any other output, and describes the last turn alone.
    it("keeps the sentence a turn failed on, a promised resume that was given up included, until the conversation runs clean again", async () => {
        const { registry, conversations } = await begunFleet();
        const signIn = "The Claude sign-in this turn ran on could not be renewed.";
        frame(conversations, { kind: "error", code: "claude-token-refused", message: "API Error: 401", autoResume: "scheduled" });
        await settle(conversations, 2_000);
        // Still coming back, which is a live reading alone: the entry stays clean.
        expect(registry.get("c1")?.status).toBe("resuming");
        expect(registry.entry("c1")?.ending).toEqual({ kind: "idle" });
        expect(await conversations.send("c1", { kind: "resume-abandoned", reason: signIn }, 3_000).settled).toBe(true);
        expect(registry.get("c1")).toMatchObject({ status: "error", failure: signIn });

        // A resume merely on offer has nothing coming back.
        const denied = "Your organization has disabled Claude subscription access for Claude Code";
        await ranTurn(conversations, 4_000, [{ kind: "error", code: "claude-not-entitled", message: denied, autoResume: "available" }]);
        expect(registry.get("c1")).toMatchObject({ status: "error", failure: denied });
        await ranTurn(conversations, 5_000);
        expect(registry.get("c1")?.status).toBe("idle");
        expect(registry.get("c1")?.failure).toBeUndefined();
        expect(registry.entry("c1")?.ending).toEqual({ kind: "idle" });
    });

    // The end-of-turn check measures held work without landing it: one that could not read the books once (an
    // index.lock) stood on the card as a broken land until somebody landed by hand, though every later check read fine.
    it("a check that broke is cleared by a check that reads the books, a land that broke only by a land's verdict", async () => {
        const { store, registry } = await begunFleet();
        const repos = [ROOT];
        const lock = { reason: "Unable to create '.git/index.lock': File exists.", check: true };
        await registry.recordWorktree("c1", repos);
        await registry.recordLandFailure("c1", lock);
        expect(registry.get("c1")?.landFailure).toEqual({ reason: lock.reason, at: expect.any(Number) });
        await registry.clearCheckFailure("c1");
        expect(store.entry("c1")?.landing.failure).toBeUndefined();

        await registry.recordLandFailure("c1", { reason: "fatal: bad object 3e03077" });
        await registry.recordLandFailure("c1", lock);
        await registry.clearCheckFailure("c1");
        // Kept with no kind, as a sandbox from before git's words were told apart kept it: the card names it all the same.
        expect(registry.get("c1")?.landFailure).toEqual({ reason: "fatal: bad object 3e03077", code: "unlinked", at: expect.any(Number) });
        // A refusal is a verdict, and its own report.
        await registry.recordLanded(
            "c1",
            outcome({ landed: false, repos, conflicts: [{ repo: "root", paths: [{ path: "app.ts", reason: "diverged" }], clean: 0 }] }),
        );
        expect(store.entry("c1")?.landing.failure).toBeUndefined();
    });

    // `begin` rebuilds the entry from an explicit field list; anything left off is dropped on the next turn.
    it("a follow-up turn keeps the land refusal and the ask still waiting on one", async () => {
        const { store, registry, conversations } = await begunFleet();
        const conflicts = [{ repo: "root", paths: [{ path: "app.ts", reason: "diverged" as const }], clean: 2 }];
        const repos = [ROOT];
        await registry.recordWorktree("c1", repos);
        await registry.recordLanded("c1", outcome({ landed: false, repos, diff: { files: 3, insertions: 10, deletions: 1 }, conflicts }));
        await registry.requestLand("c1", { email: "m@x.com", name: "Mo" }, 1_500);
        await settle(conversations, 1_800);
        expect(await beginTurn(conversations, turn({ prompt: "rebase onto main" }), 2_000)).toBe("begun");
        expect(store.entry("c1")?.landing.conflicts).toEqual(conflicts);
        expect(registry.get("c1")?.landRequested).toMatchObject({ email: "m@x.com", name: "Mo" });
    });

    it("answers with the sessions of the turns in flight, a resumed one's before its first frame too", async () => {
        const { conversations } = await begunFleet();
        frame(conversations, { kind: "session", sessionId: "sess-1" });
        await beginTurn(conversations, turn({ conversationId: "c2" }), 1_100);
        conversations.send("c2", { kind: "frame", frame: { kind: "session", sessionId: "sess-2" } });
        expect(conversations.liveSessionIds().toSorted()).toEqual(["sess-1", "sess-2"]);
        await settle(conversations, 2_000);
        expect(conversations.liveSessionIds()).toEqual(["sess-2"]);
        await beginTurn(conversations, turn({ prompt: "again" }), 3_000);
        expect(conversations.liveSessionIds().toSorted()).toEqual(["sess-1", "sess-2"]);
    });

    // What a turn showed of its own work, and the latest review it reported, filed by the settle and badged on the card.
    it("keeps the last proof and review a turn showed through turns that show none, and through a restart, until a newer one", async () => {
        const { store, registry, conversations } = await begunFleet();
        const reviewed = (...outcomes: readonly ("fixed" | undefined)[]): AgentEvent => ({
            kind: "review",
            review: {
                id: "r1",
                source: "claude",
                findings: outcomes.map((said, index) => ({ file: `f${index}.ts`, summary: "s", ...opt("outcome", said) })),
            },
        });
        const failing = { at: 1_500, verification: "failing", check: "pnpm test" } as const;
        conversations.send("c1", { kind: "proof-noted", proof: failing });
        frame(conversations, reviewed(undefined, undefined));
        await settle(conversations, 2_000);
        await ranTurn(conversations, 3_000, [], { prompt: "what did you change?" });
        const shown = { proof: failing, review: { at: 2_000, source: "claude", findings: 2, open: 2 } };
        expect(registry.get("c1")).toMatchObject(shown);
        // A failing check is the turn's proof, never work it left open.
        expect(registry.get("c1")?.unfinished).toBeUndefined();
        const { agents: restarted } = createFleet(store, standings(), presences());
        await restarted.init();
        expect(restarted.get("c1")).toMatchObject(shown);

        await beginTurn(conversations, turn({ prompt: "fix the test" }), 5_000);
        const verified = { at: 5_500, verification: "verified", check: "pnpm test" } as const;
        conversations.send("c1", { kind: "proof-noted", proof: verified });
        frame(conversations, reviewed("fixed", undefined));
        await settle(conversations, 6_000);
        expect(registry.get("c1")).toMatchObject({ proof: verified, review: { at: 6_000, findings: 2, open: 1 } });
    });

    // 2026-11-07: a parent merged two children a spent quota had stopped, and both cards read Landed, as if they had
    // finished, with their work only in the parent's checkout. A person's press still files the card as done.
    it("keeps a stopped turn's failure through a land that keeps the ending, and a person's land still clears it", async () => {
        const { registry, conversations } = await emptyFleet();
        await ranTurn(conversations, 1_000, [{ kind: "error", message: "Individual quota reached." }]);
        const failed = registry.entry("c1")?.ending;
        expect(failed?.kind).toBe("failed");
        await conversations.send("c1", { kind: "settle", keepsEnding: true }, 3_000).settled;
        expect(registry.entry("c1")?.ending).toEqual(failed);
        await settle(conversations, 4_000);
        expect(registry.entry("c1")?.ending).toEqual({ kind: "idle" });
    });

    // What a turn left open, from only what it itself measured: the todo checklist.
    describe("unfinished work", () => {
        const list = (...items: [string, "pending" | "in_progress" | "completed"][]): AgentEvent => ({
            kind: "todos",
            items: items.map(([content, status]) => ({ content, status })),
        });
        const QUOTA: AgentEvent = { kind: "error", message: "Individual quota reached." };
        const OPEN = { at: 1_500, steps: { open: 2, total: 3, next: "Draw" } };

        // The first turn, settled at 1,500, leaves two of its three steps open; `then` is what happens to it next.
        test.each<[string, (conversations: Conversations) => Promise<unknown>, typeof OPEN | undefined]>([
            ["a later turn that completes it clears it", (it) => ranTurn(it, 3_000, [list(["Draw", "completed"])]), undefined],
            [
                "a turn that moves it and leaves some is measured anew",
                (it) => ranTurn(it, 3_000, [list(["Draw", "completed"], ["Test", "in_progress"])]),
                { at: 3_500, steps: { open: 1, total: 2, next: "Test" } },
            ],
            ["a turn that ran to its own end with no list clears it", (it) => ranTurn(it, 3_000), undefined],
            ["a refused turn that never looked leaves it, dated to the turn that measured it", (it) => ranTurn(it, 3_000, [QUOTA]), OPEN],
            [
                "a refused turn that had moved it reports what it saw",
                (it) => ranTurn(it, 3_000, [list(["Draw", "completed"], ["Test", "pending"]), QUOTA]),
                { at: 3_500, steps: { open: 1, total: 2, next: "Test" } },
            ],
            [
                "a turn stopped before it looked leaves it",
                async (it) => {
                    await beginTurn(it, turn(), 3_000);
                    it.send("c1", { kind: "stop", ending: "stopped" });
                    await settle(it, 4_000);
                },
                OPEN,
            ],
            ["a land, which is no turn, leaves it", (it) => settle(it, 9_000), OPEN],
        ])("%s", async (_name, then, left) => {
            const { registry, conversations } = await emptyFleet();
            await ranTurn(conversations, 1_000, [list(["Read", "completed"], ["Draw", "in_progress"], ["Test", "pending"])]);
            expect(registry.get("c1")?.unfinished).toEqual(OPEN);
            await then(conversations);
            expect(registry.get("c1")?.unfinished).toEqual(left);
        });

        // `begin` starts from a blank runtime state, so until the turn's first list the last turn's reading stands: the
        // mark is held back while a turn works through that very list, the count of it is not.
        it("counts the list live, carries the last count into the next turn, and holds the unfinished mark back while one runs", async () => {
            const { registry, conversations } = await begunFleet();
            frame(conversations, list(["Read", "completed"], ["Draw", "in_progress"], ["Test", "pending"]));
            expect(registry.get("c1")?.checklist).toEqual({ done: 1, total: 3, doing: 1 });
            await settle(conversations, 1_500);
            await beginTurn(conversations, turn({ prompt: "carry on" }), 3_000);
            expect(registry.get("c1")?.checklist).toEqual({ done: 1, total: 3 });
            expect(registry.get("c1")?.unfinished).toBeUndefined();
            expect(registry.entry("c1")?.unfinished).toEqual(OPEN);
            frame(conversations, list(["Read", "completed"], ["Draw", "completed"], ["Test", "completed"]));
            await settle(conversations, 4_000);
            // Nothing left open, and the count still says all three.
            expect(registry.get("c1")?.checklist).toEqual({ done: 3, total: 3 });
            expect(registry.get("c1")?.unfinished).toBeUndefined();
        });
    });

    // A person's door reopens the conversation first (clearArchived, at the route that carries their words); a resume, a
    // nudge or a wake never does, and nothing on the filed card moves for it.
    it("an archived conversation runs nothing and changes nothing until a person un-archives it", async () => {
        const { store, registry, conversations } = await begunFleet();
        await settle(conversations, 2_000);
        await registry.setArchived(["c1"], 5_000);
        const filed = store.entry("c1");
        expect(await beginTurn(conversations, turn({ prompt: "Picking this back up." }), 6_000)).toBe("archived");
        expect(conversations.running("c1")).toBe(false);
        expect(registry.list()).toEqual([]);
        expect(registry.listArchived().map((agent) => [agent.id, agent.archivedAt])).toEqual([["c1", 5_000]]);
        expect(store.entry("c1")).toStrictEqual(filed);

        await registry.clearArchived(["c1"]);
        expect(await beginTurn(conversations, turn(), 7_000)).toBe("begun");
        expect(registry.list().map((agent) => agent.id)).toEqual(["c1"]);
        expect(registry.listArchived()).toEqual([]);
        expect(store.entry("c1")?.archivedAt).toBeUndefined();
    });

    // `on` is the intent, not a flip: a retried request, a double press and two windows racing all settle where one
    // press did.
    it("groups reactions by emoji with everyone who left one, changes nothing on a second press, and the last one off takes the chip", async () => {
        const { store, registry, conversations } = await begunFleet();
        await settle(conversations, 1_500);
        const ada = { email: "ada@example.com", name: "Ada" };
        const bob = { email: "bob@example.com" };
        await registry.react("c1", "👍", ada, true, 2_000);
        await registry.react("c1", "🎉", ada, true, 2_100);
        await registry.react("c1", "👍", bob, true, 2_200);
        const frames: number[] = [];
        const unsubscribe = registry.subscribe((agents) => frames.push(agents.length));
        await registry.react("c1", "👍", ada, true, 9_000);
        expect(registry.get("c1")?.reactions).toEqual([
            {
                emoji: "👍",
                by: [
                    { ...ada, at: 2_000 },
                    { ...bob, at: 2_200 },
                ],
            },
            { emoji: "🎉", by: [{ ...ada, at: 2_100 }] },
        ]);
        // Only the subscribe's own opening frame: nothing changed. Nor is a mark activity.
        expect(frames).toHaveLength(1);
        expect(registry.get("c1")?.updatedAt).toBe(1_500);
        unsubscribe();

        for (const [emoji, who] of [
            ["👍", ada],
            ["🎉", ada],
            ["👍", bob],
            ["👍", bob],
        ] as const) {
            await registry.react("c1", emoji, who, false, 3_000);
        }
        expect(registry.get("c1")?.reactions).toBeUndefined();
        expect(store.entry("c1")?.social.reactions).toEqual([]);
        expect(await registry.react("nope", "👍", ada, true, 2_000)).toBeUndefined();
    });

    it("tracks sealedCount in O(1) across sealing, unsealing, archiving, removing and reload", async () => {
        const { store, registry, conversations } = await emptyFleet();
        expect(registry.sealedCount()).toBe(0);
        await ranTurn(conversations, 1_000, [], { conversationId: "c1" });
        await ranTurn(conversations, 2_000, [], { conversationId: "c2" });
        expect(registry.sealedCount()).toBe(0);
        const seal = { since: 3_000, readers: [{ email: "ada@example.com" }] };
        await registry.setSeal("c1", seal);
        expect(registry.sealedCount()).toBe(1);
        // Re-sealing an already sealed conversation must not double-count.
        await registry.setSeal("c1", { since: 3_500, readers: [{ email: "ada@example.com" }] });
        expect(registry.sealedCount()).toBe(1);
        await registry.setSeal("c2", seal);
        expect(registry.sealedCount()).toBe(2);
        // Archiving keeps the seal counted (archived transcripts remain on the volume).
        await registry.setArchived(["c1"], 4_000);
        expect(registry.sealedCount()).toBe(2);
        // Reloading from SQLite restores the exact count.
        const reloaded = createFleet(store, standings(), presences());
        await reloaded.agents.init();
        expect(reloaded.agents.sealedCount()).toBe(2);
        await reloaded.agents.setSeal("c2", undefined);
        expect(reloaded.agents.sealedCount()).toBe(1);
        await reloaded.conversations.dispose(["c1"]);
        expect(reloaded.agents.sealedCount()).toBe(0);
    });
});

// Whose a conversation is: derived once from the opening turn, inherited by a child from its parent, and moved only by
// an explicit assignment. Ownership never follows a later turn's caller.
describe("session ownership", () => {
    it("latches the opening member as owner and keeps them through another member's turns", async () => {
        const { registry, conversations } = await emptyFleet();
        await beginTurn(conversations, turn({ startedBy: "ania@example.com", owner: { email: "ania@example.com", name: "Ania" } }), 1_000);
        expect(registry.get("c1")?.owner).toEqual({ email: "ania@example.com", name: "Ania", since: 1_000 });
        expect(registry.get("c1")?.startedBy).toBe("ania@example.com");
        await settle(conversations, 1_500);
        await beginTurn(conversations, turn({ startedBy: "bob@example.com", owner: { email: "bob@example.com" } }), 2_000);
        expect(registry.get("c1")?.owner).toEqual({ email: "ania@example.com", name: "Ania", since: 1_000 });
        expect(registry.get("c1")?.startedBy).toBe("ania@example.com");
    });

    it("leaves a program's conversation unowned, and a child inherits its parent's owner as of its own birth", async () => {
        const { registry, conversations } = await emptyFleet();
        await beginTurn(conversations, turn({ conversationId: "bot", startedBy: "token:nightly" }), 1_000);
        expect(registry.get("bot")?.owner).toBeUndefined();
        await beginTurn(
            conversations,
            turn({ conversationId: "parent", startedBy: "ania@example.com", owner: { email: "ania@example.com" } }),
            1_000,
        );
        await beginTurn(conversations, turn({ conversationId: "sub-1", startedBy: "agent:parent" }), 3_000);
        expect(registry.get("sub-1")?.owner).toEqual({ email: "ania@example.com", since: 3_000 });
        expect(registry.get("sub-1")?.startedBy).toBe("agent:parent");
        // A child of an unowned parent, or of a parent the registry has never seen, is unowned too.
        await beginTurn(conversations, turn({ conversationId: "sub-2", startedBy: "agent:bot" }), 4_000);
        expect(registry.get("sub-2")?.owner).toBeUndefined();
    });

    // 2026-12-30: the sandbox's own CI fixer has no starter. The first agent to write to it became its parent, so its
    // fixes for main went into that conversation's checkout, which was kept separate, and waited there.
    it("a peer's message to a conversation nobody started makes it no child, and leaves it unowned", async () => {
        const { registry, conversations } = await emptyFleet();
        await beginTurn(conversations, turn({ conversationId: "peer", startedBy: "ania@example.com", owner: { email: "ania@example.com" } }), 1_000);
        await beginTurn(conversations, turn({ conversationId: "ci-fix" }), 1_000);
        await conversations.send("ci-fix", { kind: "settle" }, 1_500).settled;
        await beginTurn(conversations, turn({ conversationId: "ci-fix", startedBy: "agent:peer" }), 2_000);
        expect([registry.get("ci-fix")?.startedBy, registry.get("ci-fix")?.owner]).toEqual([undefined, undefined]);
        // What it may spend is still what everyone behind those words may.
        expect(registry.entry("ci-fix")?.identity.people).toEqual(["ania@example.com"]);
        await conversations.send("ci-fix", { kind: "settle" }, 2_500).settled;
        await beginTurn(conversations, turn({ conversationId: "ci-fix", startedBy: "bob@example.com", owner: { email: "bob@example.com" } }), 3_000);
        expect(registry.get("ci-fix")?.owner).toEqual({ email: "bob@example.com", since: 3_000 });
    });

    // Who it works for grows with each person who asks it for a turn, and a child or a peer's message brings the people
    // behind the conversation that spoke: what it may spend is what all of them may (secrets/credential-reach.ts).
    it("gathers everyone who asks it for a turn, and a child the people behind its parent", async () => {
        const { registry, conversations } = await emptyFleet();
        await beginTurn(
            conversations,
            turn({ conversationId: "parent", startedBy: "ania@example.com", owner: { email: "ania@example.com" } }),
            1_000,
        );
        await conversations.send("parent", { kind: "settle" }, 1_500).settled;
        await beginTurn(conversations, turn({ conversationId: "parent", startedBy: "Bob@Example.com", owner: { email: "Bob@Example.com" } }), 2_000);
        expect(registry.entry("parent")?.identity.people).toEqual(["ania@example.com", "bob@example.com"]);
        await beginTurn(conversations, turn({ conversationId: "sub-1", startedBy: "agent:parent" }), 3_000);
        expect(registry.entry("sub-1")?.identity.people).toEqual(["ania@example.com", "bob@example.com"]);
        // A program's turn adds nobody.
        await beginTurn(conversations, turn({ conversationId: "bot", startedBy: "token:nightly" }), 4_000);
        expect(registry.entry("bot")?.identity.people).toBeUndefined();
    });

    // A fresh session on another conversation's work hangs under it as its child would, yet stays the person's: they
    // own it, and the relationship is latched by the opening turn alone.
    it("latches a fresh session's origin and kind, and its person stays its owner", async () => {
        const { store, registry, conversations } = await emptyFleet();
        await beginTurn(
            conversations,
            turn({ conversationId: "parent", startedBy: "ania@example.com", owner: { email: "ania@example.com" } }),
            1_000,
        );
        await conversations.send("parent", { kind: "settle" }, 1_500).settled;
        const fresh = { of: "parent", kind: "review", at: 2_000 } as const;
        await beginTurn(
            conversations,
            turn({ conversationId: "review-1", startedBy: "agent:parent", owner: { email: "bob@example.com" }, fresh }),
            2_000,
        );
        await conversations.send("review-1", { kind: "settle" }, 2_500).settled;
        await beginTurn(
            conversations,
            turn({ conversationId: "review-1", startedBy: "bob@example.com", owner: { email: "bob@example.com" } }),
            3_000,
        );
        expect(registry.get("review-1")?.fresh).toEqual(fresh);
        expect(registry.get("review-1")?.startedBy).toBe("agent:parent");
        expect(registry.get("review-1")?.owner?.email).toBe("bob@example.com");
        expect(store.saved().find((entry) => entry.id === "review-1")?.identity.fresh).toEqual(fresh);
        expect(registry.get("parent")).not.toHaveProperty("fresh");
    });

    it("assign moves it without counting as activity, and the moved owner survives the next turn", async () => {
        const { store, registry, conversations } = await emptyFleet();
        await beginTurn(conversations, turn({ owner: { email: "ania@example.com" } }), 1_000);
        await settle(conversations, 1_500);
        const before = registry.get("c1")?.updatedAt;
        const moved = await registry.assign("c1", { email: "bob@example.com", name: "Bob" }, 5_000);
        expect(moved?.owner).toEqual({ email: "bob@example.com", name: "Bob", since: 5_000 });
        expect(moved?.updatedAt).toBe(before);
        expect(store.entry("c1")?.social.owner?.email).toBe("bob@example.com");
        await beginTurn(conversations, turn({ owner: { email: "ania@example.com" } }), 6_000);
        expect(registry.get("c1")?.owner?.email).toBe("bob@example.com");
        expect(await registry.assign("missing", { email: "bob@example.com" }, 7_000)).toBeUndefined();
    });
});

// The facts that must agree are written as one: each of these injects a failure partway through the write and finds the
// database exactly as it was before the fact.
describe("one write per fact", () => {
    const IN_FLIGHT: JournalledTurn = { kind: "turn", turn: { conversationId: "c1", prompt: "Fix the login bug" }, startedAt: 1_000, attempts: 0 };

    it("a turn's opening entry and its journal row go down together", async () => {
        const db = openConversationsDb(IN_MEMORY);
        const { agents: registry, conversations } = createFleet(fleetStoreOver(db), standings(), presences());
        await registry.init();
        // Filed by the run before its turn begins, and written by nothing until the begin.
        conversations.send("c1", { kind: "journalled", run: "run-1", entry: IN_FLIGHT });
        expect(db.rowsOf("c1")).toEqual({});

        expect(await beginTurn(conversations, turn(), 1_000)).toBe("begun");

        expect(Object.keys(db.rowsOf("c1")).toSorted()).toEqual(["conversation", "turn_journal"]);
        expect(await sqliteTurnJournal(db).list()).toEqual([IN_FLIGHT]);
    });

    it("a turn whose journal row cannot be written leaves no opening entry either", async () => {
        const db = openConversationsDb(IN_MEMORY);
        const store = fleetStoreOver(db);
        const failing: FleetStore = {
            ...store,
            journal: {
                ...store.journal,
                putTurn: () => {
                    throw new Error("disk full");
                },
            },
        };
        const { agents: registry, conversations } = createFleet(failing, standings(), presences());
        await registry.init();
        conversations.send("c1", { kind: "journalled", run: "run-1", entry: IN_FLIGHT });

        await expect(beginTurn(conversations, turn(), 1_000)).rejects.toThrow("disk full");

        expect(db.rowsOf("c1")).toEqual({});
    });

    it("a land's outcome and its per-repo provenance go down together, or the record stays as it was", async () => {
        const db = openConversationsDb(IN_MEMORY);
        const { agents: registry, conversations } = createFleet(fleetStoreOver(db), standings(), presences());
        await registry.init();
        await beginTurn(conversations, turn(), 1_000);
        await settle(conversations, 1_500);
        await registry.recordWorktree("c1", [ROOT]);
        const before = db.rowsOf("c1");

        // The same repo twice: the second provenance row collides after the record and the first row are written.
        await expect(
            registry.recordLanded(
                "c1",
                outcome({
                    repos: [
                        { ...ROOT, landedTip: "b".repeat(40) },
                        { ...ROOT, landedTip: "c".repeat(40) },
                    ],
                }),
            ),
        ).rejects.toThrow("UNIQUE constraint failed");
        expect(db.rowsOf("c1")).toEqual(before);

        await registry.recordLanded("c1", outcome({ repos: [{ ...ROOT, landedTip: "b".repeat(40), landedHead: "h".repeat(40), landedAt: 2_000 }] }));
        const landed = sqliteAgentsStore(db).load()[0];
        expect(worktreeOf(landed)?.repos).toEqual([{ ...ROOT, landedTip: "b".repeat(40), landedHead: "h".repeat(40), landedAt: 2_000 }]);
        expect(landed?.landing.diff).toEqual({ files: 1, insertions: 1, deletions: 0 });
    });

    it("a removed conversation leaves no row in any table, and its directory goes with it", async () => {
        const db = openConversationsDb(IN_MEMORY);
        const removed: string[][] = [];
        const { agents: registry, conversations } = createFleet(
            fleetStoreOver(db, { remove: async (ids) => void removed.push([...ids]) }),
            standings(),
            presences(),
        );
        await registry.init();
        conversations.send("c1", { kind: "journalled", run: "run-1", entry: IN_FLIGHT });
        await beginTurn(conversations, turn(), 1_000);
        await sqliteTurnCheckpoints(db).record("c1", 0, { kind: "tree", snapshot: "s-0" });
        await settle(conversations, 1_500);

        await conversations.dispose(["c1"]);

        expect(db.rowsOf("c1")).toEqual({});
        expect(removed).toEqual([["c1"]]);
        expect(registry.entry("c1")).toBeUndefined();
    });
});

const silent = pino({ level: "silent" });

// The hold a refused turn leaves its conversation's actor, sent ahead of the settle as a turn's exit sends it
// (settle-turn.ts recordResumes): the card's booking reads it, not the stored ending alone. Its reset is an hour ahead of
// when it is held, as a real one is: the pass never fires a hold at a reset already past (limit-booking.ts).
const holdLimit = (conversations: ReturnType<typeof createFleet>["conversations"], id: string): void => {
    const reopensAt = Math.ceil(Date.now() / 1000) + 3_600;
    conversations.send(id, { kind: "turn-held", held: { input: { conversationId: id, prompt: "p" }, reason: "limit", ran: true, reopensAt } });
};

// c1's (or `id`'s) turn ended on a spent allowance the refusal reopens at 9,000, held as `holdLimit` holds it unless told not to.
const spentTurn = async (
    conversations: Conversations,
    { id = "c1", hold = true }: { readonly id?: string; readonly hold?: boolean } = {},
): Promise<void> => {
    await beginTurn(conversations, turn({ conversationId: id }), 1_000);
    const spent = { kind: "error", code: "rate_limit", message: "spent", autoResume: "scheduled", resetsAt: 9_000, held: { ran: true } } as const;
    conversations.send(id, { kind: "frame", frame: spent });
    if (hold) {
        holdLimit(conversations, id);
    }
    await conversations.send(id, { kind: "settle" }, 2_000).settled;
};

const heldBy = (conversations: Conversations, id = "c1") => {
    const held = conversations.state(id)?.resume.held;
    if (held === undefined) {
        throw new Error("expected a hold");
    }
    return held;
};

// The fleet a restarted daemon opens on `store`, its kept holds put back on the actors as the boot puts them.
const restartOn = async (store: FleetStore) => {
    const { agents: registry, conversations } = createFleet(store, standings(), presences());
    await registry.init();
    return { registry, conversations, restored: restoreLimitHolds({ agents: registry, conversations, logger: silent }) };
};

// An arrival lands rows under a running daemon: what it brought replaces what was here for those ids, and nothing else
// is read again, so a hold this process made for another conversation survives it.
it("an arrival takes in only the conversations it brought, replacing those whole", async () => {
    const db = openConversationsDb(IN_MEMORY);
    const { agents: registry, conversations } = createFleet(fleetStoreOver(db), standings(), presences());
    await registry.init();
    await spentTurn(conversations);
    await beginTurn(conversations, turn({ conversationId: "c2" }), 1_000);
    await conversations.send("c2", { kind: "settle" }, 2_000).settled;
    const here = registry.entry("c2");
    if (here === undefined) {
        throw new Error("c2 never registered");
    }
    // What the arrival wrote: a conversation this fleet never had, and another copy of one it has.
    const brought = conversationEntry({ id: "new-1", createdAt: 3_000, updatedAt: 3_000 });
    sqliteAgentsStore(db).save([brought, { ...here, social: { title: { text: "Arrived title", source: "user" }, reactions: [] } }]);

    registry.adopted(["new-1", "c2"]);

    expect(registry.entry("new-1")).toEqual(brought);
    expect(registry.entry("c2")?.social.title).toEqual({ text: "Arrived title", source: "user" });
    expect(registry.get("c1")).toMatchObject({ limitHeld: true });
});

// The card's `next` is derived from the hold and the answer every time it is read (conversation-next.ts), so it follows
// a changed answer in the write that changes it: "Resume all when it's back" once armed every held turn while every card
// went on reading as waiting on a press, and the stored copy that fixed it was wrong between the pass's beats.
it("derives a held spent allowance's re-run from the answer it holds now, and from what the pass read of its reset", async () => {
    const { registry, conversations } = await emptyFleet();
    await spentTurn(conversations);
    const refused = heldBy(conversations).reopensAt ?? 0;
    expect(registry.get("c1")).toMatchObject({ limitHeld: true, limitResetsAt: refused });
    expect(registry.get("c1")?.next).toBeUndefined();
    expect(await registry.setBreakPolicy("c1", "limit", "resend")).toMatchObject({
        limitPolicy: "resend",
        next: { kind: "rerun", at: sendableAt(refused) },
    });
    // Cleared to the sandbox's default, which waits: nothing goes at the reset any more.
    expect((await registry.setBreakPolicy("c1", "limit", null))?.next).toBeUndefined();
    await registry.setBreakPolicy("c1", "limit", "resend");
    expect((await registry.setBreakPolicy("c1", "outage", "wait"))?.next).toMatchObject({ kind: "rerun" });

    // What the resume pass read of the records (held-verdict.ts) rides on the hold, so the card says the instant the pass
    // will fire at: later than the refusal's reset where the account is still spent then (2026-10-19), sooner where it
    // reopened early (2026-11-08).
    const read = (reading: HeldReading, judged = heldBy(conversations)) => conversations.send("c1", { kind: "held-read", judged, reading }).reply;
    const walled = refused + 3_600;
    expect(read({ at: sendableAt(walled), reopensAt: walled })).toBe(true);
    expect(registry.get("c1")).toMatchObject({ limitResetsAt: walled, next: { kind: "rerun", at: sendableAt(walled) } });
    const open = Date.now();
    expect(read({ at: open, reopensAt: reopenedBy(open), openSince: open })).toBe(true);
    expect(registry.get("c1")).toMatchObject({ limitResetsAt: reopenedBy(open), next: { kind: "rerun", at: open } });
    // A reading of a hold since replaced is not taken.
    const stale = heldBy(conversations);
    conversations.send("c1", { kind: "held-repointed", account: "acct-b", carry: true });
    expect(read({}, stale)).toBe(false);
});

// The sandbox's own answer, changed in Settings, moves every card that inherits it on the write's own broadcast: before
// 2026-10-20 a held card kept the lane the old answer gave it until the resume pass next re-synced its stored copy.
it("follows the sandbox's answers as Settings changes them", async () => {
    let settings: Pick<SandboxSettings, "mode" | "turnBreaks" | "memoryPolicy" | "memoryKillPolicy" | "rules"> = {
        mode: "hands-on",
        turnBreaks: {},
        memoryPolicy: "resend",
        memoryKillPolicy: "resume",
        rules: [],
    };
    const written = new Set<() => void>();
    const onSet = (listener: () => void): (() => void) => {
        written.add(listener);
        return () => written.delete(listener);
    };
    const { agents: registry, conversations } = createFleet(memoryStore(), standings(), presences(), {
        settings: { get: () => Promise.resolve(settings), onSet },
    });
    await registry.init();
    await spentTurn(conversations);
    expect(registry.get("c1")?.next).toBeUndefined();

    settings = { ...settings, turnBreaks: { limit: "resend" } };
    const told: (AgentSummary["next"] | undefined)[] = [];
    registry.subscribe((agents) => told.push(agents[0]?.next));
    for (const listener of written) {
        listener();
    }
    await waitFor(() => expect(told.at(-1)).toMatchObject({ kind: "rerun" }));
});

// 2026-12-25: a hands-off sandbox's orchestrator rested in Active while its fan-out's workers finished, and its card asked
// for an Accept each time one's work came in, though its own next turn was going to land it.
it("asks nobody to land what a resting orchestrator's next turn lands by itself, and asks once no turn is coming", async () => {
    const verdicts = standings();
    const settings = { ...SandboxSettingsSchema.parse({}), rules: handsOffRules([]) };
    const { agents: registry, conversations } = createFleet(memoryStore([isolatedAgent([{ repo: "intentic", base: "b0" }], { id: "c1" })]), verdicts, presences(), {
        settings: { get: () => Promise.resolve(settings), onSet: () => () => undefined },
    });
    await registry.init();
    verdicts.set("c1", "ready");
    const said = () => [registry.get("c1")?.status, registry.get("c1")?.landsWithNextTurn];
    expect(said()).toEqual(["ready", undefined]);

    const run = { id: "wfr-1", name: "Phone audit", calls: 9, working: 4, failed: 0, startedAt: 1 };
    conversations.send("c1", { kind: "script-runs-shown", runs: [run] });
    expect(said()).toEqual(["idle", true]);
    // Kept separate: its work waits for a press whatever else is at work.
    await registry.setAutoLand("c1", false);
    expect(said()).toEqual(["ready", undefined]);
    await registry.setAutoLand("c1", null);

    conversations.send("c1", { kind: "script-runs-shown", runs: [] });
    expect(said()).toEqual(["ready", undefined]);
});

// The booking is the actor's hold, which goes without any turn ending: a parent's cancel drops it, its one dispatch
// fires. The card follows, rather than saying for good that a re-run is booked which nothing will make (a cancelled
// orchestrator's children each read as Active), and the entry keeps nothing a restart would fire twice.
it("stops reading a spent allowance as booked once its hold is dropped or fired, on the entry the next boot reads too", async () => {
    const { store, registry, conversations } = await emptyFleet();
    for (const id of ["dropped", "fired"]) {
        await spentTurn(conversations, { id });
        await registry.setBreakPolicy(id, "limit", "resend");
        expect(registry.get(id)).toMatchObject({ limitHeld: true, next: { kind: "rerun" } });
        expect(registry.entry(id)?.limitHold).toMatchObject({ ran: true });
    }
    // Refused with no turn held to re-run: as it was before, waiting on a press.
    await spentTurn(conversations, { id: "unheld", hold: false });
    const told: number[] = [];
    registry.subscribe((_agents, revision) => told.push(revision));
    told.length = 0;

    await conversations.send("dropped", { kind: "resume-dropped" }).settled;
    const dropped = registry.get("dropped");
    expect([dropped?.status, dropped?.failureCode, dropped?.limitHeld, dropped?.next]).toEqual(["error", "rate_limit", undefined, undefined]);
    // Every window hears it, since nothing else moves when a hold is dropped.
    expect(told.length).toBeGreaterThan(0);
    await conversations.send("fired", { kind: "held-fired", ladder: false, judged: heldBy(conversations, "fired") }).settled;
    expect(registry.get("fired")).toMatchObject({ limitHeld: true });
    expect(registry.get("fired")?.next).toBeUndefined();

    const after = await restartOn(store);
    expect(after.restored).toBe(0);
    for (const id of ["fired", "dropped", "unheld"]) {
        expect(after.registry.entry(id)?.limitHold).toBeUndefined();
        expect(after.registry.entry(id)?.ending).toEqual({ kind: "limited", failure: "spent", resetsAt: 9_000, held: false });
        expect([after.registry.get(id)?.limitHeld, after.registry.get(id)?.next]).toEqual([undefined, undefined]);
    }
});

// The hold is kept on its entry, so a restart keeps the booking and the move the owner answered for, and the card reads
// Active again rather than Attention under a clock nothing would act on (2026-10-07, amber-aspen-lisf).
it("a restarted fleet keeps a spent allowance's held turn, its booking and its move", async () => {
    const { store, registry, conversations } = await begunFleet();
    const move = { account: "acct-2", carry: true };
    const input = { conversationId: "c1", prompt: "p", actor: "a@b.c", speaker: { kind: "person", email: "a@b.c" } } as const;
    frame(conversations, {
        kind: "error",
        code: "rate_limit",
        message: "spent",
        autoResume: "scheduled",
        resetsAt: 9_000,
        held: { ran: true, moving: "acct-2" },
    });
    conversations.send("c1", { kind: "turn-held", held: { input, reason: "limit", ran: true, reopensAt: 9_000, sessionId: "s-1", move } });
    await settle(conversations, 2_000);
    await registry.setBreakPolicy("c1", "limit", "move");

    const after = await restartOn(store);
    expect(after.restored).toBe(1);
    expect(after.registry.get("c1")).toMatchObject({
        status: "error",
        failureCode: "rate_limit",
        limitResetsAt: 9_000,
        limitHeld: true,
        next: { kind: "rerun", onto: "acct-2" },
    });
    expect(after.conversations.stranded()[0]?.record).toMatchObject({
        reason: "limit",
        fired: false,
        reopensAt: 9_000,
        sessionId: "s-1",
        move,
        input,
    });
});

// A booked resend fires, and its re-run is turned away at the door for low memory: a restart, which low memory often
// brings, must not lose what the fired booking handed on.
it("keeps a fired resend that low memory turned away at the door across a restart", async () => {
    const { store, conversations } = await emptyFleet();
    await spentTurn(conversations);
    expect(conversations.send("c1", { kind: "held-fired", ladder: false, judged: heldBy(conversations) }).reply).toBe(true);
    // The re-run, refused before the model saw a word.
    await beginTurn(conversations, turn({ prompt: "p" }), 9_001_000);
    const input = { conversationId: "c1", prompt: "p", resume: "limit" as const };
    conversations.send("c1", { kind: "turn-held", held: { input, reason: "door", ran: false, run: "run-2" } }, 9_001_000);
    frame(conversations, { kind: "error", code: "sandbox-memory-low", message: "short of memory" });
    await settle(conversations, 9_002_000);

    const after = await restartOn(store);
    expect(after.restored).toBe(1);
    expect(after.conversations.stranded()[0]?.record).toMatchObject({ reason: "door", fired: false, ran: false, run: "run-2", input });
});

// Every wall but a refused credential's is kept as the spent allowance's is (2026-10-19): a flagged turn's fork point,
// without which a press sends the classifier's stopped response again, and a stopped turn's ladder, its rungs climbed.
it("a restarted fleet keeps a flagged turn's fork point and a stopped turn's climbed ladder", async () => {
    const { store, conversations } = await emptyFleet();
    const heldTurn = async (
        id: string,
        at: number,
        error: Extract<AgentEvent, { kind: "error" }>,
        held: { readonly reason: "stopped" } | { readonly reason: "flagged"; readonly resumeAt: string },
    ) => {
        await beginTurn(conversations, turn({ conversationId: id }), at);
        conversations.send(id, { kind: "frame", frame: { ...error, held: { ran: true } } });
        conversations.send(id, { kind: "turn-held", held: { input: { conversationId: id, prompt: "p" }, ran: true, sessionId: `s-${id}`, ...held } });
        await conversations.send(id, { kind: "settle" }, at + 1_000).settled;
    };
    const died = { kind: "error", message: "the CLI died", autoResume: "scheduled" } as const;
    await heldTurn(
        "flag",
        1_000,
        { kind: "error", code: "safeguard-flagged", message: "flagged", autoResume: "available" },
        { reason: "flagged", resumeAt: "entry-before-stop" },
    );
    await heldTurn("stop", 1_000, died, { reason: "stopped" });
    // The ladder climbed one rung, and was stopped again: the hold it holds now has one try behind it.
    await conversations.send("stop", { kind: "held-fired", ladder: true, judged: heldBy(conversations, "stop") }).settled;
    await heldTurn("stop", 3_000, died, { reason: "stopped" });

    const after = await restartOn(store);
    expect(after.restored).toBe(2);
    expect(heldBy(after.conversations, "flag")).toMatchObject({
        reason: "flagged",
        fired: false,
        sessionId: "s-flag",
        resumeAt: "entry-before-stop",
    });
    expect(heldBy(after.conversations, "stop")).toMatchObject({ reason: "stopped", fired: false, tries: 1, sessionId: "s-stop" });
});

// A kept hold an older build left standing under a later turn is not this ending's: it is taken off, never fired.
it("drops a kept hold whose entry no longer ends in that spent allowance", async () => {
    const limitHold = { input: { conversationId: "c1", prompt: "p" }, ran: true, reopensAt: 9_000, recordedAt: 1_000 };
    const after = await restartOn(memoryStore([conversationEntry({ id: "c1", limitHold })]));
    expect(after.registry.entry("c1")?.limitHold).toBeUndefined();
    expect(after.restored).toBe(0);
});

// Each turn runs as the role it names (turn-premise.ts), so the conversation speaks as its last turn's: one daemon
// field every view groups by. The first turn's stays on `actsAs`, which never moves.
describe("the role a conversation speaks as", () => {
    it("is the last turn's own, never carried to a turn naming none", async () => {
        const { registry, conversations } = await emptyFleet();
        const ran = async (actsAs: string | undefined, at: number): Promise<void> => {
            await beginTurn(conversations, turn({ profile: { agent: "claude", harness: "native", ...opt("actsAs", actsAs) } }), at);
            await conversations.send("c1", { kind: "settle" }, at + 1).settled;
        };
        await ran("support", 1_000);
        await ran("sales", 2_000);
        expect([registry.get("c1")?.actsAs, registry.get("c1")?.lastActsAs]).toEqual(["support", "sales"]);
        await ran(undefined, 3_000);
        expect([registry.get("c1")?.actsAs, registry.get("c1")?.lastActsAs]).toEqual(["support", undefined]);
    });
});

/* A REFUSAL AT THE DOOR STANDS FOR THE WORDS IT HOLDS (door-refusal.ts, turn-failure.ts). On 2026-11-24 a person took back
   the one follow-up a memory refusal held (pollen-djsk), and the card sat in Attention as Held, holding nothing, its work
   long landed: the refusal had replaced the conversation's ending, and nothing put it back. */

const DOOR_NOW = 1_800_000_000_000;
const MEMORY_REFUSAL: AgentEvent = { kind: "error", code: "sandbox-memory-low", message: "The sandbox is short of memory." };
const heldWords = (id: string, prompt: string) => ({
    id,
    voice: "person" as const,
    queuedAt: DOOR_NOW,
    turn: { conversationId: "c1", prompt, agent: "claude", harness: "native" as const },
});

const doorFleet = async (store: FleetStore = memoryStore()) => {
    const land = standings();
    const { agents, conversations } = createFleet(store, land, noPresences());
    await agents.init();
    const card = () => agents.list().find((agent) => agent.id === "c1");
    // A turn that runs to its own end, with any frames it says on the way.
    const ran = async (prompt: string, at: number, ...frames: AgentEvent[]) => {
        await beginTurn(conversations, turn({ prompt }), at);
        for (const said of frames) {
            conversations.send("c1", { kind: "frame", frame: said }, at);
        }
        await conversations.send("c1", { kind: "settle" }, at + 1_000).settled;
    };
    // A person's words turned away at the door for memory and handed back to the queue's head, as admission hands them.
    const turnedAway = async (at: number, ...items: ReturnType<typeof heldWords>[]) => {
        await ran(items.map((item) => item.turn.prompt).join("\n\n"), at, MEMORY_REFUSAL);
        await conversations.send("c1", { kind: "queue-returned", items }, at + 1_000).settled;
    };
    const takeBack = async (id: string) => {
        const item = conversations.queued("c1").items.find((waiting) => waiting.id === id);
        expect(item).toMatchObject({ id });
        return conversations.send("c1", { kind: "queue-removed", id, revision: item?.revision ?? -1 }).settled;
    };
    return { agents, conversations, land, store, card, ran, turnedAway, takeBack };
};

describe("a refusal at the door that held a person's words", () => {
    it("calls the person as Held while the words wait, and goes back to Finished once they are taken back", async () => {
        const { agents, land, card, ran, turnedAway, takeBack } = await doorFleet();
        await ran("Add GitHub stars to the site", DOOR_NOW);
        land.set("c1", "landed");
        expect(card()).toMatchObject({ status: "landed", turns: 1 });

        await turnedAway(DOOR_NOW + 60_000, heldWords("m-1", "Also show forks"));
        const held = card();
        expect(held).toMatchObject({ status: "error", failureCode: "sandbox-memory-low" });
        expect(held !== undefined && memoryHeld(held)).toBe(true);
        // Nothing ran: the turn it turned away is not counted.
        expect(held?.turns).toBe(1);

        expect(await takeBack("m-1")).toBe("done");
        const after = card();
        expect(after).toMatchObject({ status: "landed", turns: 1 });
        expect(after?.failureCode).toBeUndefined();
        expect(after?.failure).toBeUndefined();
        expect(after === undefined ? undefined : laneOf(after)).toBe("finished");
        expect(agents.entry("c1")?.ending).toEqual({ kind: "idle" });
    });

    it("goes back to the failure it set aside, not to a finish the conversation never had", async () => {
        const { card, ran, turnedAway, takeBack } = await doorFleet();
        await ran("Fix the login bug", DOOR_NOW, { kind: "error", message: "the CLI died" });
        await turnedAway(DOOR_NOW + 60_000, heldWords("m-1", "Try again"));
        expect(card()).toMatchObject({ failureCode: "sandbox-memory-low" });

        await takeBack("m-1");
        expect(card()).toMatchObject({ status: "error", failure: "the CLI died" });
        expect(card()?.failureCode).toBeUndefined();
    });

    it("stays Held while any of its words still wait", async () => {
        const { card, turnedAway, takeBack } = await doorFleet();
        await turnedAway(DOOR_NOW, heldWords("m-1", "One"), heldWords("m-2", "Two"));

        await takeBack("m-1");
        expect(card()).toMatchObject({ status: "error", failureCode: "sandbox-memory-low" });
        await takeBack("m-2");
        expect(card()?.failureCode).toBeUndefined();
    });

    it("goes back to where the conversation stood before the first of several refusals in a row", async () => {
        const { conversations, agents, land, card, ran, turnedAway, takeBack } = await doorFleet();
        await ran("Add GitHub stars to the site", DOOR_NOW);
        land.set("c1", "ready");
        await turnedAway(DOOR_NOW + 60_000, heldWords("m-1", "Also show forks"));
        // Pressed Send again into memory still short: the words go out, and come back again.
        conversations.send("c1", { kind: "queue-released" });
        await beginTurn(conversations, turn({ prompt: "Also show forks" }), DOOR_NOW + 120_000);
        conversations.send("c1", { kind: "queue-taken", ids: ["m-1"] });
        conversations.send("c1", { kind: "frame", frame: MEMORY_REFUSAL });
        await conversations.send("c1", { kind: "settle" }, DOOR_NOW + 121_000).settled;
        await conversations.send("c1", { kind: "queue-returned", items: [heldWords("m-1", "Also show forks")] }).settled;
        expect(card()).toMatchObject({ status: "error", turns: 1 });

        await takeBack("m-1");
        expect(card()).toMatchObject({ status: "ready", turns: 1 });
        expect(agents.entry("c1")?.ending).toEqual({ kind: "idle" });
    });

    it("no longer holds words booked for later, which go by their own booking", async () => {
        const { conversations, card, ran, land, turnedAway } = await doorFleet();
        await ran("Add GitHub stars to the site", DOOR_NOW);
        land.set("c1", "landed");
        await turnedAway(DOOR_NOW + 60_000, heldWords("m-1", "Also show forks"));

        conversations.send("c1", { kind: "queue-rescheduled", booking: { until: DOOR_NOW + 3_600_000 } });
        const booked = card();
        expect(booked).toMatchObject({ status: "landed", next: { kind: "send", at: DOOR_NOW + 3_600_000 } });
        expect(booked === undefined ? undefined : laneOf(booked)).toBe("active");
    });

    it("still goes back once its words are taken back after a restart", async () => {
        const store = memoryStore();
        const before = await doorFleet(store);
        await before.ran("Add GitHub stars to the site", DOOR_NOW);
        await before.turnedAway(DOOR_NOW + 60_000, heldWords("m-1", "Also show forks"));

        const after = await doorFleet(store);
        after.land.set("c1", "landed");
        expect(after.card()).toMatchObject({ status: "error", failureCode: "sandbox-memory-low" });
        await after.takeBack("m-1");
        expect(after.card()).toMatchObject({ status: "landed", turns: 1 });
    });

    it("leaves a refusal whose words were never handed back, such as the sandbox's own held turn, as it stands", async () => {
        const { conversations, agents, ran } = await doorFleet();
        await ran("Add GitHub stars to the site", DOOR_NOW);
        await ran("A watch fired", DOOR_NOW + 60_000, MEMORY_REFUSAL);
        conversations.send("c1", { kind: "queue-joined", item: heldWords("m-1", "Later words") });
        await conversations.send("c1", { kind: "queue-removed", id: "m-1", revision: conversations.queued("c1").items[0]?.revision ?? -1 }).settled;
        expect(agents.entry("c1")?.ending).toMatchObject({ kind: "failed", code: "sandbox-memory-low" });
        expect(agents.entry("c1")?.totals.turns).toBe(2);
    });
});

/* AND TAKES NO HELD TURN'S PLACE (turn-failure.ts, ResumeRecords.setAside). A turn supersedes what its conversation held
   before the door answers it. Turned away, it left the held turn gone with only its own words waiting, so a message a
   spent allowance had refused unread was never sent (2026-12-28). */
describe("a held turn whose place a turn took before the door turned that turn away", () => {
    // c1 held on a spent allowance, then `count` messages in a row turned away for memory.
    const behindRefusals = async (store: FleetStore = memoryStore(), count = 1) => {
        const fleet = await doorFleet(store);
        await spentTurn(fleet.conversations);
        const held = heldBy(fleet.conversations);
        // Turned away once it has superseded what the conversation held, as a turn is while it is prepared.
        const refusedOver = async (at: number, ...items: ReturnType<typeof heldWords>[]) => {
            await beginTurn(fleet.conversations, turn({ prompt: items.map((item) => item.turn.prompt).join("\n\n") }), at);
            const replaced = fleet.conversations.send("c1", { kind: "resume-superseded" }).reply;
            fleet.conversations.send("c1", { kind: "queue-taken", ids: items.map((item) => item.id) });
            fleet.conversations.send("c1", { kind: "frame", frame: MEMORY_REFUSAL }, at);
            await fleet.conversations.send("c1", { kind: "settle" }, at + 1_000).settled;
            await fleet.conversations.send("c1", { kind: "queue-returned", items }, at + 1_000).settled;
            return replaced;
        };
        for (const nth of Array.from({ length: count }).keys()) {
            expect(await refusedOver(DOOR_NOW + nth * 60_000, heldWords("m-1", "Second"))).toEqual(held);
        }
        return { ...fleet, held, refusedOver };
    };
    const resumeOf = (conversations: Conversations) => conversations.state("c1")?.resume;

    it("waits with the refused words, fired by nothing, and is what the next turn takes the place of", async () => {
        const { conversations, card, held } = await behindRefusals();
        expect(resumeOf(conversations)).toMatchObject({ held: undefined, setAside: held });
        expect(conversations.stranded()).toEqual([]);
        // The card is the refusal's, as it is with nothing set aside.
        expect(card()).toMatchObject({ failureCode: "sandbox-memory-low", next: { kind: "room" } });
        expect(card()?.limitHeld).toBeUndefined();

        await beginTurn(conversations, turn({ prompt: "Second" }), DOOR_NOW + 600_000);
        expect(conversations.send("c1", { kind: "resume-superseded" }).reply).toEqual(held);
        expect(resumeOf(conversations)).toMatchObject({ held: undefined, setAside: undefined });
    });

    it("is still there after several refusals in a row", async () => {
        const { conversations, held } = await behindRefusals(memoryStore(), 3);
        expect(resumeOf(conversations)).toMatchObject({ held: undefined, setAside: held });
    });

    it("waits with the words again when the turn that took both is called back before it was sent", async () => {
        const { conversations, held, takeBack } = await behindRefusals();
        await beginTurn(conversations, turn({ prompt: "Second" }), DOOR_NOW + 600_000);
        conversations.send("c1", { kind: "resume-superseded" });
        conversations.send("c1", { kind: "queue-taken", ids: ["m-1"] });
        conversations.send("c1", { kind: "stop", ending: "unsent" });
        await conversations.send("c1", { kind: "settle" }, DOOR_NOW + 601_000).settled;
        // As the call back puts it, then the words (handoff-way.ts replaceHeld, carried-words.ts handBack).
        conversations.send("c1", { kind: "hold-restored", held, aside: true });
        await conversations.send("c1", { kind: "queue-returned", items: [heldWords("m-1", "Second")], hold: "stopped" }).settled;
        expect(resumeOf(conversations)).toMatchObject({ held: undefined, setAside: held });
        await takeBack("m-1");
        expect(resumeOf(conversations)).toMatchObject({ held, setAside: undefined });
    });

    it("is held again, booking and all, once the refused words are taken back", async () => {
        const { conversations, agents, card, held, takeBack } = await behindRefusals();
        await takeBack("m-1");
        expect(resumeOf(conversations)).toMatchObject({ held, setAside: undefined });
        expect(conversations.stranded()).toEqual([{ conversationId: "c1", record: held }]);
        expect(agents.entry("c1")?.ending).toMatchObject({ kind: "limited", held: true });
        expect(agents.entry("c1")?.limitHold?.setAside).toBeUndefined();
        expect(card()).toMatchObject({ failureCode: "rate_limit", limitHeld: true });
    });

    it("outlives a restart where it waited, and one after the words were taken back", async () => {
        const store = memoryStore();
        const { held } = await behindRefusals(store);
        const { reading: _reading, ...kept } = held;

        const waiting = await restartOn(store);
        expect(waiting.restored).toBe(1);
        expect(resumeOf(waiting.conversations)).toMatchObject({ held: undefined, setAside: kept });
        const words = waiting.conversations.queued("c1").items[0];
        await waiting.conversations.send("c1", { kind: "queue-removed", id: "m-1", revision: words?.revision ?? -1 }).settled;
        expect(resumeOf(waiting.conversations)).toMatchObject({ held: kept, setAside: undefined });

        const after = await restartOn(store);
        expect(resumeOf(after.conversations)).toMatchObject({ held: kept, setAside: undefined });
        expect(after.registry.get("c1")).toMatchObject({ limitHeld: true });
    });

    it("goes with a cancel, so taking the words back holds nothing", async () => {
        const { conversations, agents, takeBack } = await behindRefusals();
        await conversations.send("c1", { kind: "resume-dropped", cancelled: true }).settled;
        expect(agents.entry("c1")?.limitHold).toBeUndefined();
        await takeBack("m-1");
        expect(resumeOf(conversations)).toMatchObject({ held: undefined, setAside: undefined });
        expect(agents.entry("c1")?.ending).toMatchObject({ kind: "limited", held: false });
    });

    it("goes with the refusal's ending when the work is landed by hand, and stays where the ending does", async () => {
        const kept = await behindRefusals();
        await kept.conversations.send("c1", { kind: "settle", keepsEnding: true }).settled;
        expect(resumeOf(kept.conversations)).toMatchObject({ setAside: kept.held });
        const landed = await behindRefusals();
        await landed.conversations.send("c1", { kind: "settle" }).settled;
        expect(resumeOf(landed.conversations)).toMatchObject({ held: undefined, setAside: undefined });
    });

    it("stays the active hold where the refused turn never took its place", async () => {
        const { conversations, turnedAway } = await doorFleet();
        await spentTurn(conversations);
        const held = heldBy(conversations);
        await turnedAway(DOOR_NOW, heldWords("m-1", "Second"));
        expect(resumeOf(conversations)).toMatchObject({ held, setAside: undefined });
    });
});
