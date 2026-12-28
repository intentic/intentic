import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { ProvenCaller } from "../auth.js";
import { opt } from "../../opt.js";
import type { Social } from "../../conversations/registry/agents-store.js";
import { type MarkedSummary, markedSeen, OWNER_READER, ownSeen, readerOf, seenAtOf } from "./read-markers.js";
import { OWNER_REACH } from "../actor.js";

// Each person's own unread badge: what one person's open moves, what everyone else keeps, and how a record from when the
// marker was shared reads after the update without lighting a badge that was dark.

const owner: ProvenCaller = { email: "Ada@Example.com", tier: "owner", methods: ["google"] };
const bea: ProvenCaller = { email: "Bea@Example.com", tier: "collaborator", methods: ["google"] };
const cy: ProvenCaller = { email: "cy@example.com", tier: "guest", areas: ["support/"], methods: ["google"] };
const BEA = readerOf(bea);
const CY = readerOf(cy);

// A record from before the markers split: one `seenAt`, which everybody shared.
const shared = (seenAt?: number): Social => ({ reactions: [], ...opt("seenAt", seenAt) });

describe("readerOf", () => {
    test("the owner and the owner's own tools are one reader; anyone else is their folded address", () => {
        expect(readerOf(owner)).toEqual(OWNER_READER);
        expect(readerOf(OWNER_REACH)).toEqual(OWNER_READER);
        expect(BEA).toEqual({ email: "bea@example.com" });
        expect(CY).toEqual({ email: "cy@example.com" });
    });
});

describe("read markers", () => {
    test("a record from before the split reads the same for everybody, so the update lights no badge", () => {
        const before = shared(100);
        expect(seenAtOf(before, OWNER_READER)).toBe(100);
        expect(seenAtOf(before, BEA)).toBe(100);
        expect(seenAtOf(before, CY)).toBe(100);
    });

    test("the owner's open moves only the owner's marker; every member keeps the shared one as it stood", () => {
        const opened = markedSeen(shared(100), OWNER_READER, 200);
        expect(opened).toEqual({ reactions: [], seenAt: 200, seenBy: {}, seenBefore: 100 });
        expect(seenAtOf(opened, OWNER_READER)).toBe(200);
        expect(seenAtOf(opened, BEA)).toBe(100);
        // A second open by the owner never moves what the members fell back to.
        expect(seenAtOf(markedSeen(opened, OWNER_READER, 300), BEA)).toBe(100);
    });

    test("a member's open moves only their own marker, and freezes the shared one for the others", () => {
        const opened = markedSeen(shared(100), BEA, 300);
        expect(opened).toEqual({ reactions: [], seenAt: 100, seenBy: { "bea@example.com": 300 }, seenBefore: 100 });
        expect(seenAtOf(opened, BEA)).toBe(300);
        expect(seenAtOf(opened, OWNER_READER)).toBe(100);
        expect(seenAtOf(opened, CY)).toBe(100);
        // Then the owner opens it: the members' fallback stays where the split found it.
        const both = markedSeen(opened, OWNER_READER, 400);
        expect([seenAtOf(both, OWNER_READER), seenAtOf(both, BEA), seenAtOf(both, CY)]).toEqual([400, 300, 100]);
        // And a guest opens it: only the guest's marker moves.
        const all = markedSeen(both, CY, 500);
        expect([seenAtOf(all, OWNER_READER), seenAtOf(all, BEA), seenAtOf(all, CY)]).toEqual([400, 300, 500]);
    });

    test("a conversation nobody ever opened is unread for everyone but whoever opens it", () => {
        const opened = markedSeen(shared(), BEA, 300);
        expect(opened).toEqual({ reactions: [], seenBy: { "bea@example.com": 300 } });
        expect(seenAtOf(opened, BEA)).toBe(300);
        expect(seenAtOf(opened, OWNER_READER)).toBeUndefined();
        expect(seenAtOf(opened, CY)).toBeUndefined();
    });
});

describe("ownSeen", () => {
    const card = (marks: Partial<MarkedSummary>): MarkedSummary => ({
        id: "c1",
        status: "idle",
        provider: "claude",
        harness: "native",
        updatedAt: 1,
        attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false, need: false },
        ...marks,
    });

    test("each caller is handed their own marker as `seenAt`, and nobody's else crosses the wire", () => {
        const marked = card({ seenAt: 400, seenBy: { "bea@example.com": 300 }, seenBefore: 100 });
        const keys = (shown: AgentSummary) => Object.keys(shown).filter((key) => key.startsWith("seen"));
        expect(ownSeen(owner, marked).seenAt).toBe(400);
        expect(ownSeen(OWNER_REACH, marked).seenAt).toBe(400);
        expect(ownSeen(bea, marked).seenAt).toBe(300);
        expect(ownSeen(cy, marked).seenAt).toBe(100);
        expect([owner, OWNER_REACH, bea, cy].map((caller) => keys(ownSeen(caller, marked)))).toEqual([
            ["seenAt"],
            ["seenAt"],
            ["seenAt"],
            ["seenAt"],
        ]);
        // Nobody had ever opened it: nothing to hand anyone.
        expect(keys(ownSeen(bea, card({ seenBy: {} })))).toEqual([]);
    });

    test("a card no person-by-person marker reached is handed over as it is, its shared marker everybody's", () => {
        const legacy = card({ seenAt: 100 });
        expect(ownSeen(bea, legacy)).toBe(legacy);
    });
});
