import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import { keySetFor } from "@intentic/sandbox-contract/protocol/s2s/s2s.testing";
import { signIdentity } from "@intentic/sandbox-contract/s2s";
import { type ContactPairNeed, S2sGrantsSchema } from "@intentic/sandbox-contract/schemas/s2s";
import type { ContactRow } from "../../../s2s/contacts/contacts-store.js";
import { contactPairNeed } from "./contact-pair-need.js";

// One of the owner's own sandboxes, asked for by their name for it and paired from the card by the editor: the need is
// met by the contact that pairing made, whichever of their sandboxes it was.

const row = (name: string, over: Partial<ContactRow> = {}): ContactRow => {
    const id = name.toLowerCase().replaceAll(" ", "-");
    const host = `${id}.acme.example`;
    return {
        id: `c-${id}`,
        address: host,
        document: signIdentity({ sandbox: id, name, host, domains: [], issuedAt: 1 }, keySetFor(id)),
        scope: { kind: "sandbox" },
        state: "accepted",
        grants: S2sGrantsSchema.parse({}),
        notices: [],
        origin: "paired",
        createdAt: 1,
        updatedAt: 1,
        ...over,
    };
};

const SUBJECT: ContactPairNeed = { kind: "contact-pair", sandbox: "ops-box" };
const NEED: Need = { id: "need-1", conversationId: "conv-1", subject: SUBJECT, title: "", status: "open", createdAt: 1, updatedAt: 1 };
const context = { conversationId: "conv-1", standing: undefined };
const by = { email: "owner@acme.test", maintainer: true } as const;
const kindOver = (rows: ContactRow[]) => contactPairNeed({ contacts: async () => rows, zone: () => undefined });

test("the card is raised under the name asked for, and met once that sandbox is a contact, however its name is written", async () => {
    const rows: ContactRow[] = [];
    const kind = kindOver(rows);
    expect(await kind.resolve(SUBJECT, context)).toEqual({ kind: "raise", subject: SUBJECT, title: "Make ops-box a contact" });
    expect(await kind.check(NEED)).toBeUndefined();

    // Filed under the name it gives itself, "Ops box", where the agent wrote "ops-box".
    rows.push(row("Ops box"));
    expect(await kind.check(NEED)).toMatchObject({ result: expect.stringContaining("ops-box") });
    expect(await kind.resolve(SUBJECT, context)).toMatchObject({ kind: "met" });
});

test("a yes names the contact the pairing made, also when another sandbox was picked than the one asked for", async () => {
    const kind = kindOver([row("Billing")]);
    expect(await kind.answer(NEED, { kind: "approve", contact: "c-billing" }, by)).toMatchObject({ status: "met", result: expect.stringContaining("Billing") });
});

test("a yes that made no contact is refused, as is one naming a contact nobody accepted or one person's own", async () => {
    const kind = kindOver([row("Waiting", { state: "pending-in" }), row("Mine", { scope: { kind: "person", person: "ada@acme.test" } })]);
    for (const contact of [undefined, "c-gone", "c-waiting", "c-mine"]) {
        expect(await kind.answer(NEED, { kind: "approve", ...(contact === undefined ? {} : { contact }) }, by)).toMatchObject({ refused: expect.stringContaining("No contact was made") });
    }
});

test("two contacts answering to one name settle nothing by themselves", async () => {
    expect(await kindOver([row("Ops box"), row("Ops box", { id: "c-other" })]).check(NEED)).toBeUndefined();
});
