import { actsForInvitee, type InviteeDeps } from "./invitee-turns.js";
import type { ChainEntry } from "./principal-chain.js";

// Pins whose conversations run in the jail because of whom they act for: everyone but the owner and Full access, the
// conversation's parents' people included, and a bot by its steward.

const OWNER = "owner@example.com";

const deps = (entries: Record<string, ChainEntry>, overrides: Partial<InviteeDeps> = {}): InviteeDeps & { readonly reads: string[] } => {
    const reads: string[] = [];
    return {
        reads,
        ownerEmail: async () => OWNER,
        members: {
            list: async () => {
                reads.push("members");
                return [
                    { email: "Max@Example.com", tier: "maintainer" },
                    { email: "cole@example.com", tier: "collaborator" },
                    { email: "vi@example.com", tier: "viewer" },
                ];
            },
        },
        services: {
            list: async () => {
                reads.push("services");
                return [
                    { id: "nightly", steward: "max@example.com" },
                    { id: "helper", steward: "cole@example.com" },
                ];
            },
        },
        entry: (id) => entries[id],
        ...overrides,
    };
};

const conversation = (people: readonly string[], extra: Partial<ChainEntry["identity"]> = {}): ChainEntry => ({ identity: { people: [...people], ...extra }, social: {} });

test("the owner's own conversation, or one nobody has written in, reads no roster and is not jailed", async () => {
    const d = deps({ mine: conversation([OWNER.toUpperCase()]) });
    expect(await actsForInvitee(d, "mine")).toBe(false);
    expect(await actsForInvitee(d, undefined)).toBe(false);
    expect(d.reads).toEqual([]);
});

test("a conversation acting for Full access alone is not jailed; one with anyone below it is", async () => {
    const d = deps({ ops: conversation([OWNER, "max@example.com"]), shared: conversation([OWNER, "cole@example.com"]), watched: conversation(["vi@example.com"]) });
    expect(await actsForInvitee(d, "ops")).toBe(false);
    expect(await actsForInvitee(d, "shared")).toBe(true);
    expect(await actsForInvitee(d, "watched")).toBe(true);
});

test("someone the roster no longer names counts as an invitee", async () => {
    expect(await actsForInvitee(deps({ old: conversation(["gone@example.com"]) }), "old")).toBe(true);
});

test("the person asking for the turn now counts before the conversation latches them", async () => {
    const d = deps({ mine: conversation([OWNER]) });
    expect(await actsForInvitee(d, "mine", { people: ["cole@example.com"] })).toBe(true);
    expect(await actsForInvitee(d, "mine", { people: ["max@example.com"] })).toBe(false);
});

test("a child conversation carries its parent's people", async () => {
    const d = deps({ parent: conversation(["cole@example.com"]), child: conversation([OWNER], { startedBy: "agent:parent" }) });
    expect(await actsForInvitee(d, "child")).toBe(true);
});

test("a bot counts by its steward, and a bot that no longer exists counts as an invitee", async () => {
    const d = deps({ night: conversation([], { services: ["nightly"] }), help: conversation([], { services: ["helper"] }), lost: conversation([], { services: ["gone"] }) });
    expect(await actsForInvitee(d, "night")).toBe(false);
    expect(await actsForInvitee(d, "help")).toBe(true);
    expect(await actsForInvitee(d, "lost")).toBe(true);
    expect(await actsForInvitee(d, undefined, { services: ["helper"] })).toBe(true);
});

test("before an owner is bound nobody can have been invited, so nothing is jailed for it", async () => {
    const d = deps({ early: conversation(["someone@example.com"]) }, { ownerEmail: async () => undefined });
    expect(await actsForInvitee(d, "early")).toBe(false);
    expect(d.reads).toEqual([]);
});
