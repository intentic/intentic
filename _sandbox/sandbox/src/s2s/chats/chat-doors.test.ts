import type { S2sGrantsInput } from "@intentic/sandbox-contract/schemas/s2s";
import { S2sGrantsSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import type { Caller } from "../../auth/auth.js";
import type { Services } from "../../composition.js";
import type { PersistedAgent } from "../../conversations/registry/agents-store.js";
import { conversationEntry } from "../../conversations/registry/agents-store.testing.js";
import { clearTurnTaint, createTurnTaint, publishTurnTaint } from "../../guard/turn-taint.js";
import type { ContactRow } from "../contacts/contacts-store.js";
import { answersItsContact, chatDoorsOf, contactTaintSource } from "./chat-doors.js";

// Which chat a contact may name here, and when an answer to it is let go in a turn its own words started.

const ADA = "ada@acme.dev";
const entries = new Map<string, PersistedAgent>(
    [
        conversationEntry({ id: "wrote", identity: { startedBy: ADA } }),
        conversationEntry({ id: "plain", identity: { startedBy: ADA } }),
        { ...conversationEntry({ id: "archived", identity: { startedBy: ADA } }), archivedAt: 1 },
        { ...conversationEntry({ id: "private", identity: { startedBy: ADA } }), seal: { since: 1, readers: [{ email: ADA }] } },
    ].map((entry) => [entry.id, entry]),
);
const doors = chatDoorsOf(() =>
    unstubbed<Pick<Services, "agents" | "turns" | "members" | "ownerEmail" | "config" | "logger">>("services", {
        agents: unstubbed<Services["agents"]>("agents", { entry: (id) => entries.get(id) }),
    }),
);

const contact = (grants: S2sGrantsInput = {}, over: Partial<ContactRow> = {}): ContactRow =>
    unstubbed<ContactRow>("contact", {
        id: "c1",
        name: "shinobi",
        address: "sandbox-2.example.com",
        scope: { kind: "sandbox" },
        origin: "paired",
        grants: S2sGrantsSchema.parse(grants),
        ...over,
    });

const refusal = async (chat: string, row: ContactRow, as?: Caller, wrote = chat === "wrote") => doors.refusal(row, chat, as, async () => wrote);

test("a contact reaches the chats that wrote to it, and by its grant any other on the board that is private to nobody", async () => {
    expect(await refusal("wrote", contact())).toBeUndefined();
    expect(await refusal("plain", contact())).toContain("reaches only the chats here that wrote to it");
    expect(await refusal("plain", contact({ chats: "named" }))).toBeUndefined();
    expect(await refusal("private", contact({ chats: "named" }))).toBe(await refusal("no-such-chat", contact({ chats: "named" })).then((said) => said?.replace("no-such-chat", "private")));
    expect(await refusal("archived", contact({ chats: "named" }), undefined, true)).toContain("is archived here");
});

test("a contact whose messages reach no chat names none, not even one that wrote to it", async () => {
    expect(await refusal("wrote", contact({ chats: "off" }))).toContain("reach no chat here");
    // Nor one that may not write here at all.
    expect(await refusal("wrote", contact({ message: false, chats: "named" }))).toContain("reach no chat here");
});

test("a person's contact names that person's own chats alone", async () => {
    const hers = contact({}, { scope: { kind: "person", person: ADA } });
    const ada: Caller = { email: ADA, tier: "collaborator", agents: "run" };
    expect(await refusal("plain", hers, ada)).toBeUndefined();
    expect(await refusal("plain", hers, { ...ada, email: "gus@acme.dev" })).toContain("has no chat plain of their own");
    expect(await refusal("no-such-chat", hers, ada)).toContain("has no chat no-such-chat of their own");
    expect(await refusal("archived", hers, ada)).toContain("has no chat archived of their own");
    expect(await refusal("plain", hers, { email: ADA, tier: "viewer" })).toContain("may not do that here");
    expect(await refusal("plain", contact({ chats: "off" }, { scope: { kind: "person", person: ADA } }), ada)).toContain("reach no chat here");
});

test("an answer goes back unheld only to a contact the owner paired, whose own message is what the turn took in", () => {
    const paired = contact();
    const live = (source: string): boolean => {
        publishTurnTaint("wrote", createTurnTaint(source));
        return answersItsContact("wrote", paired);
    };
    expect(live(contactTaintSource(paired))).toBe(true);
    expect(live("a fetched page")).toBe(false);
    expect(live(contactTaintSource(contact({}, { address: "sandbox-3.example.com" })))).toBe(false);
    publishTurnTaint("wrote", createTurnTaint(contactTaintSource(paired)));
    expect(answersItsContact("wrote", contact({}, { origin: "request" }))).toBe(false);
    clearTurnTaint("wrote");
});
