import { IN_MEMORY } from "@intentic/base/sqlite";
import { byFiled, archiveAfter } from "@intentic/sandbox-contract/models/archive-copy";
import { homeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { type AgentsArchive, AgentsArchiveSchema, type AgentsArchivedQuery } from "@intentic/sandbox-contract/schemas/agents-list";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { Seal } from "@intentic/sandbox-contract/schemas/seal";
import { handsOffRules } from "@intentic/sandbox-contract/schemas/sandbox-mode";
import { type Rule, type SandboxSettings, SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { noteSubagentTask } from "../agent/subagents/subagents.js";
import { OWNER_REACH, type Reach } from "../auth/actor.js";
import { framedSummary } from "../auth/fleet-scope.js";
import { readerOf } from "../auth/scope/read-markers.js";
import { grantId, memoryGrants } from "../grants/grants.js";
import { openConversationsDb } from "../store/conversations-db.js";
import { beginTurn } from "./actor/conversation-actors.testing.js";
import { expectTurn } from "./actor/conversation-holdings.js";
import { createArchiveReads } from "./archived-cards.js";
import type { LandedPresence } from "./land/landed-presence.js";
import { noPresences } from "./land/tests/landed-presence.testing.js";
import { type ArchiveSource, createFleet, type Fleet, type FleetStore } from "./registry/agents-registry.js";
import { fleetStoreOver } from "./registry/agents-registry.testing.js";
import type { Identity, PersistedAgent } from "./registry/agents-store.js";
import { conversationEntry, isolatedAgent } from "./registry/agents-store.testing.js";
import { placedRoster } from "./registry/projection/board-places.js";

/* The archive as each reader is answered it, held to the one rule it has: whatever happened since, whoever asks, and
 * whichever copy they hold, they end up with exactly what building it from nothing would show them now. */

const ANN = { email: "ann@example.test", name: "Ann" };
const BEN = { email: "ben@example.test" };
const CAT = { email: "cat@example.test" };
const DAY = 24 * 60 * 60 * 1_000;

const READERS: Readonly<Record<string, Reach>> = {
    owner: { tier: "owner", email: "owner@example.test" },
    tool: OWNER_REACH,
    maintainer: { tier: "maintainer", email: "mel@example.test" },
    ann: { tier: "collaborator", email: ANN.email },
    ben: { tier: "collaborator", email: BEN.email },
    fenced: { tier: "collaborator", email: "fay@example.test", areas: ["app"] },
    // The same two people once their access was changed: a copy they hold from before is not theirs any more.
    refenced: { tier: "collaborator", email: "fay@example.test", areas: ["docs"] },
    promoted: { tier: "maintainer", email: BEN.email },
    guest: { tier: "guest", email: CAT.email, areas: ["app"] },
    home: { tier: "collaborator", agents: "home", email: BEN.email },
    nobody: { tier: "guest", areas: [] },
};

// Answers as they cross the wire: the body the route wrote, which the daemon sends unchecked and a page of its own build
// reads unchecked. So what the contract would make of it is what it is already: nothing missing, and nothing of a card
// that is no reader's to see.
const answered = async (answer: AgentsArchive): Promise<AgentsArchive> => {
    const sent: unknown = answer instanceof ReadableStream ? await new Response(answer).json() : answer;
    const read = AgentsArchiveSchema.parse(sent);
    expect(sent).toEqual(read);
    return read;
};

// The settings and the marks the registry follows from outside, both changed by the tests.
const followed = () => {
    const listeners = new Set<() => void>();
    let settings: SandboxSettings = SandboxSettingsSchema.parse({});
    return {
        marks: memoryGrants(),
        settings: {
            get: async () => settings,
            onSet: (listener: () => void) => {
                listeners.add(listener);
                return () => listeners.delete(listener);
            },
        },
        set: async (over: Partial<SandboxSettings>) => {
            settings = { ...settings, ...over };
            listeners.forEach((listener) => listener());
            // Read again before anybody asks: the follower's own read of them is a promise away.
            await new Promise(setImmediate);
        },
    };
};

// Landed presence as a probe reads it: `next` is what the next one finds, seen only once it is through, which is at once
// or, held, when let go.
const probed = () => {
    const readings = new Map<string, LandedPresence>();
    const next = new Map<string, LandedPresence>();
    const waiting: (() => void)[] = [];
    let held = false;
    return {
        next,
        hold: () => void (held = true),
        // Lets the probe under way through, and what waited on it run.
        letGo: async () => {
            waiting.shift()?.();
            await new Promise(setImmediate);
        },
        readings: { ...noPresences(), of: (id: string) => readings.get(id) },
        source: {
            ...noPresences(),
            of: (id: string) => readings.get(id),
            refresh: async () => {
                await (held ? new Promise<void>((through) => waiting.push(through)) : new Promise(setImmediate));
                next.forEach((reading, id) => readings.set(id, reading));
                const moved = next.size > 0;
                next.clear();
                return moved;
            },
        },
    };
};

const noStandings = { of: () => "idle" as const, causesOf: () => [], refresh: async () => false, forget: () => {} };

interface World {
    readonly store: FleetStore;
    readonly fleet: Fleet;
    readonly outside: ReturnType<typeof followed>;
    readonly presence: ReturnType<typeof probed>;
}

const worldOf = async (entries: readonly PersistedAgent[]): Promise<World> => {
    const store = fleetStoreOver(openConversationsDb(IN_MEMORY));
    store.agents.save(entries);
    const outside = followed();
    const presence = probed();
    const fleet = createFleet(store, noStandings, presence.source, outside);
    await fleet.agents.init();
    return { store, fleet, outside, presence };
};

// Every card of the archive as `caller` is shown it, built over again: from the rows, by a fleet that has remembered
// nothing, except where a conversation holds what no row does (a turn's state, a draft), which only the running one knows.
const builtAnew = async ({ store, fleet, outside, presence }: World, held: ReadonlySet<string>) => {
    const twin = createFleet(store, noStandings, presence.readings, outside);
    await twin.agents.init();
    const ids = fleet.agents.ids().filter((id) => fleet.agents.entry(id)?.archivedAt !== undefined);
    const cards = ids.flatMap((id) => (held.has(id) || fleet.conversations.state(id) !== undefined ? fleet : twin).agents.get(id) ?? []);
    return (caller: Reach): AgentSummary[] => placedRoster(cards.flatMap((card) => framedSummary(caller, card) ?? []).sort(byFiled));
};

const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) {
        return value.map(canonical);
    }
    if (typeof value !== "object" || value === null) {
        return value;
    }
    return Object.fromEntries(
        Object.entries(value)
            .filter(([, held]) => held !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([key, held]) => [key, canonical(held)]),
    );
};
const asText = (cards: readonly AgentSummary[]): string[] => cards.map((card) => JSON.stringify(canonical(card)));

