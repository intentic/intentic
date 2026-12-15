import { serialLock, startPeriodic } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import type { S2sMirrorStatus } from "@intentic/sandbox-contract/schemas/s2s";
import type { Logger } from "pino";
import { opt } from "../../opt.js";
import { contactServerName } from "../contacts/contact-mounts.js";
import type { ContactRow, ContactsStore } from "../contacts/contacts-store.js";
import type { MirrorRecord, MirrorStore } from "./mirror-store.js";
import { clearMirror, type MirrorSyncDeps, stalled, type Synced, syncMirror } from "./mirror-sync.js";
import { MIRRORS_DIR } from "./mirror-tree.js";

/* EVERY CONTACT'S MIRROR, kept (2026-12-14), the mirroring side: which contacts get one, when each syncs, and what the
 * Messages tab and the contact's tools are told of it.
 * - A contact gets a mirror while it is accepted and says it shares files with this sandbox (`theirGrants.files`); a
 *   person-scoped contact only while that person owns this sandbox, since a mirror on the reference shelf is read by
 *   every unfenced turn here and those files are that person's alone to read (else `held-back`, and its tools reach the
 *   files by call). A contact that stops qualifying has its mirror emptied (mirror-sync.ts clearMirror) and forgotten.
 * - A mirror syncs at boot, when the contact's terms change, a second after it says its files moved (`files.changed`),
 *   right after this sandbox changed them through it, when asked (`sync_files`), and on a sweep: every ten minutes after
 *   a sync that did not finish, every hour otherwise, so a notice lost on the way costs at most an hour.
 * - One sync runs at a time across every contact; asks for a contact already waiting its turn join that wait. */

const HINT_DEBOUNCE_MS = 1000;
const RECONCILE_DEBOUNCE_MS = 1000;
const SWEEP_MS = 10 * 60_000;
const SOON_MS = 10 * 60_000;
const LATER_MS = 60 * 60_000;
// Syncs run again in a row while files keep moving over there mid-sync: past this, the sweep picks it up.
const AGAIN_MAX = 3;

export interface ContactMirrorsDeps extends MirrorSyncDeps {
    readonly store: MirrorStore;
    readonly contacts: () => Pick<ContactsStore, "list" | "get">;
    readonly ownerEmail: () => Promise<string | undefined>;
    readonly logger: Pick<Logger, "info" | "warn">;
    // Told whenever a mirror's status moved, for the Messages tab.
    readonly changed: () => void;
}

export interface ContactMirrors {
    // A contact's mirror as it stands, from memory: for a view or a tool's words.
    readonly status: (contactId: string) => S2sMirrorStatus | undefined;
    // Syncs it now (after whatever runs), answering its status after.
    readonly sync: (contactId: string) => Promise<S2sMirrorStatus | undefined>;
    // Its files moved over there: syncs it a second from now.
    readonly request: (contactId: string) => void;
    // The contacts moved: each is weighed against its mirror a second from now.
    readonly reconcile: () => void;
    // Reads the records, syncs every mirror once and starts the sweep; answers the stop.
    readonly start: () => () => void;
}

type Wanted = "mirror" | "held-back" | undefined;

const MIRROR_PREFIX = `${MIRRORS_DIR}/`;

// The folder name a record's mirror is in, read back only when it is one plain name under refs/mirrors.
const dirNameOf = (record: MirrorRecord | undefined): string | undefined => {
    const dir = record?.status.dir;
    const name = dir?.startsWith(MIRROR_PREFIX) === true ? dir.slice(MIRROR_PREFIX.length) : undefined;
    return name === undefined || name === "" || name.includes("/") || name.startsWith(".") ? undefined : name;
};

const sameGrant = (record: MirrorRecord | undefined, row: ContactRow): boolean => JSON.stringify(record?.grant) === JSON.stringify(row.theirGrants?.files);

// The mirrors' records in memory, read from the store once, and when each contact last tried a sync.
interface Book {
    readonly deps: ContactMirrorsDeps;
    readonly records: Map<string, MirrorRecord>;
    readonly triedAt: Map<string, number>;
    readonly load: () => Promise<void>;
}

