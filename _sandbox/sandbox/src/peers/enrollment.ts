import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { queueOnFile } from "@intentic/base/fs";
import { derivedMachineId, parseHostConnection } from "@intentic/sandbox-contract/schemas/hosts";
import { sha256Hex } from "@intentic/sandbox-contract/tunnel-ids";
import { z } from "zod";
import { tokenEquals } from "../auth/auth.js";
import { at, type Conversion, type JsonObject, transform } from "../store/evolution/conversions.js";
import { type DocumentSpec, defineDocument } from "../store/evolution/documents.js";
import { type JsonFileState, ManifestUnreadableError } from "../store/json-file.js";
import { openDocument } from "../store/open-document.js";

// How something outside this sandbox becomes something it trusts, split into two halves by lifetime. A PAIRING is
// short-lived, single-use, in-memory; an ENROLLMENT is what redeeming one produces, the durable token stored on
// /history as digests only, so the file never holds anything that could present it.

// Long enough to walk over and paste, short enough that one leaked into a chat log is inert by the time it's read.
const PAIR_TTL_MS = 10 * 60 * 1000;

// Digests, never tokens: records that something was spent, without holding anything that could spend it.
const BurnedSchema = z.object({ digests: z.array(z.string()) });

// Each door's burn file, one family: the same shape under five names on /history. Each stays with the sandbox: carrying
// one would mark another sandbox's fresh pairing as spent, and a redeemed pairing must not read as fresh wherever it went.
export const syncPairConsumedDocument = defineDocument({
    root: "history",
    path: "sync-pair-consumed.json",
    portability: "identity",
    schema: BurnedSchema,
});
export const hostPairConsumedDocument = defineDocument({
    root: "history",
    path: "host-pair-consumed.json",
    portability: "identity",
    schema: BurnedSchema,
});
export const webextPairConsumedDocument = defineDocument({
    root: "history",
    path: "webext-pair-consumed.json",
    portability: "identity",
    schema: BurnedSchema,
});
export const runnerPairConsumedDocument = defineDocument({
    root: "history",
    path: "runner-pair-consumed.json",
    portability: "identity",
    schema: BurnedSchema,
});
export const phonePairConsumedDocument = defineDocument({
    root: "history",
    path: "phone-pair-consumed.json",
    portability: "identity",
    schema: BurnedSchema,
});
export type BurnDocument = typeof syncPairConsumedDocument;

// Where a door records the pairings it burned: its document, and the file it opens (under /history, or a test's own).
export interface Burns {
    readonly document: BurnDocument;
    readonly path: string;
}

// The burn file of a door, at its address under a history root.
export const burnsAt = (document: BurnDocument, historyRoot: string): Burns => ({ document, path: join(historyRoot, document.path) });

// A pairing minted and redeemed entirely in-process needs no burn record; one written somewhere immortal (a container's
// env, replayed into every rebuild) does, permanently. `replayable` is a property of one token, declared at mint time,
// not a per-store convention.
export interface Pairings<T> {
    // Mints a pairing carrying whatever its redemption needs. Pass `replayable` when the token is about to be written
    // somewhere that outlives this daemon.
    readonly mint: (payload: T, options?: { readonly replayable?: boolean }) => { token: string; expiresIn: number };
    // Arms a pre-agreed token from the container's env, immortal by definition, so refused once its digest is burned
    // (the ordinary case after the first boot). False means already spent, or empty, which isn't a pairing.
    readonly arm: (token: string, payload: T) => Promise<boolean>;
    // What this pairing grants, without spending it (prunes on expiry). Deciding something from it is fine; holding it
    // across an await and spending it after is not, since a second caller can peek the same token meanwhile: that is
    // what `take` is for.
    readonly peek: (token: string) => T | undefined;
    // Claims a pairing for work that may still fail, before anything is awaited: out of memory at once, so a second
    // caller presenting the same token while the first is busy finds nothing. What it grants, or undefined when unknown,
    // expired or already taken. The claim ends with `consume` (the work succeeded) or `restore` (it failed, and the
    // token is left for a retry).
    readonly take: (token: string) => T | undefined;
    // Gives a taken pairing back, with the expiry it had.
    readonly restore: (token: string) => void;
    // Keeps a pairing until `ms` from now, never shortening it; one unknown or already expired stays that way.
    readonly extend: (token: string, ms: number) => void;
    // Spends it (live or taken): out of memory, and onto the burn list when it was replayable.
    readonly consume: (token: string) => Promise<void>;
    // peek + consume, for callers whose redemption can't half-fail.
    readonly redeem: (token: string) => Promise<T | undefined>;
    // Forgets every unspent pairing whose payload `ended` picks, as if none had been minted.
    readonly drop: (ended: (payload: T) => boolean) => void;
}