// Someone who holds a copy and keeps it up by the tag they were given with it.
const keeper = (read: (query?: AgentsArchivedQuery) => Promise<AgentsArchive>) => {
    let copy: { readonly tag?: string | undefined; readonly agents: readonly AgentSummary[] } = { agents: [] };
    return async () => {
        const answer = await answered(await read(copy.tag === undefined ? undefined : { since: copy.tag }));
        copy = { tag: answer.tag, agents: archiveAfter(copy.agents, answer) };
        return copy.agents;
    };
};

let clock = 0;
beforeEach(() => {
    clock = 1_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => clock);
});
afterEach(() => {
    jest.restoreAllMocks();
});

const filed = (id: string, over: Partial<PersistedAgent> = {}): PersistedAgent => conversationEntry({ id, archivedAt: 5_000, updatedAt: 1, ...over });
const titled = (text: string) => ({ title: { text, source: "user" as const }, reactions: [] });
// A message a person booked on it for later.
const bookedOn = (id: string): PersistedAgent["queue"] => {
    const until = 9_000_000;
    return {
        items: [{ id: "m", voice: "person", queuedAt: 1, revision: 1, until, turn: { conversationId: id, prompt: "later" } }],
        revision: 1,
        paused: "scheduled",
        until,
    };
};
const sealed = (over: Partial<Seal> = {}): Seal => ({ since: 1, readers: [ANN], ...over });