const bookOf = (deps: ContactMirrorsDeps): Book => {
    const records = new Map<string, MirrorRecord>();
    let loaded: Promise<void> | undefined;
    return {
        deps,
        records,
        triedAt: new Map(),
        load: () => {
            loaded ??= deps.store.list().then((held) => {
                for (const record of held) {
                    records.set(record.contact, record);
                }
            });
            return loaded;
        },
    };
};

const wantsOf = async (deps: Pick<ContactMirrorsDeps, "ownerEmail">, row: ContactRow | undefined): Promise<Wanted> => {
    if (row?.state !== "accepted" || row.theirGrants?.files === undefined) {
        return undefined;
    }
    if (row.scope.kind === "sandbox") {
        return "mirror";
    }
    const owner = await deps.ownerEmail();
    return owner !== undefined && owner.toLowerCase() === row.scope.person.toLowerCase() ? "mirror" : "held-back";
};

const keep = async (book: Book, record: MirrorRecord): Promise<void> => {
    book.records.set(record.contact, record);
    await book.deps.store.put(record);
    book.deps.changed();
};

// A contact that no longer gets a mirror: emptied, and its record forgotten.
const forget = async (book: Book, contactId: string, held: MirrorRecord): Promise<void> => {
    const dir = dirNameOf(held);
    const reverted = dir === undefined ? 0 : await clearMirror(book.deps, dir, held.files);
    book.records.delete(contactId);
    await book.deps.store.remove(contactId);
    book.deps.changed();
    book.deps.logger.info({ contact: contactId, reverted }, "contact: a mirror of shared files removed");
};

// A person-scoped contact whose person does not own this sandbox: its mirror emptied, the record saying why.
const holdBack = async (book: Book, row: ContactRow, held: MirrorRecord | undefined): Promise<void> => {
    const dir = dirNameOf(held);
    if (dir !== undefined) {
        await clearMirror(book.deps, dir, held?.files ?? {});
    }
    await keep(book, { contact: row.id, ...opt("grant", row.theirGrants?.files), files: {}, status: { state: "held-back", files: 0, bytes: 0 } });
};

// A free folder name for a new mirror: the contact's tool server name, never another mirror's.
const dirFor = (book: Book, row: ContactRow): string => {
    const taken = new Set([...book.records.values()].filter((record) => record.contact !== row.id).map((record) => dirNameOf(record)));
    const base = contactServerName(row);
    let name = base;
    for (let at = 2; taken.has(name); at += 1) {
        name = `${base}-${at}`;
    }
    return name;
};

const mirror = async (book: Book, row: ContactRow, held: MirrorRecord | undefined): Promise<Synced> => {
    const dir = dirNameOf(held) ?? dirFor(book, row);
    if (held !== undefined) {
        book.records.set(row.id, { ...held, status: { ...held.status, state: "syncing" } });
        book.deps.changed();
    }
    try {
        return await syncMirror(book.deps, { row, dir, held });
    } catch (error) {
        const why = errorMessage(error);
        book.deps.logger.warn({ contact: row.id, err: error }, "contact: syncing a mirror of shared files failed");
        return { record: stalled(row, held, "failed", why), again: false };
    }
};

// One contact brought in line: answers whether something moved over there mid-sync, so another is due.
const runOnce = async (book: Book, contactId: string): Promise<boolean> => {
    await book.load();
    book.triedAt.set(contactId, book.deps.now());
    const row = await book.deps.contacts().get(contactId);
    const held = book.records.get(contactId);
    const wanted = await wantsOf(book.deps, row);
    if (row === undefined || wanted === undefined) {
        if (held !== undefined) {
            await forget(book, contactId, held);
        }
        return false;
    }
    if (wanted === "held-back") {
        await holdBack(book, row, held);
        return false;
    }
    const synced = await mirror(book, row, held);
    await keep(book, synced.record);
    if (synced.record.status.state !== held?.status.state) {
        book.deps.logger.info({ contact: contactId, ...synced.record.status }, "contact: a mirror of shared files synced");
    }
    return synced.again;
};

