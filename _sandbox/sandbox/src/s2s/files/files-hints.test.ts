import { S2sGrantsSchema } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { areasDocument } from "../../areas/areas-store.js";
import type { ContactRow } from "../contacts/contacts-store.js";
import { until } from "../s2s.testing.js";
import type { OutboxDraft, OutboxEntry } from "../messages/outbox.js";
import { createFilesHints, HINT_GAP_MS } from "./files-hints.js";

// A contact hears `files.changed` when something under a folder it is shared moved, once however many changes, and a
// person's contacts when that person's access here changed; nothing for a path no contact is shared.

const row = (id: string, folders: string[] | undefined, scope: ContactRow["scope"] = { kind: "sandbox" }): ContactRow =>
    unstubbed<ContactRow>("row", { id, state: "accepted", scope, grants: S2sGrantsSchema.parse(folders === undefined ? {} : { files: { folders } }) });

const hintsOver = (rows: readonly ContactRow[]) => {
    const clock = { at: 0 };
    const sent: string[] = [];
    const waiting: OutboxEntry[] = [];
    const hints = createFilesHints({
        contacts: { list: async () => rows },
        outbox: {
            enqueue: async (draft: OutboxDraft) => {
                sent.push(draft.contact.id);
                waiting.push(unstubbed<OutboxEntry>("entry", { contact: draft.contact.id, state: "waiting", payload: draft.payload }));
                return { id: `e${sent.length}` };
            },
            list: async () => waiting,
        },
        logger: { warn: () => undefined },
        now: () => clock.at,
    });
    // Each step a gap apart, unless a test says otherwise.
    const later = (): void => {
        waiting.splice(0);
        clock.at += HINT_GAP_MS;
    };
    return { hints, sent, waiting, clock, later };
};

test("a path under a shared folder, or a folder above it, tells that contact once until its notice is delivered", async () => {
    const { hints, sent, later } = hintsOver([row("docs", ["docs/handbook"]), row("sales", ["sales"]), row("none", undefined)]);
    await hints.changed(["elsewhere/a.md", "docs/other.md"]);
    expect(sent).toEqual([]);
    await hints.changed(["docs/handbook/a.md"]);
    await hints.changed(["docs/handbook/b.md"]);
    expect(sent).toEqual(["docs"]);
    later();
    // A folder above the shared one moved: everything under it may have.
    await hints.changed(["docs"]);
    await hints.changed(["sales/q1/plan.md"]);
    expect(sent).toEqual(["docs", "docs", "sales"]);
});

test("a batch too large to name, or the areas file, tells every contact shared files", async () => {
    const { hints, sent, later } = hintsOver([row("docs", ["docs"]), row("sales", ["sales"]), row("none", undefined)]);
    await hints.changed([]);
    expect(sent).toEqual(["docs", "sales"]);
    later();
    await hints.changed([areasDocument.path]);
    expect(sent).toEqual(["docs", "sales", "docs", "sales"]);
});

test("a person's access changing tells that person's own contacts alone", async () => {
    const { hints, sent } = hintsOver([row("ada", ["docs"], { kind: "person", person: "ada@acme.test" }), row("max", ["docs"], { kind: "person", person: "max@acme.test" }), row("sandbox", ["docs"])]);
    await hints.personChanged("Ada@Acme.test");
    expect(sent).toEqual(["ada"]);
});

test("a contact told moments ago hears again once the gap has passed, not before, and only once", async () => {
    const { hints, sent, waiting, clock } = hintsOver([row("docs", ["docs"])]);
    await hints.changed(["docs/a.md"]);
    waiting.splice(0);
    clock.at += HINT_GAP_MS / 2;
    await hints.changed(["docs/b.md"]);
    await hints.changed(["docs/c.md"]);
    expect(sent).toEqual(["docs"]);
    clock.at += HINT_GAP_MS;
    await until("the held notice goes", () => sent.length === 2, HINT_GAP_MS);
    expect(sent).toEqual(["docs", "docs"]);
    hints.stop();
});