describe("what a reader is answered", () => {
    const readsOf = async (...entries: PersistedAgent[]) => {
        const world = await worldOf(entries);
        const reads = createArchiveReads(world.fleet);
        return { ...world, reads, read: async (who: string, query?: AgentsArchivedQuery) => answered(await reads(READERS[who]!, query)) };
    };
    const idsIn = (answer: AgentsArchive) => answer.agents.map((card) => card.id);

    it("is the whole archive once, then nothing until something moves, then what moved", async () => {
        const { read, fleet } = await readsOf(filed("a"), filed("b", { archivedAt: 6_000 }), filed("c"), conversationEntry({ id: "live" }));
        const whole = await read("owner");
        expect([idsIn(whole), whole.since, whole.held]).toEqual([["b", "a", "c"], undefined, []]);

        const { rev: _rev, ...unchanged } = await read("owner", { since: whole.tag });
        expect(unchanged).toEqual({ agents: [], held: [], tag: whole.tag, since: whole.tag, gone: [] });

        await fleet.agents.setArchived(["live"], 7_000);
        await fleet.agents.clearArchived(["a"]);
        const moved = await read("owner", { since: whole.tag });
        expect([idsIn(moved), moved.gone, moved.since]).toEqual([["live"], ["a"], whole.tag]);
        // The same step again, from the copy before it: a page whose answer was lost asks as it did.
        expect(await read("owner", { since: whole.tag })).toEqual(moved);
        expect([...archiveAfter(whole.agents, moved)].map((card) => card.id)).toEqual(["live", "b", "c"]);
        expect(idsIn(await read("owner", { since: moved.tag }))).toEqual([]);
    });

    it("is the whole of the reader's own archive for a tag of anybody else's, of another run, or of nobody's", async () => {
        const entries = [filed("anns", { seal: sealed(), social: titled("Ann's secret") }), filed("shared")];
        const { read, fleet } = await readsOf(...entries);
        const anns = await read("ann");
        const bens = await read("ben");
        expect(anns.agents.find((card) => card.id === "anns")?.title).toBe("Ann's secret");

        const restarted = createArchiveReads(fleet);
        for (const since of [anns.tag, `${bens.tag}9`, "", "x", `${bens.tag?.split(".")[0]}.-1`, `${bens.tag?.split(".")[0]}.1e0x`]) {
            const answer = await read("ben", { since });
            expect([idsIn(answer), answer.since]).toEqual([["anns", "shared"], undefined]);
            expect(JSON.stringify(answer)).not.toContain("secret");
        }
        const after = await answered(await restarted(READERS["ben"]!, { since: bens.tag }));
        expect([idsIn(after), after.since]).toEqual([["anns", "shared"], undefined]);
    });

    it("lets go of whoever asked longest ago once more is kept than may be, and answers them whole again", async () => {
        const { fleet } = await worldOf([filed("a"), filed("b")]);
        const reads = createArchiveReads(fleet, 4);
        const ask = async (who: string, since?: string) => answered(await reads(READERS[who]!, { since }));
        const [anns, bens] = [await ask("ann"), await ask("ben")];
        expect([idsIn(await ask("ann", anns.tag)), idsIn(await ask("ben", bens.tag))]).toEqual([[], []]);
        // Ann asked again after Ben did, so his is the copy a third reader's costs.
        await ask("ann", anns.tag);
        await ask("owner");
        expect([idsIn(await ask("ann", anns.tag)), idsIn(await ask("ben", bens.tag))]).toEqual([[], ["a", "b"]]);
    });

    it("takes a private conversation back from someone let in once their time is up, with nothing said of it", async () => {
        const until = clock + DAY;
        const { read } = await readsOf(
            filed("anns", { seal: sealed({ grants: [{ ...BEN, until, by: ANN.email }] }), social: titled("Ann's secret") }),
            filed("shared"),
        );
        const lent = await read("ben");
        expect(lent.agents[0]).toMatchObject({ id: "anns", title: "Ann's secret", seal: { via: "grant", until } });

        clock = until - 1;
        expect(idsIn(await read("ben", { since: lent.tag }))).toEqual([]);
        clock = until;
        const over = await read("ben", { since: lent.tag });
        expect(over.agents).toMatchObject([{ id: "anns", seal: { sealed: true } }]);
        expect(JSON.stringify(over)).not.toContain("secret");
        expect(JSON.stringify(await read("ben"))).not.toContain("secret");
    });

    it("says a conversation is gone to whoever may no longer see it, and nothing to whoever never could", async () => {
        const { read, fleet } = await readsOf(
            filed("cats", { social: { ...titled("theirs"), owner: { ...CAT, since: 1 } }, identity: { areas: ["app"] } }),
            filed("owners"),
        );
        const guests = await read("guest");
        const nobodys = await read("nobody");
        expect([idsIn(guests), idsIn(nobodys)]).toEqual([["cats"], []]);

        await fleet.agents.assign("cats", ANN, 2);
        expect(await read("guest", { since: guests.tag })).toMatchObject({ agents: [], gone: ["cats"] });
        expect(await read("nobody", { since: nobodys.tag })).toMatchObject({ agents: [], gone: [], tag: nobodys.tag });
    });

    it("tells what a probe found of a conversation that was filed while the probe read it", async () => {
        const { read, fleet, presence } = await readsOf(isolatedAgent([{ repo: "root", base: "a".repeat(40) }], { id: "a" }));
        const { agents } = fleet;
        presence.hold();
        // Three probes: the one filing it waits for is the second, and the third begins as that one ends.
        const probes = [agents.refreshStandings()];
        const filing = agents.setArchived(["a"], 7_000);
        await presence.letGo();
        probes.push(agents.refreshStandings());
        await presence.letGo();
        await filing;
        const before = await read("owner");
        expect(before.agents[0]).toMatchObject({ id: "a", archivedAt: 7_000 });
        expect(before.agents[0]?.landedPresence).toBeUndefined();

        presence.next.set("a", { landed: 3, present: 1 });
        await presence.letGo();
        await Promise.all(probes);
        expect((await read("owner", { since: before.tag })).agents).toMatchObject([{ id: "a", landedPresence: { landed: 3, present: 1 } }]);
    });

    it("names who took a conversation's work out by the title that one has now", async () => {
        const { read, fleet, presence } = await readsOf(
            isolatedAgent([{ repo: "root", base: "a".repeat(40) }], { id: "a" }),
            conversationEntry({ id: "remover", social: titled("Tidy up") }),
        );
        presence.next.set("a", { landed: 3, present: 1, removedBy: { kind: "agent", id: "remover" } });
        await fleet.agents.setArchived(["a"], 7_000);
        const before = await read("owner");
        await fleet.agents.setTitle("remover", "Tidy the tree", "user");
        const after = await read("owner", { since: before.tag });
        expect([before, after].map(({ agents }) => agents[0]?.landedPresence?.removedBy)).toEqual([
            { kind: "agent", id: "remover", title: "Tidy up" },
            { kind: "agent", id: "remover", title: "Tidy the tree" },
        ]);
    });

    // A message booked on it is a turn to come, which its work lands with where the sandbox's rules land it.
    it("reads the sandbox's rules as they are now", async () => {
        const entry = isolatedAgent([{ repo: "root", base: "a".repeat(40) }], {
            id: "a",
            archivedAt: 1,
            archivedStanding: "ready",
            queue: bookedOn("a"),
        });
        const { read, outside } = await readsOf(entry);
        await outside.set({ rules: [] });
        const before = await read("owner");
        await outside.set({ rules: handsOffRules<Rule[]>([]) });
        const after = await read("owner", { since: before.tag });
        expect([before.agents[0]?.landsWithNextTurn, after.agents[0]?.landsWithNextTurn]).toEqual([undefined, true]);
    });

    it("names only the conversations the caller is shown when asked for ids alone", async () => {
        const { read } = await readsOf(
            filed("cats", { identity: { startedBy: CAT.email, areas: ["app"] } }),
            filed("owners"),
            conversationEntry({ id: "live" }),
        );
        expect(await read("tool", { only: "ids" })).toMatchObject({ agents: [], ids: ["cats", "owners"] });
        expect((await read("guest", { only: "ids" })).ids).toEqual(["cats"]);
    });

    it("says at the next read what moved while the one before was still looking", async () => {
        const { agents } = (await readsOf(filed("a"), filed("b"), filed("c"))).fleet;
        let restored: Promise<void> | undefined;
        const card = (id: string) => {
            // The last card is being read, and the first, read already, leaves the archive.
            restored ??= id === "c" ? agents.clearArchived(["a"]) : undefined;
            return agents.archive.card(id);
        };
        const reads = createArchiveReads({ agents: { ...agents, archive: { ...agents.archive, card } } });
        const first = await answered(await reads(OWNER_REACH, undefined));
        await restored;
        expect(await answered(await reads(OWNER_REACH, { since: first.tag }))).toMatchObject({ agents: [], gone: ["a"] });
    });

    it("answers several readers at once, each their own, and a change that lands meanwhile by the next read", async () => {
        const { read, fleet } = await readsOf(
            ...Array.from({ length: 400 }, (_, at) =>
                filed(`c${at}`, { archivedAt: at, seal: at % 7 === 0 ? sealed() : undefined, social: titled(`Title ${at}`) }),
            ),
        );
        const asking = Object.keys(READERS).flatMap((who) => [read(who), read(who)].map(async (answer) => ({ who, answer: await answer })));
        await fleet.agents.clearArchived(["c399"]);
        for (const { who, answer } of await Promise.all(asking)) {
            const next = await read(who, { since: answer.tag });
            expect(asText(archiveAfter(answer.agents, next))).toEqual(asText((await read(who)).agents));
            expect(JSON.stringify(answer).includes('Title 7"')).toBe(who === "ann");
        }
    });
});