// `burns` is the /history document replayable pairings are recorded in. Omitting it declares nothing at this door can be
// replayed, so `arm` refuses: an unauditable token must not be accepted. `ttlMs` is how long an unredeemed one lives.
// A burn list this build cannot read is refused both ways: never set aside and rewritten (which would forget every token
// it spent), and never read as empty (which would let a spent env-armed pairing in again). `arm` and `redeem` throw
// ManifestUnreadableError for it, and the pairing being redeemed stays unspent for a retry once the file is fixed.
export const pairings = <T>(burns?: Burns, ttlMs = PAIR_TTL_MS): Pairings<T> => {
    const burned =
        burns === undefined
            ? undefined
            : openDocument(burns.document, burns.path, { fallback: () => ({ digests: [] }), mode: 0o600, onUnreadable: "refuse" });
    const live = new Map<string, { payload: T; expiresAt: number; replayable: boolean }>();
    // Pairings a caller took and has not yet spent or given back. Never swept: each one ends in `consume` or `restore`,
    // and a replayable one dropped here unspent would never reach the burn list.
    const taken = new Map<string, { payload: T; expiresAt: number; replayable: boolean }>();

    const isBurned = async (token: string): Promise<boolean> => {
        if (burns === undefined || burned === undefined) {
            return false;
        }
        const stored = await burned.state();
        if (stored.unreadable) {
            throw new ManifestUnreadableError(burns.path, stored.detail);
        }
        return stored.value.digests.includes(sha256Hex(token));
    };

    const peek = (token: string): T | undefined => {
        const pairing = live.get(token);
        if (pairing === undefined) {
            return undefined;
        }
        if (pairing.expiresAt < Date.now()) {
            live.delete(token);
            return undefined;
        }
        return pairing.payload;
    };

    const burn = async (token: string): Promise<void> => {
        const digest = sha256Hex(token);
        await burned?.update((stored) => (stored.digests.includes(digest) ? stored : { digests: [...stored.digests, digest] }));
    };

    const consume = async (token: string): Promise<void> => {
        const replayable = (live.get(token) ?? taken.get(token))?.replayable === true;
        live.delete(token);
        taken.delete(token);
        if (replayable) {
            await burn(token);
        }
    };

    return {
        mint: (payload, options) => {
            const token = randomBytes(32).toString("base64url");
            live.set(token, { payload, expiresAt: Date.now() + ttlMs, replayable: options?.replayable === true });
            // Nothing else times these out, so the sweep rides the one call that's neither hot nor latency-bound.
            for (const [key, pairing] of live) {
                if (pairing.expiresAt < Date.now()) {
                    live.delete(key);
                }
            }
            return { token, expiresIn: Math.floor(ttlMs / 1000) };
        },
        arm: async (token, payload) => {
            if (token === "" || burned === undefined || (await isBurned(token))) {
                return false;
            }
            live.set(token, { payload, expiresAt: Date.now() + ttlMs, replayable: true });
            return true;
        },
        peek,
        take: (token) => {
            const pairing = peek(token) === undefined ? undefined : live.get(token);
            if (pairing === undefined) {
                return undefined;
            }
            live.delete(token);
            taken.set(token, pairing);
            return pairing.payload;
        },
        restore: (token) => {
            const pairing = taken.get(token);
            if (pairing !== undefined) {
                taken.delete(token);
                live.set(token, pairing);
            }
        },
        extend: (token, ms) => {
            const pairing = live.get(token) ?? taken.get(token);
            if (pairing !== undefined && pairing.expiresAt >= Date.now()) {
                pairing.expiresAt = Math.max(pairing.expiresAt, Date.now() + ms);
            }
        },
        consume,
        drop: (ended) => {
            for (const [token, { payload }] of live) {
                if (ended(payload)) {
                    live.delete(token);
                }
            }
        },
        redeem: async (token) => {
            const pairing = peek(token) === undefined ? undefined : live.get(token);
            if (pairing === undefined) {
                return undefined;
            }
            // Claimed before anything is awaited: two redemptions of one token in flight together must not both find it
            // in the map, or a single-use pairing would enroll twice.
            live.delete(token);
            // The burn list decides, not the map: a digest already on /history means this in-memory copy is a replay.
            // One it cannot read decides nothing, so the claim goes back for a retry.
            const spent = await isBurned(token).catch((error: unknown) => {
                live.set(token, pairing);
                throw error;
            });
            if (spent) {
                return undefined;
            }
            if (pairing.replayable) {
                await burn(token);
            }
            return pairing.payload;
        },
    };
};

