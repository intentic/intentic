import type { TurnProfile } from "@intentic/sandbox-contract/schemas/agent";
import { IN_MEMORY } from "@intentic/base/sqlite";
import { openConversationsDb } from "../../../store/conversations-db.js";
import { beginTurn } from "../../actor/conversation-actors.testing.js";
import { fleetStoreOver, memoryFleet } from "../agents-registry.testing.js";
import type { StoredProfile } from "../agents-store.js";
import { conversationEntry } from "../agents-store.testing.js";
import { openedOnPick, pickOnceMoved, repointedEntry } from "./pick-entries.js";
import type { StandingPick } from "./standing-pick.js";

// A person's pick on its conversation's entry: written, drawn on the card, spent by the turn that was routed past it and
// by no other, and kept across a restart.

const T0 = 1_700_000_000_000;
const ID = "c1";
const ON_A: StoredProfile = { provider: "claude", harness: "native", account: "acct-a" };
const TO_B = { agent: "claude", harness: "native", account: "acct-b" } as const;
const pickOfB: StandingPick = { provider: "claude", harness: "native", account: "acct-b", at: T0 };

describe("the record a turn opens on", () => {
    const pinnedB = { ...ON_A, account: "acct-b", accountPin: { account: "acct-b", at: T0 } };
    test.each<[string, StandingPick | undefined, { readonly profile: TurnProfile; readonly pickSeen?: number }, { readonly profile: StoredProfile; readonly pick: StandingPick | undefined }]>([
        ["no pick: as it was", undefined, { profile: {} }, { profile: ON_A, pick: undefined }],
        ["the turn takes the picked account: already moved there, and pinned", pickOfB, { profile: TO_B, pickSeen: T0 }, { profile: pinnedB, pick: undefined }],
        ["the turn names another account: spent, and nothing moved", pickOfB, { profile: { account: "acct-c" }, pickSeen: T0 }, { profile: ON_A, pick: undefined }],
        ["the turn names another provider: spent, and nothing moved", pickOfB, { profile: { agent: "codex", harness: "native" }, pickSeen: T0 }, { profile: ON_A, pick: undefined }],
        // Its own record is written by `begin` as for any turn; only a pick of the same runtime moves the record first.
        [
            "a pick of another provider: spent, and nothing moved",
            { provider: "codex", harness: "native", account: "cx-1", at: T0 },
            { profile: { agent: "codex", harness: "native", account: "cx-1" }, pickSeen: T0 },
            { profile: ON_A, pick: undefined },
        ],
        ["a pick the turn never saw stays for the next one", pickOfB, { profile: {}, pickSeen: T0 - 1 }, { profile: ON_A, pick: pickOfB }],
        ["a turn routed before any pick was made leaves it standing", pickOfB, { profile: {} }, { profile: ON_A, pick: pickOfB }],
    ])("%s", (_name, pick, turn, opened) => {
        expect(openedOnPick({ profile: ON_A, ...(pick === undefined ? {} : { pick }) }, turn)).toEqual(opened);
    });
});

test.each<[string, StandingPick | undefined, { readonly at: number } | undefined, StandingPick | undefined]>([
    ["a person's move is their newer word on the same provider", pickOfB, { at: T0 + 1 }, { ...pickOfB, account: "acct-c" }],
    ["a person's move takes back a pick of another provider", { provider: "codex", harness: "native", at: T0 }, { at: T0 + 1 }, undefined],
    ["the sandbox's own move says nothing of the next turn", pickOfB, undefined, pickOfB],
    ["with no pick standing there is none to change", undefined, { at: T0 + 1 }, undefined],
])("moving the conversation to an account of its provider: %s", (_name, pick, pin, after) => {
    expect(pickOnceMoved({ profile: ON_A, ...(pick === undefined ? {} : { pick }) }, "acct-c", pin)).toEqual(after);
});