// A small generator, so a failure names the seed that made it.
const drawn = (seed: number) => {
    let state = seed;
    const next = (): number => {
        state = (state + 0x6d2b79f5) | 0;
        let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
        mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
        return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
    };
    const below = (limit: number): number => Math.floor(next() * limit);
    return { chance: (odds: number): boolean => next() < odds, below, one: <T>(of: readonly T[]): T => of[below(of.length)]! };
};
type Draw = ReturnType<typeof drawn>;

const PEOPLE = Object.values(READERS).flatMap(({ email }) => (email === undefined ? [] : [{ email }]));

// Who started it, and what else its identity says: families, runs of one automation or one extension's job, reviews an
// agent opened on its own child, homes, and folders inside and outside the fence.
const identityOf = (draw: Draw, ids: readonly string[]): Identity => {
    const parent = draw.chance(0.6) && ids.length > 0 ? draw.one(ids) : undefined;
    return {
        ...(parent !== undefined ? { startedBy: `agent:${parent}` } : draw.chance(0.6) ? { startedBy: draw.one(PEOPLE).email } : {}),
        ...(parent !== undefined && draw.chance(0.2)
            ? { fresh: { of: parent, kind: "review", at: 1, ...(draw.chance(0.7) ? { by: draw.one(ids) } : {}) } }
            : {}),
        ...(parent === undefined && draw.chance(0.3) ? { origin: { automationId: draw.one(["nightly", "hourly"]), provider: "webhook" } } : {}),
        ...(parent === undefined && draw.chance(0.3) ? { extension: { id: "acme.fixer", job: draw.one(["fix", "scan"]) } } : {}),
        ...(draw.chance(0.5) ? { areas: [draw.one(["app", "app/ui", "docs"])] } : {}),
        ...(draw.chance(0.1) ? { home: true as const } : {}),
    };
};