// Who is presenting a token — and, when nobody is, whether that is a fact about the token or merely this read's
// silence. The two are one answer everywhere else and must not be here: an unreadable manifest answers with the empty
// fallback (json-file.ts), and a door that reported that as "not enrolled" would tell a peer to throw away a
// credential this sandbox still holds.
// `card` is the capability card the enrollment is a connection of, read off the record (CardRule): what admission
// looks the grant up by.
// `files` is what a token of the hosts door's file grant opens: a sandbox's files, or its ports alone.
export type Presented =
    | { readonly kind: "enrolled"; readonly id: string; readonly card: string; readonly files?: SyncMode }
    | { readonly kind: "unknown" }
    | { readonly kind: "unreadable"; readonly detail: string };

// WHICH CARD AN ENROLLMENT BELONGS TO, as data on the record rather than a rule for re-parsing its id. A door whose
// enrollments are their own cards (a browser) needs none; the hosts door records `card` beside each OS install's
// enrollment, so removing or renaming the card is one write over the records that say so.
export interface CardRule<X extends object> {
    // The card this record is a connection of; "" for a record that holds no card, which is no peer of this door: its token
    // opens no socket and the roster leaves it out (a computer let at this sandbox's files alone, hosts/enrollment/install-records.ts).
    readonly of: (entry: { readonly id: string } & X) => string;
    // What a pairing for `id` records beside it: parsed once, from the id the owner asked to pair.
    readonly pairing: (id: string) => X;
    // The record under a renamed card: the card is a label on it, and the connection id follows from the label.
    readonly relabel: (entry: { readonly id: string } & X, card: string) => { readonly id: string } & X;
}

// A card per enrollment, which is every door without a rule of its own.
const identityRule = <X extends object>(): CardRule<X> => ({
    of: (entry) => entry.id,
    pairing: () => ({}) as X,
    relabel: (entry, card) => ({ ...entry, id: card }),
});

// One enrollment as its file holds it, digest included: what a door's own rules over its records read and write.
export type EnrollmentRecord<X> = { readonly id: string; readonly hash: string; readonly enrolledAt: number } & X;
type Records<X> = readonly EnrollmentRecord<X>[];

// What a door adds to every write of its records.
export interface RecordRules<X> {
    // The records with a newly issued one in them; absent, it replaces the record of its own id and no other.
    readonly place?: (records: Records<X>, issued: EnrollmentRecord<X>) => Records<X>;
    // Runs a write, beside whatever else must follow the records (the files derived from them). Serialized with every
    // other write of the file, so what it derives is never overtaken by an older write's.
    readonly around?: (next: Records<X>, current: Records<X>, write: () => Promise<void>) => Promise<void>;
}

export interface Enrollments<X extends object> {
    // Enrolls an id and returns its durable token, the only time this daemon can see it. Re-issuing rotates: the old
    // token stops verifying the moment the new one lands, a clean replacement, not a second key.
    readonly issue: (id: string, extra: X) => Promise<string>;
    // Who is presenting this token; the only authorization these doors have.
    readonly verify: (presented: string) => Promise<Presented>;
    readonly enrolled: (id: string) => Promise<boolean>;
    // Everything enrolled, without the digest: who is here, which card each is a connection of, and whatever this door
    // keeps beside them.
    readonly list: () => Promise<({ readonly id: string; readonly card: string } & X)[]>;
    // Moves every enrollment of a card onto its new name in ONE write, leaving each digest untouched so the far end's
    // own key keeps verifying. Answers each connection id that moved, for the caller to cut its socket.
    readonly relabelCard: (from: string, to: string) => Promise<readonly { readonly from: string; readonly to: string }[]>;
    // Drops every enrollment of a card in ONE write; answers the connection ids dropped. A failure leaves all of them,
    // never some: the half-done loop this replaces left exactly the orphan it existed to prevent.
    readonly revokeCard: (card: string) => Promise<readonly string[]>;
    // Rewrites what this door keeps beside one enrollment (a machine that has now said which computer it is).
    readonly amend: (id: string, patch: Partial<X>) => Promise<void>;
    // Drops one enrollment; the next connect is refused. Closing the live socket is the caller's own half.
    readonly revoke: (id: string) => Promise<boolean>;
    // Every record as stored, those that hold no card included, and whether the file could be read at all.
    readonly records: () => Promise<JsonFileState<Records<X>>>;
    // One write over all of them, for a rule of the door's own; answering what it was given, or undefined, writes nothing.
    // Refused like every other write over a manifest this build cannot read.
    readonly update: (change: (current: Records<X>) => Records<X> | undefined) => Promise<void>;
    // Throws ManifestUnreadableError when the manifest exists and this build cannot read it: for a caller about to spend
    // something it cannot get back (a pairing) on a write that would then be refused.
    readonly requireReadable: () => Promise<void>;
}

