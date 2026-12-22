import { errorMessage } from "@intentic/base/errors";
import { canonicalJson, classifyIdentityChange, normalizeAddress, type ResolvedAddress, type ResolveRefusal } from "@intentic/sandbox-contract/s2s";
import { S2S_ENVELOPE_MAX_AHEAD_MS, type S2sContactNotice, type SandboxIdentity } from "@intentic/sandbox-contract/schemas/s2s";
import type { Logger } from "pino";
import { opt } from "../../opt.js";
import type { S2sOutbox } from "../messages/outbox.js";
import { cleared, type ContactRow, type ContactsStore, continuityOf, foundAt, pinnedOf } from "./contacts-store.js";

// WHERE A CONTACT IS NOW (2026-12-22). A contact is the key pinned for it; its host and domains only say where to find
// that key, and a sandbox given another zone, another public URL or another domain keeps its key. So a document that
// follows from the pinned key is followed wherever it is served: `follow` files it, `learn` weighs one the contact sent
// about itself, and `locate` goes looking for a contact that stopped answering where it was.
//
// Two rules keep that from handing a contact to somebody else. An address never vouches for a key: a new one is taken only
// when the pinned key, or its recovery key, signed for it, and one that nothing signed for holds the contact for a person
// (`hold`). And a key's own word is not enough for a new host: the host itself must serve that key, so a contact's messages
// are never turned towards a sandbox that did not ask for them. Documents are public, so one kept from before can be served
// by whoever holds an old address next: found by looking, rather than named by the key just now, an older one than the
// pinned one is left alone.

export interface WhereaboutsDeps {
    readonly store: Pick<ContactsStore, "list" | "change">;
    readonly outbox: Pick<S2sOutbox, "kickContact">;
    readonly resolve: (address: string) => Promise<ResolvedAddress>;
    readonly now: () => number;
    readonly logger: Pick<Logger, "info" | "warn">;
}

// A document fetched from its own host just now: the address it was asked for at, and whether the key itself just named
// that place (an envelope, a session, a person's typed address), rather than this sandbox having gone looking.
export interface Served {
    readonly address: string;
    readonly named: boolean;
}

// How many moves a contact's notices keep, so one that moves daily does not fill its row.
const MOVES_KEPT = 10;

const hostOf = (document: Pick<SandboxIdentity, "host">): string => normalizeAddress(document.host) ?? document.host;

const names = (document: SandboxIdentity, address: string): boolean => hostOf(document) === address || document.domains.includes(address);

/** Whether the far side could not be asked now, so asking again later may answer otherwise. */
export const transient = (code: ResolveRefusal): boolean => code === "unreachable" || code === "dns";

const withNotices = (row: ContactRow, added: readonly S2sContactNotice[]): S2sContactNotice[] => {
    const notices = [...row.notices, ...added];
    const moves = notices.filter((notice) => notice.kind === "moved");
    const dropped = new Set(moves.slice(0, Math.max(0, moves.length - MOVES_KEPT)));
    return notices.filter((notice) => !dropped.has(notice));
};

/**
 * The row with another document pinned in place of its own: its address kept while that document names it, else where the
 * document was confirmed, else its host; the recovery key and the vouched sandbox id that went with the old one gone.
 */
export const repinned = (row: ContactRow, document: SandboxIdentity, confirmed?: string): ContactRow => {
    const { recovery: _recovery, vouchedSandbox, ...rest } = row;
    const address = [row.address, ...(confirmed === undefined ? [] : [confirmed])].find((each) => names(document, each)) ?? hostOf(document);
    return { ...rest, document, address, ...opt("vouchedSandbox", document.sandbox === row.document.sandbox ? vouchedSandbox : undefined) };
};

/**
 * A row after a document that verified, whose key the pinned one is or vouched for: the document and its address pinned,
 * what moved said in its notices, a hold on its key lifted. The row itself when nothing changes, or when the document may
 * not be followed: another key's, at a host it was not fetched from, or one from before the pinned one.
 */
