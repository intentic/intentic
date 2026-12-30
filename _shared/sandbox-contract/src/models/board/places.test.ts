import { heardBy, type Reader } from "../../schemas/agent-people.js";
import { asksReader, attentionCalls, callersUnder, callsFor, cardIn, EVERYONES, kinOf, needsReader, type PlacedAgent, placeShown, placesOf } from "./places.js";
import { NO_ATTENTION } from "../agent-lanes.js";

describe("placesOf", () => {
    const agent = (id: string, over: Partial<PlacedAgent> = {}): PlacedAgent => ({ id, status: "idle", attention: NO_ATTENTION, updatedAt: 1_000, ...over });
    const child = (id: string, parent: string, over: Partial<PlacedAgent> = {}): PlacedAgent => agent(id, { startedBy: `agent:${parent}`, ...over });
    // The roster as the daemon sends it: every card with its place on it.
    const sent = (...fleet: PlacedAgent[]): PlacedAgent[] => {
        const places = placesOf(fleet);
        return fleet.map((card) => ({ ...card, board: places.get(card.id) }));
    };
    const stopped = { status: "error", failureCode: "rate_limit" } as const;

    it("files each card by its own standing, and says what a rider asks of the card it rides under", () => {
        const places = placesOf([
            agent("p", { status: "running" }),
            child("works", "p", { status: "running" }),
            child("asks", "p", { status: "awaiting", attention: { ...NO_ATTENTION, permission: true } }),
            child("stopped", "p", { ...stopped, updatedAt: 2_000 }),
            child("heard", "p", stopped),
            child("done", "p"),
            child("ready", "p", { status: "ready" }),
            child("deep", "works"),
        ].map((card) => (card.id === "p" ? { ...card, updatedAt: 1_500 } : card)));
        expect(Object.fromEntries(places)).toEqual({
            p: { lane: "active", why: "none" },
            works: { lane: "active", why: "none", rides: { under: "p", asks: "active" } },
            asks: { lane: "attention", why: "permission", rides: { under: "p", asks: "attention" } },
            stopped: { lane: "attention", why: "limit", rides: { under: "p", asks: "active" } },
            heard: { lane: "attention", why: "limit", rides: { under: "p", asks: "finished" } },
            done: { lane: "finished", why: "none", rides: { under: "p", asks: "finished" } },
            ready: { lane: "finished", why: "none", rides: { under: "p", asks: "finished" } },
            deep: { lane: "finished", why: "none", rides: { under: "works", asks: "finished" } },
        });
        expect(cardIn(places, "deep")).toBe("p");
        expect(cardIn(places, "ready")).toBe("p");
    });

    it("names who calls from under a conversation, however deep, and none that rides without calling", () => {
        const needs = { attention: { ...NO_ATTENTION, need: true } };
        const roster = [
            agent("p"),
            child("quiet", "p"),
            child("needs", "p", needs),
            child("deep", "quiet", needs),
            child("away", "p", { ...needs, archivedAt: 5 }),
            agent("other", needs),
        ];
        const places = placesOf(roster);
        expect(callersUnder(places, "p")).toEqual(["needs", "deep"]);
        expect(callersUnder(places, "quiet")).toEqual(["deep"]);
        expect(callersUnder(places, "deep")).toEqual([]);
        // The same ones that put its card in Attention, whoever is asked.
        expect(attentionCalls(roster).flatMap(({ id, card }) => (card === "p" ? [id] : []))).toEqual(["needs", "deep"]);
    });

    // What lets a long roster be placed a family at a time (the daemon's archive).
    it("places a card as it stands among the whole roster from the cards its kin's names reach, and those alone", () => {
        const run = (id: string, at: number, over: Partial<PlacedAgent> = {}) => agent(id, { origin: { automationId: "nightly" }, updatedAt: at, ...over });
        const asks = { status: "awaiting", attention: { ...NO_ATTENTION, question: true } } as const;
        const roster = [
            agent("p", { status: "running" }),
            child("c", "p", { status: "running" }),
            child("cc", "c", asks),
            // A review the parent opened on its child's child: the parent supervises it.
            child("review", "cc", { ...stopped, fresh: { of: "cc", by: "p" } }),
            child("orphan", "elsewhere", asks),
            child("sibling", "elsewhere"),
            // Runs of one automation ride the latest, and what each started rides with it.
            run("run1", 1, stopped),
            run("run2", 3),
            child("run1-child", "run1", asks),
            agent("a-nightly-9", { updatedAt: 2 }),
            agent("job1", { extension: { id: "acme.fixer", job: "fix" }, updatedAt: 1 }),
            agent("job2", { extension: { id: "acme.fixer", job: "fix" }, updatedAt: 2 }),
            agent("job3", { extension: { id: "acme.fixer", job: "scan" } }),
            agent("alone", asks),
            // Records naming each other as parents.
            child("ring1", "ring2"),
            child("ring2", "ring1"),
        ];
        const familyOf = (first: PlacedAgent): PlacedAgent[] => {
            const names = new Set([first.id, ...kinOf(first)]);
            const reached = (one: PlacedAgent) => [one.id, ...kinOf(one)].some((name) => names.has(name));
            for (let size = 0; size !== names.size; ) {
                size = names.size;
                roster.filter(reached).forEach((one) => [one.id, ...kinOf(one)].forEach((name) => names.add(name)));
            }
            return roster.filter(reached);
        };
        const places = placesOf(roster);
        expect(roster.map((one) => placesOf(familyOf(one)).get(one.id))).toEqual(roster.map((one) => places.get(one.id)));
        const families = new Set(roster.map((one) => familyOf(one).map(({ id }) => id).join(" ")));
        expect([...families]).toEqual(["p c cc review", "orphan sibling", "run1 run2 run1-child a-nightly-9", "job1 job2", "job3", "alone", "ring1 ring2"]);
    });

    // A spawned child's land goes into its parent's checkout, so no card asks the owner for it (2026-12-22); one the owner
    // presses keeps its card.
    it("stands a child apart for a land only where the land is the owner's", () => {
        const origin = { automationId: "nightly", provider: "schedule" };
        const places = placesOf([
            agent("p"),
            child("landing", "p", { status: "landing" }),
            agent("far", { runner: "rog" }),
            child("abroad", "far", { status: "ready" }),
            child("orphan", "gone", { status: "ready" }),
            agent("early", { status: "ready", origin }),
            agent("late", { origin, updatedAt: 2_000 }),
        ]);
        expect(Object.fromEntries(["landing", "abroad", "orphan", "early"].map((id) => [id, cardIn(places, id)]))).toEqual({
            landing: "p",
            abroad: "abroad",
            orphan: "orphan",
            early: "early",
        });
    });

    // 2026-12-26: a parent that had taken a child's work in by hand and landed it stood in Attention under the child's
    // "Land conflict". A land into the parent's checkout is the parent's to settle, before it finishes or in its reply.
    it("asks the owner nothing for a child's land its parent's checkout refused, and all it asked besides", () => {
        const refused = { status: "conflict", attention: { ...NO_ATTENTION, conflict: true }, updatedAt: 2_000 } as const;
        const broke = { landFailure: { reason: "fatal: refused", at: 1 }, updatedAt: 2_000 } as const;
        const asks = (parent: Partial<PlacedAgent>, over: Partial<PlacedAgent>) => placesOf([agent("p", parent), child("c", "p", over)]).get("c")?.rides?.asks;
        expect([asks({ status: "landed" }, refused), asks({ status: "landed" }, broke), asks({ status: "running" }, refused)]).toEqual(["finished", "finished", "finished"]);
        expect(attentionCalls([agent("p", { status: "landed" }), child("c", "p", refused)])).toEqual([]);
        // The turn that ended badly, or a permission, is asked as it would be with no land behind it.
        expect(asks({ status: "landed" }, { ...broke, status: "error" })).toBe("attention");
        expect(asks({ status: "landed" }, { ...refused, attention: { ...refused.attention, permission: true } })).toBe("attention");
        // Lands the owner has: into their own tree, where the parent's checkout is on another machine, and a session they opened.
        expect(asks({ status: "landed", runner: "rog" }, refused)).toBe("attention");
        expect(asks({ status: "landed" }, { ...refused, fresh: { of: "p" } })).toBe("attention");
    });

    // The four readings the phone's own rules had missed by 2026-12-21.
    it("reads work left open, an agent whose children work, an orchestrator's review and an automation's earlier run", () => {
        const origin = { automationId: "nightly", provider: "schedule" };
        const places = placesOf([
            agent("left", { attention: { ...NO_ATTENTION, leftOpen: true } }),
            agent("orchestrator", { subagents: { running: 2 } }),
            agent("work", { startedBy: "agent:orchestrator" }),
            child("review", "work", { status: "stopped", fresh: { of: "work", by: "orchestrator" }, updatedAt: 2_000 }),
            agent("early", { status: "error", origin }),
            agent("late", { origin, updatedAt: 2_000 }),
        ]);
        expect(places.get("left")).toEqual({ lane: "attention", why: "leftOpen" });
        expect(places.get("orchestrator")).toEqual({ lane: "active", why: "none" });
        expect(places.get("review")).toEqual({ lane: "attention", why: "stopped", rides: { under: "work", asks: "active" } });
        expect(places.get("early")).toEqual({ lane: "attention", why: "error", rides: { under: "late", asks: "finished" } });
    });

    it("keeps the daemon's word on a card over the rules of the client reading it", () => {
        const [parent, spent] = sent(agent("p"), child("c", "p", stopped));
        expect(spent?.board).toEqual({ lane: "attention", why: "limit", rides: { under: "p", asks: "attention" } });
        const said = { lane: "active", rides: { under: "p", asks: "finished" } } as const;
        expect(placesOf([parent!, { ...spent!, board: said }]).get("c")).toBe(said);
        expect(attentionCalls([parent!, { ...spent!, board: said }])).toEqual([]);
    });

    it("reads again by the rules only what a changed card touches", () => {
        const roster = sent(agent("p"), child("c", "p", stopped), agent("q"), child("d", "q", stopped));
        const places = placesOf(roster.map((card) => (card.id === "p" ? { ...card, status: "running", board: undefined } : card)));
        expect(places.get("p")).toEqual({ lane: "active", why: "none" });
        // Its parent works again, so the stop is its parent's news.
        expect(places.get("c")).toEqual({ lane: "attention", why: "limit", rides: { under: "p", asks: "active" } });
        expect(places.get("d")).toBe(roster[3]!.board);
    });

    it("stands a rider alone where the board lacks its card, or this reader's own words wait in it", () => {
        const roster = sent(agent("p"), child("c", "p"), child("deep", "c"));
        const narrowed = placesOf(roster.slice(1));
        expect(narrowed.get("c")).toEqual({ lane: "finished", why: "none" });
        expect(cardIn(narrowed, "deep")).toBe("c");
        expect(placesOf(roster.map((card) => (card.id === "c" ? { ...card, unsent: true } : card))).get("c")).toEqual({ lane: "finished", why: "none" });
    });

    it("moves a stack to the run that is the latest now", () => {
        const origin = { automationId: "nightly", provider: "schedule" };
        const roster = sent(agent("a", { origin }), agent("b", { origin, updatedAt: 2_000 }), agent("c", { origin, updatedAt: 3_000 }));
        expect(cardIn(placesOf(roster), "a")).toBe("c");
        const again = placesOf(roster.map((card) => (card.id === "b" ? { ...card, status: "running", startedAt: 9_000, board: undefined } : card)));
        expect(["a", "b", "c"].map((id) => cardIn(again, id))).toEqual(["b", "b", "b"]);
    });

    it("gives records naming each other as their parents one card between them", () => {
        const places = placesOf([child("a", "c"), child("b", "a"), child("c", "b"), child("tail", "b")]);
        expect(["a", "b", "c", "tail"].map((id) => cardIn(places, id))).toEqual(["a", "a", "a", "a"]);
    });

    it("hangs a filed child under its filed parent whatever it owes, asking nothing", () => {
        const places = placesOf([agent("p", { archivedAt: 1 }), child("ready", "p", { status: "ready", archivedAt: 1 }), child("spent", "p", { ...stopped, archivedAt: 1 })]);
        expect([places.get("ready")?.rides, places.get("spent")?.rides]).toEqual([
            { under: "p", asks: "finished" },
            { under: "p", asks: "finished" },
        ]);
    });
});