const entryOf = (draw: Draw, id: string, ids: readonly string[]): PersistedAgent => {
    const at = draw.below(20);
    const over: Partial<PersistedAgent> = {
        id,
        updatedAt: at,
        identity: identityOf(draw, ids),
        social: { ...titled(`About ${id}`), ...(draw.chance(0.5) ? { owner: { ...draw.one(PEOPLE), since: 1 } } : {}) },
        // Few instants, so many are filed at the same one.
        ...(draw.chance(0.75) ? { archivedAt: 100 + draw.below(6) } : {}),
        ...(draw.chance(0.2) ? { seal: sealed() } : {}),
        ...(draw.chance(0.2) ? { queue: bookedOn(id) } : {}),
    };
    return draw.chance(0.5)
        ? {
              ...isolatedAgent([{ repo: "root", base: "a".repeat(40) }], { id }),
              ...over,
              ...(over.archivedAt === undefined ? {} : { archivedStanding: draw.one(["idle", "ready", "landed"] as const) }),
          }
        : conversationEntry(over);
};

// Everything that can move a card, a place or whose it is to see, each by the call the sandbox makes of it.
const movesOver = (world: World, draw: Draw, held: Set<string>) => {
    const { store, fleet, outside, presence } = world;
    const { agents, conversations } = fleet;
    const any = (): string => draw.one(agents.ids());
    const isolated = (): string | undefined => {
        const ids = agents.ids().filter((id) => agents.entry(id)?.placement.kind === "worktree");
        return ids.length === 0 ? undefined : draw.one(ids);
    };
    const living = (): string[] => agents.ids().filter((id) => agents.entry(id)?.archivedAt === undefined && !conversations.running(id));
    let born = 0;
    const handed: (() => void)[] = [];
    return {
        archive: () =>
            agents.setArchived(
                living().filter(() => draw.chance(0.3)),
                clock,
            ),
        restore: () => agents.clearArchived([any(), any()]),
        remove: () => conversations.dispose([any()]),
        arrive: async () => {
            born += 1;
            const entry = entryOf(draw, `new-${born}`, agents.ids());
            store.agents.save([entry]);
            agents.adopted([entry.id]);
        },
        reparent: async () => {
            const id = any();
            const entry = agents.entry(id)!;
            store.agents.save([
                {
                    ...entry,
                    identity: identityOf(
                        draw,
                        agents.ids().filter((other) => other !== id),
                    ),
                },
            ]);
            agents.adopted([id]);
        },
        rename: () => agents.setTitle(any(), `Renamed ${draw.below(1_000)}`, "user"),
        seal: () =>
            agents.setSeal(
                any(),
                draw.chance(0.3)
                    ? undefined
                    : sealed({
                          grants: [{ ...draw.one(PEOPLE), until: clock + draw.below(2_000), by: ANN.email }],
                          opens: [
                              {
                                  ...draw.one(PEOPLE),
                                  id: "o",
                                  at: clock,
                                  until: clock + draw.below(2_000),
                                  reason: "why",
                                  ...(draw.chance(0.3) ? { pending: true as const } : {}),
                              },
                          ],
                      }),
            ),
        wait: async () => {
            clock += draw.below(1_500);
        },
        assign: () => agents.assign(any(), draw.one(PEOPLE), clock),
        notify: () => agents.setNotify(any(), draw.one(PEOPLE).email, draw.one(["all", "none", null] as const), clock),
        tellWhenDone: () => agents.setTellWhenDone(any(), draw.one(PEOPLE).email, draw.chance(0.6)),
        join: () => agents.join(any(), draw.one(PEOPLE), "prompt", clock),
        react: () => agents.react(any(), "👍", draw.one(PEOPLE), draw.chance(0.6), clock),
        seen: () => agents.markSeen(any(), readerOf(draw.one(Object.values(READERS))), clock),
        allSeen: () => agents.markAllSeen(readerOf(draw.one(Object.values(READERS))), clock),
        told: () => agents.markTold(new Map([[any(), { finished: { turn: draw.below(3), at: clock } }]])),
        settings: () => outside.set({ rules: draw.chance(0.5) ? [] : handsOffRules<Rule[]>([]) }),
        mark: async () => {
            const given = { kind: "auto-approve", conversationId: any(), what: "" } as const;
            await (draw.chance(0.6) ? outside.marks.give(given) : outside.marks.revoke(grantId(given)));
            await agents.reloadMarks();
        },
        draft: async () => {
            const id = isolated();
            if (id !== undefined) {
                held.add(id);
                agents.setLandedMessageDraft(id, draw.chance(0.3) ? undefined : { startedAt: clock, steps: [] });
            }
        },
        leftOpen: async () => {
            const id = any();
            held.add(id);
            await agents.amendLeftOpen(id, (before) => ({
                ...before,
                leftOpen: { at: clock, run: "r", items: [{ id: "i", text: "Check the docs", kind: "owner" }] },
            }));
        },
        leftOpenStale: async () => {
            const id = agents.ids().find((one) => agents.entry(one)?.leftOpen !== undefined && draw.chance(0.5));
            if (id !== undefined) {
                agents.setLeftOpenStale(id, draw.chance(0.6));
            }
        },
        // Filed with some of what it landed missing, taken out by a conversation that may be renamed or deleted since.
        filedMissing: async () => {
            const id = living().find((one) => agents.entry(one)?.placement.kind === "worktree");
            if (id !== undefined) {
                presence.next.set(id, { landed: 3, present: draw.below(3), removedBy: { kind: "agent", id: any() } });
                await agents.setArchived([id], clock);
            }
        },
        turnComing: async () => {
            handed.push(expectTurn(fleet.conversations, any(), "watch"));
        },
        turnNotComing: async () => handed.shift()?.(),
        subagent: async () => {
            const id = any();
            noteSubagentTask({ conversationId: id, conversations, subagentsDir: undefined }, {
                type: "system",
                subtype: "task_started",
                task_id: `t${draw.below(3)}`,
                tool_use_id: `u${draw.below(3)}`,
                description: "look",
            } as Parameters<typeof noteSubagentTask>[1]);
        },
        turn: async () => {
            const [id] = living();
            if (id !== undefined) {
                await beginTurn(
                    conversations,
                    { conversationId: id, isolated: false, prompt: "go", profile: { agent: "claude", harness: "native" } },
                    clock,
                );
                await conversations.send(id, { kind: "settle" }, clock).settled;
            }
        },
    } satisfies Record<string, () => Promise<unknown>>;
};