export const followed = (row: ContactRow, document: SandboxIdentity, served: Served | undefined, at: number): ContactRow => {
    const continuity = continuityOf(row, document);
    const sameKey = continuity === "same-key";
    const elsewhere = hostOf(document) !== hostOf(row.document);
    const older = sameKey && served?.named === false && document.issuedAt + S2S_ENVELOPE_MAX_AHEAD_MS < row.document.issuedAt;
    if (continuity === undefined || older || (elsewhere && served === undefined)) {
        return row;
    }
    const { recovery } = pinnedOf(row);
    const next = {
        ...repinned(row, document, served?.address),
        ...opt("recovery", sameKey && recovery !== document.recovery ? recovery : undefined),
        ...(row.state === "key-changed" ? { state: row.heldFrom ?? ("accepted" as const) } : {}),
    };
    if (row.state !== "key-changed" && next.address === row.address && canonicalJson(document) === canonicalJson(row.document)) {
        return row;
    }
    const notices: S2sContactNotice[] = [
        ...(continuity === "same-key" ? [] : [{ kind: continuity, at, from: row.document.fingerprint, to: document.fingerprint, seen: false }]),
        ...(next.address === row.address ? [] : [{ kind: "moved" as const, at, from: row.address, to: next.address, seen: false }]),
    ];
    return { ...cleared(next, row.state === "key-changed" ? ["pending", "heldFrom"] : []), notices: withNotices(row, notices), updatedAt: at };
};

// What waits for a contact goes the moment it can: never awaited, since the send that found it may be what asked.
const kick = (deps: WhereaboutsDeps, id: string): void => {
    void deps.outbox.kickContact(id).catch((error: Error) => deps.logger.warn({ err: error, contact: id }, "s2s contacts: sending what waited for a contact failed"));
};

const reachedOtherwise = (before: ContactRow, after: ContactRow): boolean =>
    hostOf(before.document) !== hostOf(after.document) || before.document.fingerprint !== after.document.fingerprint || before.state !== after.state;

/**
 * Follows a verified document on every contact it belongs to: the row asked about, and any other route to the same sandbox
 * (a person's own beside the sandbox's). Answers that row as it now stands. A blocked contact is left as it was blocked.
 */
export const follow = async (deps: WhereaboutsDeps, row: ContactRow, document: SandboxIdentity, served?: Served): Promise<ContactRow> => {
    let current = row;
    for (const each of await deps.store.list()) {
        if (each.state === "blocked" || continuityOf(each, document) === undefined) {
            continue;
        }
        let before = each;
        const changed = await deps.store.change(each.id, (held) => {
            before = held;
            const next = held.state === "blocked" ? held : followed(held, document, served, deps.now());
            return next === held ? undefined : next;
        });
        if (each.id === row.id) {
            current = changed ?? before;
        }
        if (changed !== undefined && reachedOtherwise(before, changed)) {
            deps.logger.info({ contact: each.id, from: before.address, to: changed.address, key: changed.document.fingerprint }, "s2s contacts: followed to where, and under which key, it is now");
            kick(deps, each.id);
        }
    }
    return current;
};

/** Holds a contact at whose address another key answers, one nothing it was pinned to vouched for, until a person trusts it. */
export const hold = async (deps: WhereaboutsDeps, row: ContactRow, document: SandboxIdentity): Promise<void> => {
    const held = await deps.store.change(row.id, (now) =>
        now.state === "blocked" || now.document.fingerprint !== row.document.fingerprint || (now.state === "key-changed" && now.pending?.fingerprint === document.fingerprint)
            ? undefined
            : { ...now, state: "key-changed", pending: document, ...opt("heldFrom", now.state === "key-changed" ? now.heldFrom : now.state), updatedAt: deps.now() },
    );
    if (held !== undefined) {
        deps.logger.warn({ contact: row.id, address: row.address, from: row.document.fingerprint, to: document.fingerprint }, "s2s contacts: a key changed with no proof");
    }
};

/** Lifts the hold on a contact whose own pinned key just spoke: whoever answers at its old address is not it. */
export const release = async (deps: WhereaboutsDeps, row: ContactRow): Promise<ContactRow> => {
    const released = await deps.store.change(row.id, (held) =>
        held.state === "key-changed" ? { ...cleared(held, ["pending", "heldFrom"]), state: held.heldFrom ?? "accepted", updatedAt: deps.now() } : undefined,
    );
    if (released !== undefined) {
        kick(deps, row.id);
    }
    return released ?? row;
};

// What came of a document a contact sent about itself: the row as it stands, and why it was not followed, if it was not;
// `later` when its new host did not answer, which sending it again may put right.
export interface Learned {
    readonly row: ContactRow;
    readonly problem?: { readonly why: string; readonly later: boolean };
}