// Every contact against its mirror: queues the ones new, changed in terms, or gone.
const weigh = async (book: Book, enqueue: (contactId: string) => void): Promise<void> => {
    await book.load();
    const rows = await book.deps.contacts().list();
    for (const row of rows) {
        const held = book.records.get(row.id);
        const wanted = await wantsOf(book.deps, row);
        const kept = held === undefined ? undefined : held.status.state === "held-back" ? "held-back" : "mirror";
        if (wanted !== kept || (wanted !== undefined && !sameGrant(held, row))) {
            enqueue(row.id);
        }
    }
    const ids = new Set(rows.map((row) => row.id));
    for (const contactId of book.records.keys()) {
        if (!ids.has(contactId)) {
            enqueue(contactId);
        }
    }
};

// The sweep: every mirror not tried lately, sooner after one that did not finish.
const sweep = async (book: Book, enqueue: (contactId: string) => void): Promise<void> => {
    await weigh(book, enqueue);
    const now = book.deps.now();
    for (const [contactId, record] of book.records) {
        const every = ["unreachable", "failed", "syncing"].includes(record.status.state) ? SOON_MS : LATER_MS;
        if (record.status.state !== "held-back" && now - (book.triedAt.get(contactId) ?? 0) >= every) {
            enqueue(contactId);
        }
    }
};

// One sync at a time across every contact; a contact already waiting its turn is joined, never queued twice.
const syncQueue = (book: Book): ((contactId: string) => Promise<void>) => {
    const queued = new Map<string, Promise<void>>();
    const one = serialLock();
    return (contactId) => {
        const waiting = queued.get(contactId);
        if (waiting !== undefined) {
            return waiting;
        }
        const run = one(async () => {
            queued.delete(contactId);
            // Something moved over there mid-sync: once more, at most AGAIN_MAX times in a row.
            let again = 0;
            while ((await runOnce(book, contactId)) && again < AGAIN_MAX) {
                again += 1;
            }
        }).catch((error: Error) => book.deps.logger.warn({ contact: contactId, err: error }, "contact: keeping a mirror of shared files failed"));
        queued.set(contactId, run);
        return run;
    };
};

export const createContactMirrors = (deps: ContactMirrorsDeps): ContactMirrors => {
    const book = bookOf(deps);
    const queue = syncQueue(book);
    const enqueue = (contactId: string): void => {
        void queue(contactId);
    };
    const hints = new Map<string, NodeJS.Timeout>();
    let reconciling: NodeJS.Timeout | undefined;
    const quietly = (work: Promise<void>): void => {
        void work.catch((error: Error) => deps.logger.warn({ err: error }, "contact: weighing the mirrors of shared files failed"));
    };
    const later = (ms: number, run: () => void): NodeJS.Timeout => setTimeout(run, ms).unref();
    return {
        status: (contactId) => book.records.get(contactId)?.status,
        sync: async (contactId) => {
            await queue(contactId);
            return book.records.get(contactId)?.status;
        },
        request: (contactId) => {
            clearTimeout(hints.get(contactId));
            hints.set(
                contactId,
                later(HINT_DEBOUNCE_MS, () => {
                    hints.delete(contactId);
                    enqueue(contactId);
                }),
            );
        },
        reconcile: () => {
            clearTimeout(reconciling);
            reconciling = later(RECONCILE_DEBOUNCE_MS, () => quietly(weigh(book, enqueue)));
        },
        start: () => {
            // At boot every mirror syncs once: a notice sent while this sandbox was down is caught up here.
            quietly(
                book.load().then(async () => {
                    for (const row of await deps.contacts().list()) {
                        if ((await wantsOf(deps, row)) !== undefined) {
                            enqueue(row.id);
                        }
                    }
                    await weigh(book, enqueue);
                }),
            );
            // allow(product-polling): the one way back for a mirror whose notice was lost, or whose sandbox did not answer
            // when it came: nothing on this side moves when the other sandbox comes back.
            const sweeping = startPeriodic({ warmupMs: SWEEP_MS, everyMs: SWEEP_MS, run: async () => sweep(book, enqueue), onError: (error) => deps.logger.warn({ err: error }, "contact: weighing the mirrors of shared files failed") });
            return () => {
                sweeping.dispose();
                clearTimeout(reconciling);
                for (const hint of hints.values()) {
                    clearTimeout(hint);
                }
            };
        },
    };
};