// Each door's enrollments file, one family: a top-level key of its own, and each entry the digest plus whatever the door
// keeps beside it (a runner's host machine). The document's schema is the one `enrollments` reads with.
const EnrollmentSchema = z.object({ id: z.string(), hash: z.string(), enrolledAt: z.number() });
type EnrollmentsSchema<Key extends string, Extra extends z.ZodRawShape> = z.ZodObject<{
    [K in Key]: z.ZodArray<ReturnType<typeof EnrollmentSchema.extend<Extra>>>;
}>;
// SAFETY: a computed key widens the object's shape to a string index; the one key it holds is `key`, as the type says.
const enrollmentsSchema = <const Key extends string, const Extra extends z.ZodRawShape>(key: Key, extra: Extra): EnrollmentsSchema<Key, Extra> =>
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- zod cannot type a computed key, so the shape is restated whole
    z.object({ [key]: z.array(EnrollmentSchema.extend(extra)) }) as unknown as EnrollmentsSchema<Key, Extra>;

// A host enrollment is one OS install of one computer, lent to this sandbox by one card: `machineId` and `environment`
// say which install, `card` which grant. `id` is the connection key the hub and the MCP mount address it by, always
// `hostConnectionKey(card, environment)`, kept by the store on every write that touches either.
// (2026-12-21) The same record holds the install's other grant, this sandbox's files, which used to be an enrollment of
// its own (hosts/enrollment/install-records.ts). An install that holds only that has no card: `card` is "", which a release before it
// reads as a card that is gone.
export const HostEnrollmentFieldsSchema = z.object({
    card: z.string(),
    environment: z.string(),
    machineId: z.string(),
    // When the install last used its enrollment, through either door; absent until it has, or the daily pass has looked.
    seenAt: z.number().optional(),
    files: z
        .object({
            // The authorized_keys line it syncs with.
            key: z.string(),
            // "sync" is files and ports, held by one install at a time; "mirror" is ports alone, all a member may enroll.
            mode: z.enum(["sync", "mirror"]),
            // Who minted the pairing it was granted by, lowercased: honoured only while they hold the access the mode needs, and
            // gone with it (hosts/enrollment/paired-by.ts). Added 2026-12-29, optional: a grant from before it, setup's, and
            // one made where nobody signs in name nobody.
            mintedBy: z.string().optional(),
            // sha256 of the token it presents for this grant, when that is not the record's own (`hash`).
            tokenDigest: z.string().optional(),
        })
        .optional(),
});
export type HostEnrollmentFields = z.infer<typeof HostEnrollmentFieldsSchema>;
export type FileGrant = NonNullable<HostEnrollmentFields["files"]>;
export type SyncMode = FileGrant["mode"];
type LegacyHostEnrollment = JsonObject & { readonly id: string; readonly hash: string; readonly enrolledAt: number };
export const hostEnrollmentsDocument = defineDocument({
    root: "history",
    path: "host-enrollments.json",
    portability: "identity",
    schema: enrollmentsSchema("hosts", HostEnrollmentFieldsSchema.shape),
    history: [
        // 2026-09-25: an enrollment's card and environment were spelled only in its id (`<card>::<environment>`), and no
        // enrollment knew which computer it was on. Read off the id once; the machine id is derived from the card
        // until that environment's agent connects and says its own.
        at(
            "hosts.*",
            transform(
                "names the card, environment and machine of an enrollment that only spelled them in its id",
                (entry: JsonObject): entry is LegacyHostEnrollment =>
                    typeof entry["id"] === "string" &&
                    typeof entry["hash"] === "string" &&
                    typeof entry["enrolledAt"] === "number" &&
                    !Object.hasOwn(entry, "card"),
                (entry: LegacyHostEnrollment) => {
                    const { card, environment } = parseHostConnection(entry.id);
                    return { ...entry, card, environment, machineId: derivedMachineId(card) };
                },
            ),
        ),
    ],
});
export const webextEnrollmentsDocument = defineDocument({
    root: "history",
    path: "webext-enrollments.json",
    // A connected browser's enrollment, paired to this sandbox; carrying it elsewhere is dead weight or worse.
    portability: "identity",
    note: "Pair your browser again from its card: the extension is still installed.",
    schema: enrollmentsSchema("browsers", {}),
});
export const phoneEnrollmentsDocument = defineDocument({
    root: "history",
    path: "phone-enrollments.json",
    // A phone's enrollment and its wake channel, paired to this sandbox; the app on the phone stays installed.
    portability: "identity",
    note: "Pair your phone again from its card: the app is still installed.",
    schema: enrollmentsSchema("phones", {}),
});
export const runnerEnrollmentsDocument = defineDocument({
    root: "history",
    path: "runner-enrollments.json",
    // A runner's enrollment names this sandbox as parent; elsewhere its digest would dial the old parent.
    portability: "identity",
    // `label`: the name a person gave the runner (its id never changes, runner-protocol.ts RunnerLabelSchema).
    schema: enrollmentsSchema("runners", { host: z.string().optional(), label: z.string().optional() }),
});
// Any door's enrollments document.
export type EnrollmentsDocument = DocumentSpec<z.ZodObject, readonly Conversion[], readonly string[], "object", false>;

