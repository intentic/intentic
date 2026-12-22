import type { S2sIdentity } from "../identity/s2s-identity.js";
import type { OutboxEntry, S2sOutbox, Settled } from "../messages/outbox.js";
import type { ContactRow, ContactsStore } from "./contacts-store.js";

// WHAT THIS SANDBOX TELLS ITS CONTACTS OF ITSELF: `identity.rotated`, its document as it stands, sent when its key changed
// and (2026-12-22) when its host did: another public URL, another zone, the same volumes started somewhere else. A contact
// follows either by the key (contact-whereabouts.ts). Each contact's row keeps the host it last took word of, so a move is
// told once, at the first boot after it, and told again at a later one to a contact that did not take it.

export interface AnnouncementsDeps {
    readonly contacts: Pick<ContactsStore, "list" | "change">;
    readonly outbox: Pick<S2sOutbox, "enqueue" | "list">;
    readonly identity: () => Pick<S2sIdentity, "document">;
    readonly hostProblem: (host: string) => string | undefined;
    readonly now: () => number;
}

export interface Announcements {
    // To every contact but a blocked one: this sandbox's key changed.
    readonly rotation: () => Promise<void>;
    // To every contact not told of the host this sandbox is at now.
    readonly move: () => Promise<void>;
    // What a send came to: one that carried the document and landed told its contact.
    readonly settled: (entry: OutboxEntry, settled: Settled) => Promise<void>;
}

// How long after a contact refused word of a move it is not told again.
const RETOLD_AFTER_MS = 24 * 60 * 60 * 1000;

// The kinds that carry this sandbox's document, filled in as it stands when each is sealed.
const TELLING: ReadonlySet<string> = new Set(["contact.request", "contact.accept", "identity.rotated"]);

const letGo = (row: ContactRow): boolean => row.notices.some((notice) => notice.kind === "removed");

export const createAnnouncements = (deps: AnnouncementsDeps): Announcements => {
    const tell = async (rows: readonly ContactRow[]): Promise<void> => {
        const document = await deps.identity().document();
        for (const row of rows) {
            await deps.outbox.enqueue({ contact: row, payload: { kind: "identity.rotated", document } });
        }
    };
    return {
        rotation: async () => tell((await deps.contacts.list()).filter((row) => row.state !== "blocked")),
        move: async () => {
            const { host } = await deps.identity().document();
            const rows = (await deps.contacts.list()).filter((row) => row.state !== "blocked" && row.toldHost !== host && !letGo(row));
            // A host nobody else can reach (a local daemon's own) is no place to send them.
            if (rows.length === 0 || deps.hostProblem(host) !== undefined) {
                return;
            }
            const under = (await deps.outbox.list()).filter(
                (entry) => entry.payload.kind === "identity.rotated" && (entry.state === "waiting" || deps.now() - (entry.endedAt ?? entry.firstAt) < RETOLD_AFTER_MS),
            );
            await tell(rows.filter((row) => !under.some((entry) => entry.contact === row.id)));
        },
        settled: async (entry, settled) => {
            if (settled.state !== "sent" || !TELLING.has(entry.payload.kind)) {
                return;
            }
            const { host } = await deps.identity().document();
            await deps.contacts.change(entry.contact, (held) => (held.toldHost === host ? undefined : { ...held, toldHost: host }));
        },
    };
};