const ROUNDS = 6;

// Plays every move in some order, ROUNDS times over, and answers the first read that is not what building the archive anew shows, if any was.
const played = async (seed: number, over: (archive: ArchiveSource) => ArchiveSource = (archive) => archive) => {
    const draw = drawn(seed);
    const ids = [homeConversationId(BEN.email), ...Array.from({ length: 30 }, (_, at) => `c${at}`)];
    const world = await worldOf(ids.map((id, at) => entryOf(draw, id, ids.slice(0, at))));
    const held = new Set<string>();
    const moves = movesOver(world, draw, held);
    const reads = createArchiveReads({ agents: { ...world.fleet.agents, archive: over(world.fleet.agents.archive) } });
    const readers = Object.entries(READERS).map(([who, caller]) => {
        const read = async (query?: AgentsArchivedQuery) => reads(caller, query);
        return { who, caller, always: keeper(read), sometimes: keeper(read), whole: async () => (await answered(await read())).agents };
    });
    const order = Array.from({ length: ROUNDS }, () => Object.entries(moves).sort(() => draw.one([-1, 1]))).flat();
    for (const [step, [move, make]] of order.entries()) {
        await make();
        const shown = await builtAnew(world, held);
        for (const { who, caller, always, sometimes, whole } of readers) {
            const want = asText(shown(caller));
            const looks = { always, ...(draw.chance(0.2) ? { sometimes } : {}), ...(draw.chance(0.2) ? { whole } : {}) };
            for (const [how, look] of Object.entries(looks)) {
                const got = asText(await look());
                if (got.join("\n") !== want.join("\n")) {
                    return {
                        seed,
                        step,
                        move,
                        who,
                        how,
                        got: got.filter((card) => !want.includes(card)),
                        want: want.filter((card) => !got.includes(card)),
                    };
                }
            }
        }
    }
    return undefined;
};

describe("whatever moves", () => {
    it.each([1, 2, 3, 4])("leaves every reader holding what building the archive anew shows them (seed %i)", async (seed) => {
        expect(await played(seed)).toBeUndefined();
    });

    // What the check above would say if the registry forgot to tell of something.
    it.each<[string, (archive: ArchiveSource) => ArchiveSource]>([
        ["nothing that is written", (archive) => ({ ...archive, since: () => new Set() })],
        ["what moves without a write", (archive) => ({ ...archive, restless: () => [] })],
        ["what moves every card", (archive) => ({ ...archive, since: (version) => archive.since(version) ?? new Set() })],
    ])("is noticed where %s is told", async (_what, over) => {
        const found = await Promise.all([1, 2, 3, 4].map((seed) => played(seed, over)));
        expect(found.filter((miss) => miss !== undefined).length).toBeGreaterThan(0);
    });
});