export const enrollments = <Shape extends z.ZodRawShape>(args: {
    // The door's document (its schema, built by the family above, is the one read with) and the file it opens, on
    // /history or a test's own; each door keeps its own name and top-level key, so this consolidates the mechanic, not
    // the bytes.
    readonly document: EnrollmentsDocument;
    readonly path: string;
    readonly key: string;
    // Shape of the durable token, so a credential seen in a log says which door it opens.
    readonly prefix: string;
    // What a door keeps beside the digest (a runner's host machine, say); `{}` when only the id matters.
    readonly extra: Shape;
    // Which card each record belongs to; absent, every enrollment is its own card.
    readonly card?: CardRule<z.infer<z.ZodObject<Shape>>> | undefined;
    readonly rules?: RecordRules<z.infer<z.ZodObject<Shape>>> | undefined;
}): Enrollments<z.infer<z.ZodObject<Shape>>> => {
    type X = z.infer<z.ZodObject<Shape>>;
    const rule = args.card ?? identityRule<X>();
    // Written out rather than inferred from the schema: a generic spread of `extra` into `z.object` type-checks on the
    // way in but won't resolve `id`/`hash` structurally on the way out.
    type Entry = { id: string; hash: string; enrolledAt: number } & z.infer<z.ZodObject<Shape>>;
    if (!Object.hasOwn(args.document.schema.shape, args.key)) {
        throw new Error(`${args.document.path} keeps its enrollments under ${Object.keys(args.document.schema.shape).join(", ")}, not ${args.key}`);
    }
    // Refused rather than set aside when this build cannot read it: setting it aside would drop every peer's digest, so
    // one new pairing would turn every other peer's "unavailable" into "unknown". `issue` and the other writes throw
    // ManifestUnreadableError instead, which a door answers as unavailable.
    const file = openDocument<EnrollmentsDocument, Record<string, Entry[]>>(args.document, args.path, {
        // SAFETY: the document's schema is this door's family schema, whose one key holds entries of this door's shape.
        read: (stored) => stored as Record<string, Entry[]>,
        fallback: () => ({ [args.key]: [] }),
        mode: 0o600,
        onUnreadable: "refuse",
    });
    const read = async (): Promise<readonly Entry[]> => (await file.read())[args.key] ?? [];
    // A record without its digest and date: what a door's own rule and a reader get to see.
    const bare = (held: Entry): { readonly id: string } & X => {
        // TypeScript can't prove this equals `{ id } & Shape` while Shape is still a parameter; it does, by construction.
        const { hash: _hash, enrolledAt: _enrolledAt, ...rest } = held;
        return rest as { readonly id: string } & X;
    };
    // Returning the current array by reference skips the write, so revoking something that was never here is a no-op
    // that says so, not a rewrite of the file. Over a manifest this build cannot read, that no-op would answer a revoke
    // as "never here" and leave the peer enrolled once the file is fixed, so every write is refused there, not only one
    // that changes something.
    const requireReadable = async (): Promise<void> => {
        const manifest = await file.state();
        if (manifest.unreadable) {
            throw new ManifestUnreadableError(args.path, manifest.detail);
        }
    };
    // On a queue of its own, since a door's `around` writes other files before and after this one.
    const write = async (change: (current: readonly Entry[]) => readonly Entry[] | undefined): Promise<void> =>
        queueOnFile(`${args.path}.rules`, async () => {
            await requireReadable();
            const current = await read();
            const next = change(current) ?? current;
            const store = async (): Promise<void> => void (await file.update(() => ({ [args.key]: [...next] })));
            await (next === current ? undefined : (args.rules?.around?.(next, current, store) ?? store()));
        });
    const carded = (held: Entry): boolean => rule.of(bare(held)) !== "";

    return {
        issue: async (id, extra) => {
            const token = `${args.prefix}${randomBytes(32).toString("base64url")}`;
            // `extra` first: a door's own fields must never overwrite `id`, `hash`, or `enrolledAt`.
            const entry = { ...extra, id, hash: sha256Hex(token), enrolledAt: Date.now() } as Entry;
            // SAFETY: a placed record is one of the current ones or the issued one, reshaped by the door that owns the shape.
            await write((current) => (args.rules?.place?.(current, entry) as readonly Entry[] | undefined) ?? [...current.filter((held) => held.id !== id), entry]);
            return token;
        },
        verify: async (presented) => {
            if (presented === "") {
                return { kind: "unknown" };
            }
            // `state`, not `read`: the fallback an unreadable manifest answers with is indistinguishable from an empty
            // one, and this is the read where that difference decides whether a peer keeps its credential.
            const stored = await file.state();
            if (stored.unreadable) {
                return { kind: "unreadable", detail: stored.detail };
            }
            const hash = sha256Hex(presented);
            // Fixed-length hex digests, so the comparison is timing-safe regardless of the presented token's length.
            const held = (stored.value[args.key] ?? []).find((entry) => tokenEquals(entry.hash, hash) && carded(entry));
            return held === undefined ? { kind: "unknown" } : { kind: "enrolled", id: held.id, card: rule.of(bare(held)) };
        },
        enrolled: async (id) => (await read()).some((held) => held.id === id),
        list: async () =>
            (await read()).filter(carded).map((held) => ({ ...bare(held), card: rule.of(bare(held)) }) as { readonly id: string; readonly card: string } & X),
        relabelCard: async (from, to) => {
            const moved: { from: string; to: string }[] = [];
            await write((current) => {
                const next = current.map((held) => {
                    if (rule.of(bare(held)) !== from) {
                        return held;
                    }
                    const relabelled = rule.relabel(bare(held), to);
                    moved.push({ from: held.id, to: relabelled.id });
                    return { ...relabelled, hash: held.hash, enrolledAt: held.enrolledAt } as Entry;
                });
                return moved.length === 0 ? undefined : next;
            });
            return moved;
        },
        revokeCard: async (card) => {
            let dropped: readonly string[] = [];
            await write((current) => {
                dropped = current.filter((held) => rule.of(bare(held)) === card).map(({ id }) => id);
                return dropped.length === 0 ? undefined : current.filter(({ id }) => !dropped.includes(id));
            });
            return dropped;
        },
        amend: async (id, patch) => {
            await write((current) => {
                const held = current.find((entry) => entry.id === id);
                if (held === undefined || Object.entries(patch).every(([key, value]) => (held as Record<string, unknown>)[key] === value)) {
                    return undefined;
                }
                // an entry is readonly; a fresh record is the point
                return current.map((entry) => (entry.id === id ? ({ ...entry, ...patch } as Entry) : entry));
            });
        },
        revoke: async (id) => {
            let revoked = false;
            await write((current) => {
                revoked = current.some((held) => held.id === id);
                return revoked ? current.filter((held) => held.id !== id) : undefined;
            });
            return revoked;
        },
        requireReadable,
        records: async () => {
            const stored = await file.state();
            return { ...stored, value: stored.value[args.key] ?? [] };
        },
        update: (change) => write((current) => change(current) as readonly Entry[] | undefined),
    };
};
