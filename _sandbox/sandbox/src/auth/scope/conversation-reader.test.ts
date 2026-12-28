import type { Caller } from "../auth.js";
import { conversationReader, readsEverything, seesWholeFleet } from "./conversation-reader.js";
import type { Provenance } from "../fleet-scope.js";
import { homeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { Services } from "../../composition.js";
import { conversationTurnReader } from "./turn-reader.js";
import { OWNER_REACH, type Reach } from "../actor.js";

// One guest's own conversation, one fenced to finance, one started by somebody unfenced; `pruned` is a conversation the
// registry no longer knows.
const conversations = new Map<string, Provenance>([
    ["guest-own", { startedBy: "gus@example.com", areas: ["finance/"] }],
    ["finance", { startedBy: "fay@example.com", areas: ["finance/"] }],
    ["everywhere", { startedBy: "owner@example.com" }],
]);
const ids = [...conversations.keys(), "pruned", undefined];
const readable = (caller: Reach): (string | undefined)[] => {
    const reads = conversationReader(caller, (id) => conversations.get(id));
    return ids.filter((id) => reads(id));
};
const member = (role: Caller["tier"]): Caller => ({ email: `${role}@example.com`, tier: role });

test("the owner, a maintainer and the owner's own tools read every conversation, and words tied to none", () => {
    expect(readable(OWNER_REACH)).toEqual(ids);
    expect(readable(member("owner"))).toEqual(ids);
    expect(readable(member("maintainer"))).toEqual(ids);
    expect([OWNER_REACH, member("owner"), member("maintainer")].every(readsEverything)).toBe(true);
});

test("anyone else reads only conversations the roster shows them, never words tied to none", () => {
    expect(readable(member("viewer"))).toEqual(["guest-own", "finance", "everywhere"]);
    expect(readable({ ...member("writer"), areas: ["finance/"] })).toEqual(["guest-own", "finance"]);
    expect(readable({ email: "gus@example.com", tier: "guest", areas: ["finance/"] })).toEqual(["guest-own"]);
});

test("only an unfenced member who is not a guest sees the whole fleet", () => {
    expect(seesWholeFleet(member("viewer"))).toBe(true);
    expect(seesWholeFleet({ ...member("viewer"), areas: ["finance/"] })).toBe(false);
    expect(seesWholeFleet({ email: "gus@example.com", tier: "guest", areas: ["finance/"] })).toBe(false);
});

// (2026-12-25) A turn's people were read off the roster by tier and areas alone, so a home-only person's assistant was
// refused the very sessions it had started, which that person is shown.
test("a turn reads as its people do: a home-only person's reads what their home started, and nobody else's", async () => {
    const home = homeConversationId("bo@example.com");
    const agents: Record<string, { identity: object; social: object }> = {
        [home]: { identity: { home: true, startedBy: "bo@example.com", people: ["bo@example.com"] }, social: { owner: { email: "bo@example.com" } } },
        "sub-1": { identity: { startedBy: `agent:${home}` }, social: {} },
        "ada-1": { identity: { startedBy: "ada@example.com" }, social: { owner: { email: "ada@example.com" } } },
    };
    // SAFETY: the reader asks these three for an entry's provenance, the roster and the owner, and nothing else.
    const services = {
        agents: { entry: (id: string) => agents[id] },
        members: { list: async () => [{ email: "bo@example.com", tier: "guest", agents: "home" }] },
        ownerEmail: async () => "ada@example.com",
    } as unknown as Pick<Services, "agents" | "members" | "ownerEmail">;
    const reads = await conversationTurnReader(services, home);
    expect([home, "sub-1", "ada-1", undefined].filter((id) => reads(id))).toEqual([home, "sub-1"]);
});