test("an account that merged into another is renamed in the record and the pick alike", () => {
    const entry = conversationEntry({ id: ID, profile: ON_A, pick: pickOfB });
    expect(repointedEntry(entry, "acct-a", "acct-z")).toMatchObject({ profile: { account: "acct-z" }, pick: { account: "acct-b" } });
    expect(repointedEntry(entry, "acct-b", "acct-z")).toMatchObject({ profile: { account: "acct-a" }, pick: { account: "acct-z" } });
    // The same entry where it names neither, so nothing is written for it.
    expect(repointedEntry(entry, "acct-q", "acct-z")).toBe(entry);
});

const ranOnA = async (fleet: ReturnType<typeof memoryFleet>, sessionId = "s-1"): Promise<void> => {
    await beginTurn(fleet.conversations, { conversationId: ID, prompt: "go", isolated: false, profile: { agent: "claude", harness: "native", account: "acct-a" } }, T0);
    fleet.conversations.send(ID, { kind: "frame", frame: { kind: "session", sessionId, account: "acct-a" } }, T0);
    await fleet.conversations.send(ID, { kind: "settle" }, T0).settled;
};

describe("a pick on a conversation", () => {
    test("is drawn on the card from the moment it is made until the turn routed past it begins", async () => {
        const fleet = memoryFleet();
        await ranOnA(fleet);
        expect(fleet.agents.get(ID)).not.toHaveProperty("picked");
        const updatedAt = fleet.agents.get(ID)?.updatedAt;
        expect((await fleet.agents.pick(ID, TO_B, T0 + 5))?.picked).toEqual(TO_B);
        // Choosing is not activity: the card keeps its place on the board.
        expect(fleet.agents.get(ID)?.updatedAt).toBe(updatedAt);

        // Begun by a turn that was routed before the pick: it is not this turn's.
        await beginTurn(fleet.conversations, { conversationId: ID, prompt: "a", isolated: false, profile: {} }, T0 + 6);
        expect(fleet.agents.get(ID)?.picked).toEqual(TO_B);
        // Its session frame binds the account it ran on, over the record and never over the pick.
        fleet.conversations.send(ID, { kind: "frame", frame: { kind: "session", sessionId: "s-1", account: "acct-a" } }, T0 + 7);
        await fleet.conversations.send(ID, { kind: "settle" }, T0 + 8).settled;
        expect(fleet.agents.entry(ID)?.profile.account).toBe("acct-a");
        expect(fleet.agents.get(ID)?.picked).toEqual(TO_B);

        const standing = fleet.agents.entry(ID)?.pick;
        await beginTurn(fleet.conversations, { conversationId: ID, prompt: "b", isolated: false, profile: TO_B, ...(standing === undefined ? {} : { pickSeen: standing.at }) }, T0 + 9);
        expect(fleet.agents.get(ID)).not.toHaveProperty("picked");
        expect(fleet.agents.entry(ID)).not.toHaveProperty("pick");
        // The record moved with it, pinned as a person's choice, and the session went along.
        expect(fleet.agents.entry(ID)).toMatchObject({ profile: { account: "acct-b", accountPin: { account: "acct-b", at: T0 + 5 } }, sessionId: "s-1" });
    });

    test("survives a restart, on the card and for the next turn", async () => {
        const db = openConversationsDb(IN_MEMORY);
        const before = memoryFleet(fleetStoreOver(db));
        await before.agents.init();
        await ranOnA(before);
        await before.agents.pick(ID, { agent: "codex", harness: "native", model: "gpt-6", effort: "high" }, T0 + 5);

        const after = memoryFleet(fleetStoreOver(db));
        await after.agents.init();
        expect(after.agents.get(ID)?.picked).toEqual({ agent: "codex", harness: "native", model: "gpt-6", effort: "high" });
        expect(after.agents.entry(ID)?.pick).toEqual({ provider: "codex", harness: "native", model: "gpt-6", effort: "high", at: T0 + 5 });
    });

    test("is nothing to a conversation the sandbox does not have", async () => {
        expect(await memoryFleet().agents.pick("nobody", TO_B, T0)).toBeUndefined();
    });
});