/** Takes in the document a contact sent about itself, under a signature already checked: a new host is asked for it first. */
export const learn = async (deps: WhereaboutsDeps, row: ContactRow, document: SandboxIdentity): Promise<Learned> => {
    const unfollowed = (why: string, later = false): Learned => {
        deps.logger.warn({ contact: row.id, why }, "s2s contacts: a document a contact sent was not pinned");
        return { row, problem: { why, later } };
    };
    const change = classifyIdentityChange(pinnedOf(row), document);
    if (change.kind === "invalid" || change.kind === "unproven") {
        return unfollowed(change.kind === "invalid" ? `it does not verify: ${change.reason}` : "it carries a key the pinned one did not vouch for");
    }
    if (hostOf(document) === hostOf(row.document)) {
        return { row: await follow(deps, row, document) };
    }
    const resolved = await deps.resolve(document.host);
    if (!resolved.ok) {
        return unfollowed(resolved.message, transient(resolved.code));
    }
    return continuityOf(row, resolved.document) === undefined
        ? unfollowed(`${resolved.host} serves another key`)
        : { row: await follow(deps, row, resolved.document, { address: resolved.address, named: true }) };
};

// Why a contact is looked for: nothing answered where it was, or something did that holds no key of its.
export type Lost = "silent" | "not-it";

export interface Whereabouts {
    // The contact where it is now, once found somewhere other than where the row says; undefined when it was not.
    readonly locate: (row: ContactRow, lost: Lost) => Promise<ContactRow | undefined>;
}

export interface LocateDeps extends WhereaboutsDeps {
    // The addresses the platform's directory holds for a key (directory/directory-platform.ts); absent, none is asked.
    readonly listedAt?: ((fingerprint: string) => Promise<readonly string[]>) | undefined;
}

// How often one contact is looked for at most: a send to one that is only asleep is retried far more often than this, and
// the platform counts each question to its directory against this sandbox's searches.
const LOCATE_EVERY_MS = 60 * 60 * 1000;
// How many addresses the directory names are asked, at most.
const LISTED_MAX = 3;

/**
 * Looks for lost contacts: at the own domains last known for them, whose records name the host they are at now, and at
 * what the platform's directory holds for their key, each believed only as far as the document it serves follows from the
 * pinned key. Where another sandbox answers at the old host and nothing better is found, the contact is held for a person.
 */
export const createWhereabouts = (deps: LocateDeps): Whereabouts => {
    const looks = new Map<string, { readonly at: number; readonly found: Promise<ContactRow | undefined> }>();

    const listedAt = async (fingerprint: string): Promise<readonly string[]> => {
        const listed = await deps.listedAt?.(fingerprint).catch((error: Error) => {
            deps.logger.warn({ err: error }, "s2s contacts: the directory could not be asked where a contact is");
            return [];
        });
        return (listed ?? []).slice(0, LISTED_MAX);
    };

    const look = async (row: ContactRow, lost: Lost): Promise<ContactRow | undefined> => {
        const host = hostOf(row.document);
        const asked = new Set<string>();
        let usurper: SandboxIdentity | undefined;
        const at = async (raw: string): Promise<ContactRow | undefined> => {
            const address = normalizeAddress(raw);
            if (address === undefined || asked.has(address)) {
                return undefined;
            }
            asked.add(address);
            const resolved = await deps.resolve(address);
            if (!resolved.ok) {
                return undefined;
            }
            if (continuityOf(row, resolved.document) === undefined) {
                usurper = foundAt(row, address) && resolved.document.issuedAt >= row.document.issuedAt ? resolved.document : usurper;
                return undefined;
            }
            const now = await follow(deps, row, resolved.document, { address: resolved.address, named: false });
            return reachedOtherwise(row, now) ? now : undefined;
        };
        // A host that did not answer is not asked again; one that answered as somebody else says who it is.
        if (lost === "silent") {
            asked.add(host);
        }
        for (const address of [host, row.address, ...row.document.domains]) {
            const found = await at(address);
            if (found !== undefined) {
                return found;
            }
        }
        for (const address of await listedAt(row.document.fingerprint)) {
            const found = await at(address);
            if (found !== undefined) {
                return found;
            }
        }
        if (usurper !== undefined) {
            await hold(deps, row, usurper);
        }
        return undefined;
    };

    return {
        locate: async (row, lost) => {
            const key = `${row.id}\u0000${lost}`;
            const held = looks.get(key);
            const at = deps.now();
            const latest =
                held !== undefined && at - held.at < LOCATE_EVERY_MS
                    ? held
                    : {
                          at,
                          found: look(row, lost).catch((error: unknown) => {
                              deps.logger.warn({ contact: row.id, why: errorMessage(error) }, "s2s contacts: looking for a contact failed");
                              return undefined;
                          }),
                      };
            looks.set(key, latest);
            const found = await latest.found;
            return found !== undefined && reachedOtherwise(row, found) ? found : undefined;
        },
    };
};