// A card shown with less on it than it has must not say through its lane what it leaves out.
test("a card shown with less on it is placed by what it shows, asking its family for no more", () => {
    const shown = { status: "idle", attention: NO_ATTENTION } as const;
    expect(placeShown(shown, { lane: "attention", rides: { under: "p", asks: "attention" } })).toEqual({ lane: "finished", why: "none", rides: { under: "p", asks: "finished" } });
    expect(placeShown({ ...shown, status: "running" }, { lane: "active", rides: { under: "p", asks: "attention" } })).toEqual({
        lane: "active",
        why: "none",
        rides: { under: "p", asks: "active" },
    });
    // What it asks of its family stays the daemon's word where it asks for less than its lane would.
    expect(placeShown({ ...shown, status: "error" }, { lane: "attention", rides: { under: "p", asks: "finished" } })).toEqual({
        lane: "attention",
        why: "error",
        rides: { under: "p", asks: "finished" },
    });
    expect(placeShown(shown, { lane: "attention" })).toEqual({ lane: "finished", why: "none" });
});

// The tab rings, and the Agents badge counts, only what the daemon would push to the same person: the conversations they
// took part in or follow, as much of each as they asked for; a card nobody took part in is the operators'.

const none = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false };
const asking = { status: `awaiting` as const, attention: { ...none, question: true }, updatedAt: 1_000 };
const ADA: Reader = { email: `ada@example.com`, operates: false };
const OWNER: Reader = { email: `own@example.com`, operates: true };

