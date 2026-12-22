import { homeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { ProvenCaller } from "./auth.js";
import type { SandboxMetrics } from "@intentic/sandbox-contract/schemas/metrics";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import { framedEvent, framedMetrics, framedSubagents, type Provenance, refuseUnlessVisible, visibleTo } from "./fleet-scope.js";

// The two fences over the fleet, as pure rules: whose conversation counts as a guest's, what a fenced member may see
// of work that is not theirs, and which frames of the event stream reach either. The routes apply these; this pins
// what they apply. Which role cards that fence hands over is roles/role-reach.test.ts, since answering it
// costs a manifest read.

// Unfenced on purpose, so the ownership narrowing is pinned on its own; the two are independent rules. The roster
// refuses an unfenced guest (auth.ts MemberSchema), and `fencedGuest` below is the shape that actually exists.
const guest: ProvenCaller = { email: "Dee@Example.com", tier: "guest", methods: ["google"] };
const viewer: ProvenCaller = { email: "vic@example.com", tier: "viewer", methods: ["google"] };
// Fenced to one area; the fence rides on the row whatever the tier, so a collaborator carries one too.
const fenced: ProvenCaller = { email: "fay@example.com", tier: "collaborator", areas: ["support"], methods: ["google"] };

describe("visibleTo", () => {
    test("a guest sees what it owns or started, compared folded; nothing else", () => {
        expect(visibleTo(guest, { owner: { email: "dee@example.com" } })).toBe(true);
        expect(visibleTo(guest, { startedBy: "dee@example.com" })).toBe(true);
        expect(visibleTo(guest, { owner: { email: "ada@example.com" }, startedBy: "ada@example.com" })).toBe(false);
        // A wake nobody owns is still not the guest's.
        expect(visibleTo(guest, {})).toBe(false);
    });

    test("every other tier, and the owner's own tools, see the fleet whole", () => {
        expect(visibleTo(viewer, { owner: { email: "ada@example.com" } })).toBe(true);
        expect(visibleTo(undefined, {})).toBe(true);
    });

    test("a home conversation is its owner's and the sandbox owner's to see, no other member's", () => {
        const home: Provenance = { owner: { email: "ada@example.com" }, startedBy: "ada@example.com", home: true };
        const owner: ProvenCaller = { email: "own@example.com", tier: "owner", methods: ["google"] };
        const ada: ProvenCaller = { email: "Ada@Example.com", tier: "collaborator", methods: ["google"] };
        expect(visibleTo(ada, home)).toBe(true);
        expect(visibleTo(owner, home)).toBe(true);
        expect(visibleTo(viewer, home)).toBe(false);
        expect(visibleTo({ ...viewer, tier: "maintainer" }, home)).toBe(false);
        // Its subagents are ordinary work on the board.
        expect(visibleTo(viewer, { owner: { email: "ada@example.com" }, startedBy: "agent:home-1" })).toBe(true);
    });

    // Fencing the files and leaving the transcripts open would be a fence with a door in it: a conversation carries
    // whatever it read.
    test("a home-only member sees their home and the sessions it started or opened to judge, nothing else", () => {
        const bo: ProvenCaller = { email: "Bo@Example.com", tier: "guest", agents: "home", methods: ["google"] };
        const home = homeConversationId("bo@example.com");
        expect(visibleTo(bo, { owner: { email: "bo@example.com" }, startedBy: "bo@example.com", home: true })).toBe(true);
        expect(visibleTo(bo, { startedBy: `agent:${home}` })).toBe(true);
        expect(visibleTo(bo, { startedBy: "agent:sub-a", fresh: { by: home } })).toBe(true);
        // What they started under an access they no longer hold, and what their home's subagents started in turn, is not it.
        expect(visibleTo(bo, { owner: { email: "bo@example.com" }, startedBy: "bo@example.com" })).toBe(false);
        expect(visibleTo(bo, { startedBy: "agent:sub-a" })).toBe(false);
        expect(visibleTo(bo, { startedBy: `agent:${homeConversationId("ada@example.com")}` })).toBe(false);
        expect(visibleTo(bo, { owner: { email: "ada@example.com" }, home: true })).toBe(false);
    });

    test("a fenced member sees work behind their own areas, whoever started it", () => {
        expect(visibleTo(fenced, { owner: { email: "ada@example.com" }, areas: ["support"] })).toBe(true);
        expect(visibleTo(fenced, { owner: { email: "ada@example.com" }, areas: ["finance"] })).toBe(false);
        // Started by someone unfenced: it could have read anything, so it is not theirs to read back.
        expect(visibleTo(fenced, { owner: { email: "ada@example.com" } })).toBe(false);
        // Their own conversation is no exception; it is visible because its areas are theirs.
        expect(visibleTo(fenced, { owner: { email: "fay@example.com" } })).toBe(false);
    });

    test("both narrowings apply at once to a fenced guest", () => {
        const fencedGuest: ProvenCaller = { ...guest, areas: ["support"] };
        expect(visibleTo(fencedGuest, { owner: { email: "dee@example.com" }, areas: ["support"] })).toBe(true);
        // Theirs, but born wider than they hold.
        expect(visibleTo(fencedGuest, { owner: { email: "dee@example.com" }, areas: ["support", "finance"] })).toBe(false);
        // Within their areas, but somebody else's.
        expect(visibleTo(fencedGuest, { owner: { email: "ada@example.com" }, areas: ["support"] })).toBe(false);
    });

    test("the refusal is FORBIDDEN and names nobody", () => {
        expect(() => refuseUnlessVisible(guest, { owner: { email: "ada@example.com" } })).toThrow(/not one of your conversations/);
        expect(() => refuseUnlessVisible(guest, { owner: { email: "dee@example.com" } })).not.toThrow();
    });
});

// The registry as framedEvent reads it: which conversation an id is, if any.
const nowhere = (): Provenance | undefined => undefined;

describe("framedEvent", () => {
    const mine = { id: "c1", owner: { email: "dee@example.com" } };
    const theirs = { id: "c2", owner: { email: "ada@example.com" } };

    test("the roster frame keeps only the guest's own conversations", () => {
        const framed = framedEvent(guest, undefined, { kind: "agents", agents: [mine, theirs] as never, rev: 3 }, nowhere);
        expect(framed).toEqual({ kind: "agents", agents: [mine], rev: 3 } as never);
    });

    // A change frame is cut the same way, and still sent with nothing left in it: the reader follows its revision line.
    test("the roster's change frame keeps only the guest's own cards, and goes out even when none are", () => {
        const changed = { kind: "agentsChanged" as const, rev: 5, since: 3 };
        // SAFETY: framedEvent reads only a card's provenance, which is all these cards carry.
        expect(framedEvent(guest, undefined, { ...changed, agents: [mine, theirs] as never }, nowhere)).toEqual({
            ...changed,
            agents: [mine],
        } as never);
        // SAFETY: as above, provenance is all framedEvent reads of a card.
        expect(framedEvent(guest, undefined, { ...changed, agents: [theirs] as never }, nowhere)).toEqual({ ...changed, agents: [] });
    });

    // The registry builds one roster send for every listener (roster-sends.ts), carrying everyone's read markers; each
    // connection's frame is where it becomes that reader's own (scope/read-markers.ts).
    test("one roster send hands each reader their own read marker as `seenAt`, and nobody else's", () => {
        const owner: ProvenCaller = { email: "own@example.com", tier: "owner", methods: ["google"] };
        const max: ProvenCaller = { email: "max@example.com", tier: "writer", methods: ["google"] };
        const card = { ...mine, seenAt: 400, seenBy: { "vic@example.com": 300, "dee@example.com": 350 }, seenBefore: 100 };
        // SAFETY: framedEvent reads a card's provenance and its read markers, which is all this card carries.
        const sent = { kind: "agentsChanged" as const, rev: 7, since: 6, agents: [card] as never };
        // The read marker each reader's frame carries, and every read-marker key on it.
        const shown = (caller: ProvenCaller | undefined) => {
            const framed = framedEvent(caller, undefined, sent, nowhere);
            const agents = framed?.kind === "agentsChanged" ? framed.agents : [];
            return agents.map((agent) => ({ seenAt: agent.seenAt, keys: Object.keys(agent).filter((key) => key.startsWith("seen")) }));
        };
        expect(shown(owner)).toEqual([{ seenAt: 400, keys: ["seenAt"] }]);
        expect(shown(undefined)).toEqual([{ seenAt: 400, keys: ["seenAt"] }]);
        expect(shown(viewer)).toEqual([{ seenAt: 300, keys: ["seenAt"] }]);
        expect(shown(guest)).toEqual([{ seenAt: 350, keys: ["seenAt"] }]);
        // A member who never opened it since the markers split keeps the shared marker as the split found it.
        expect(shown(max)).toEqual([{ seenAt: 100, keys: ["seenAt"] }]);
        // The send itself is left whole for the next connection's frame.
        expect(card.seenBy).toEqual({ "vic@example.com": 300, "dee@example.com": 350 });
    });

    // A guest is fenced like anyone else and reads its own area, so its frames are cut to that fence rather than
    // dropped: dropping them would leave the tree it can open stale behind it.
    test("frames naming paths or repositories are cut to the fence, and kept whole for an unfenced tier", () => {
        const changed = { kind: "workspaceChanged" as const, paths: ["docs/pricing.md"] };
        expect(framedEvent(guest, ["support"], changed, nowhere)).toBeUndefined();
        expect(framedEvent(guest, ["support"], { kind: "reposChanged", repos: ["api"] }, nowhere)).toEqual({ kind: "reposChanged", repos: [] });
        expect(framedEvent(guest, ["support"], { kind: "workspaceChanged", paths: ["support/a.md"] }, nowhere)).toEqual({
            kind: "workspaceChanged",
            paths: ["support/a.md"],
        });
        expect(framedEvent(viewer, undefined, changed, nowhere)).toBe(changed);
        expect(framedEvent(undefined, undefined, changed, nowhere)).toBe(changed);
    });

    test("a fenced member's path frames are cut to their own folders, and dropped when nothing is left", () => {
        const fence = ["support"];
        expect(framedEvent(fenced, fence, { kind: "workspaceChanged", paths: ["support/a.md", "finance/b.csv"] }, nowhere)).toEqual({
            kind: "workspaceChanged",
            paths: ["support/a.md"],
        });
        expect(framedEvent(fenced, fence, { kind: "workspaceChanged", paths: ["finance/b.csv"] }, nowhere)).toBeUndefined();
    });

    // An empty batch already means "refetch the whole tree", and that refetch is itself fenced.
    test("a refetch-everything frame rides through a fence untouched", () => {
        const all = { kind: "workspaceChanged" as const, paths: [] };
        expect(framedEvent(fenced, ["support"], all, nowhere)).toBe(all);
    });

    test("repository frames keep the ones a fenced member holds, and the ones leading to them", () => {
        expect(framedEvent(fenced, ["support/tickets"], { kind: "refsChanged", repos: ["support", "finance"] }, nowhere)).toEqual({
            kind: "refsChanged",
            repos: ["support"],
        });
    });

    // The names say whose branch moved; telling a guest one of someone else's would say that conversation exists.
    test("a ref frame names the conversations whose refs moved only to a reader shown every one of them", () => {
        const moved = { kind: "refsChanged" as const, repos: ["support"], conversations: ["c-mine", "c-theirs"] };
        const agentOf = (id: string): Provenance | undefined =>
            id === "c-mine" ? { owner: { email: "dee@example.com" } } : id === "c-theirs" ? { owner: { email: "ada@example.com" } } : undefined;
        expect(framedEvent(viewer, undefined, moved, agentOf)).toEqual(moved);
        expect(framedEvent(guest, ["support"], moved, agentOf)).toEqual({ kind: "refsChanged", repos: ["support"] });
        expect(framedEvent(guest, ["support"], { ...moved, conversations: ["c-mine"] }, agentOf)).toEqual({ ...moved, conversations: ["c-mine"] });
        // One the registry no longer holds is named to nobody fenced: they read every review instead.
        expect(framedEvent(guest, ["support"], { ...moved, conversations: ["c-gone"] }, agentOf)).toEqual({ kind: "refsChanged", repos: ["support"] });
    });

    // The same cut the tree route makes: an admitted folder whole, one on the way down only toward what is admitted.
    test("tree changes keep what the fence admits and the way down to it, and nothing else", () => {
        const entry = (path: string) => ({ name: path.slice(path.lastIndexOf("/") + 1), path, type: "file" as const });
        const changed = {
            kind: "treeChanged" as const,
            from: 1,
            generation: 2,
            dirs: [
                { path: "", entries: [entry("finance"), entry("support"), entry("README.md")] },
                { path: "support/tickets", entries: [entry("support/tickets/a.md")] },
                { path: "finance", entries: [entry("finance/ledger.csv")] },
                { path: "support", entries: [entry("support/tickets"), entry("support/private")] },
            ],
            barren: ["finance/old", "support/tickets/empty"],
        };
        expect(framedEvent(fenced, ["support/tickets"], changed, nowhere)).toEqual({
            ...changed,
            dirs: [
                { path: "", entries: [entry("support")] },
                { path: "support/tickets", entries: [entry("support/tickets/a.md")] },
                { path: "support", entries: [entry("support/tickets")] },
            ],
            barren: ["support/tickets/empty"],
        });
        expect(framedEvent(viewer, undefined, changed, nowhere)).toBe(changed);
    });

    // A conversation's own copy is read only by whoever may read the conversation, so what changes in it is said only
    // to them, and only where their fence reaches; a conversation nobody can name is no one's to hear about.
    test("checkout changes reach those who may see the conversation, cut to their fence", () => {
        const changed = { kind: "checkoutChanged" as const, agent: "c-1", paths: ["support/a.md", "finance/b.csv"] };
        // Born in the support area, so a member fenced to it is shown the conversation; a guest who neither owns nor
        // started it is not.
        const adas = (id: string): Provenance | undefined =>
            id === "c-1" ? { owner: { email: "ada@example.com" }, startedBy: "ada@example.com", areas: ["support"] } : undefined;
        expect(framedEvent(guest, ["support"], changed, adas)).toBeUndefined();
        expect(framedEvent(viewer, undefined, changed, adas)).toBe(changed);
        expect(framedEvent(fenced, ["support"], changed, adas)).toEqual({ ...changed, paths: ["support/a.md"] });
        expect(framedEvent(fenced, ["support"], { ...changed, paths: ["finance/b.csv"] }, adas)).toBeUndefined();
        expect(framedEvent(viewer, undefined, { ...changed, agent: "c-2" }, adas)).toBeUndefined();
        expect(framedEvent(undefined, undefined, changed, nowhere)).toBe(changed);
    });

    test("heartbeats ride through untouched", () => {
        const beat = { kind: "heartbeat" as const, rev: 1 };
        expect(framedEvent(guest, undefined, beat, nowhere)).toBe(beat);
    });

    // Who is online is shared; which file a tab has open and which conversation it shows are places, cut like the rest.
    test("presence keeps everyone online but only the places the reader may see", () => {
        const conversations: Record<string, Provenance> = {
            support: { owner: { email: "ada@example.com" }, areas: ["support"] },
            finance: { owner: { email: "ada@example.com" }, areas: ["finance"] },
            dees: { owner: { email: "dee@example.com" }, areas: ["support"] },
        };
        const agentOf = (id: string): Provenance | undefined => conversations[id];
        const tab = (path: string, sessionId: string) => ({
            clientId: `t-${sessionId}`,
            email: "ada@example.com",
            tier: "owner" as const,
            idle: false,
            view: "workspace",
            path,
            sessionId,
        });
        const online = { clientId: "", email: "ada@example.com", tier: "owner" as const, idle: false, view: "workspace" };
        const frame = { kind: "presence" as const, users: [tab("finance/ledger.csv", "finance"), tab("support/faq.md", "support"), tab("support/faq.md", "gone")] };

        expect(framedEvent(fenced, ["support"], frame, agentOf)).toEqual({
            kind: "presence",
            users: [
                { ...online, clientId: "t-finance" },
                { ...online, clientId: "t-support", path: "support/faq.md", sessionId: "support" },
                // A conversation the registry no longer knows is nobody's to point at.
                { ...online, clientId: "t-gone", path: "support/faq.md" },
            ],
        });
        // A guest is shown only its own conversations, even inside its fence.
        const guests = framedEvent({ ...guest, areas: ["support"] }, ["support"], { kind: "presence", users: [tab("support/a.md", "dees"), tab("support/b.md", "support")] }, agentOf);
        expect(guests).toEqual({
            kind: "presence",
            users: [
                { ...online, clientId: "t-dees", path: "support/a.md", sessionId: "dees" },
                { ...online, clientId: "t-support", path: "support/b.md" },
            ],
        });
        // The owner's own tools see every place.
        expect(framedEvent(undefined, undefined, frame, agentOf)).toBe(frame);
    });
});

describe("framedMetrics", () => {
    const metrics: SandboxMetrics = {
        at: 1,
        sandbox: { cores: 2, memoryBytes: 1, memoryLimitBytes: 2, memoryRoom: { reservedBytes: 0, personNeedBytes: 1, stallPercent: 0, stallLimitPercent: 20 }, loadAverage: [0, 0, 0], processes: 5 },
        daemon: { rssBytes: 1, heapUsedBytes: 1 },
        sessions: {
            mine: { processes: 1, rssBytes: 10 },
            theirs: { processes: 1, rssBytes: 20 },
            support: { processes: 1, rssBytes: 30 },
            // Stamped, but not a conversation this registry holds: another daemon's, or one already archived.
            stray: { processes: 1, rssBytes: 40 },
        },
        roles: { agentRuntime: { processes: 4, rssBytes: 100 } },
        unattributed: { daemon: { processes: 1, rssBytes: 1 }, shared: { processes: 0, rssBytes: 0 }, unstamped: { processes: 0, rssBytes: 0, programs: [] } },
        processTotal: { processes: 5, rssBytes: 101 },
    };
    const registry: Record<string, Provenance> = {
        mine: { owner: { email: "dee@example.com" } },
        theirs: { owner: { email: "ada@example.com" } },
        support: { owner: { email: "ada@example.com" }, areas: ["support"] },
    };
    const agentOf = (id: string): Provenance | undefined => registry[id];

    test("a guest is told of its own conversations only; the sandbox-wide figures stay whole", () => {
        const framed = framedMetrics(guest, metrics, agentOf);
        expect(framed.sessions).toEqual({ mine: { processes: 1, rssBytes: 10 } });
        expect(framed.sandbox).toEqual(metrics.sandbox);
        expect(framed.roles).toEqual({ agentRuntime: { processes: 4, rssBytes: 100 } });
    });

    test("a fenced member is told of the work behind their own areas", () => {
        expect(Object.keys(framedMetrics(fenced, metrics, agentOf).sessions)).toEqual(["support"]);
    });

    test("a conversation the registry does not know is left out even for a caller who sees the fleet whole", () => {
        expect(Object.keys(framedMetrics(viewer, metrics, agentOf).sessions)).toEqual(["mine", "theirs", "support"]);
        expect(Object.keys(framedMetrics(undefined, metrics, agentOf).sessions)).toEqual(["mine", "theirs", "support"]);
    });

    // A card left out of the caller's frame still holds its memory: it moves to the rest, so the cards a caller sees and
    // the rest still add up to the whole, without saying whose the hidden work is.
    test("what a caller is not told of is summed into the rest, so the frame still adds up", () => {
        const withRest: SandboxMetrics = {
            ...metrics,
            sessions: { ...metrics.sessions, theirs: { processes: 1, rssBytes: 20, swapBytes: 5, cpuPercent: 12.5 } },
            unattributed: {
                daemon: { processes: 1, rssBytes: 1, swapBytes: 0 },
                shared: { processes: 0, rssBytes: 0, swapBytes: 0 },
                unstamped: { processes: 0, rssBytes: 0, swapBytes: 0, programs: [] },
            },
            processTotal: { processes: 5, rssBytes: 101, swapBytes: 5 },
        };
        const framed = framedMetrics(guest, withRest, agentOf);
        expect(framed.unattributed?.hidden).toEqual({ processes: 3, rssBytes: 90, swapBytes: 5, cpuPercent: 12.5 });
        expect(framed.processTotal).toEqual(withRest.processTotal);
        const shown = [...Object.values(framed.sessions), framed.unattributed?.daemon, framed.unattributed?.hidden].filter((each) => each !== undefined);
        expect(shown.reduce((sum, each) => sum + each.rssBytes + (each.swapBytes ?? 0), 0)).toBe(106);
        // Nothing hidden from a caller who sees every conversation the registry knows, but the stray one.
        expect(framedMetrics(viewer, withRest, agentOf).unattributed?.hidden).toEqual({ processes: 1, rssBytes: 40, swapBytes: 0 });
    });
});

describe("framedSubagents", () => {
    const registry = new Map<string, Provenance>([
        ["mine", { owner: { email: "dee@example.com" } }],
        ["theirs", { owner: { email: "ada@example.com" } }],
        ["support", { owner: { email: "ada@example.com" }, areas: ["support"] }],
    ]);
    const agentOf = (id: string): Provenance | undefined => registry.get(id);
    // One subagent under each parent, the in-process and spawned kinds alike, and one whose parent nobody holds.
    const sessions: SubagentSession[] = [
        { id: "call-1", kind: "subagent", conversationId: "mine", status: "running", startedAt: 1, activityAt: 1 },
        { id: "sub-2", kind: "spawned", conversationId: "theirs", status: "running", startedAt: 1, activityAt: 1 },
        { id: "call-3", kind: "subagent", conversationId: "support", status: "completed", startedAt: 1, activityAt: 2, endedAt: 2 },
        { id: "call-4", kind: "subagent", conversationId: "stray", status: "running", startedAt: 1, activityAt: 1 },
    ];
    const ids = (framed: readonly SubagentSession[]): string[] => framed.map((session) => session.id);

    test("tells a caller only of the subagents conversations it may see started", () => {
        expect(ids(framedSubagents(guest, sessions, agentOf))).toEqual(["call-1"]);
        expect(ids(framedSubagents(fenced, sessions, agentOf))).toEqual(["call-3"]);
    });

    test("leaves out one whose parent the registry does not know, even for a caller who sees the fleet whole", () => {
        expect(ids(framedSubagents(viewer, sessions, agentOf))).toEqual(["call-1", "sub-2", "call-3"]);
        expect(ids(framedSubagents(undefined, sessions, agentOf))).toEqual(["call-1", "sub-2", "call-3"]);
    });
});