const fleet = [
    { id: `mine`, ...asking, owner: { email: `ada@example.com`, since: 1 } },
    { id: `bobs`, ...asking, owner: { email: `bob@example.com`, since: 1 } },
    { id: `joined`, ...asking, owner: { email: `bob@example.com`, since: 1 }, participants: [{ email: `ada@example.com`, since: 2, via: `answer` as const }] },
    { id: `muted`, ...asking, owner: { email: `ada@example.com`, since: 1 }, notify: [{ email: `ada@example.com`, level: `none` as const, at: 3 }] },
    { id: `program`, ...asking, startedBy: `token:deploy-bot` },
];

test("a reader hears the cards of what they took part in and did not turn off, and nothing of anyone else's", () => {
    expect(callsFor(fleet, ADA).map((call) => call.id)).toEqual([`mine`, `joined`]);
    expect(needsReader(fleet, [], ADA)).toBe(2);
});

test("a held wake waits on whoever runs the sandbox, and on nobody else", () => {
    const held = [{ id: `wake-1` }];
    expect([needsReader(fleet, held, OWNER), needsReader(fleet, held, ADA)]).toEqual([2, 2]);
});

// A subagent carries the owner its parent had, not the people who joined the parent since.
test("what a subagent asks is asked of the people on the card it rides under", () => {
    const family = [{ ...fleet[2]!, status: `running` as const, attention: none }, { id: `sub`, ...asking, startedBy: `agent:joined`, owner: { email: `bob@example.com`, since: 1 } }];
    expect([asksReader(family, ADA)(`sub`), asksReader(family, { ...ADA, email: `cy@example.com` })(`sub`)]).toEqual([true, false]);
});

// As on the daemon: a card nobody takes part in is an agent stopped for good unless they hear it. One whose only person
// turned it off has somebody, whose answer it is, also where that person is the one who runs the sandbox.
test("a card nobody took part in waits on whoever runs the sandbox, and one its person turned off on nobody", () => {
    expect(callsFor(fleet, OWNER).map((call) => call.id)).toEqual([`program`]);
    expect(callsFor(fleet, { ...ADA, operates: true }).map((call) => call.id)).toEqual([`mine`, `joined`, `program`]);
    expect(callsFor(fleet, { ...OWNER, operates: false })).toEqual([]);
});

test("the owner's own tools, signed in as nobody, hear everything", () => {
    expect(needsReader(fleet, [], EVERYONES)).toBe(5);
});

test("asking only for what waits on you keeps the cards and drops the finished turns", () => {
    const quiet = { owner: { email: `ada@example.com`, since: 1 }, notify: [{ email: `ada@example.com`, level: `asks` as const }] };
    expect(heardBy(quiet, ADA, `asks`)).toBe(true);
    expect(heardBy(quiet, ADA, `finished`)).toBe(false);
    // Following a conversation one took no part in hears all of it.
    expect(heardBy({ notify: [{ email: `ada@example.com`, level: `all` }] }, ADA, `finished`)).toBe(true);
});
