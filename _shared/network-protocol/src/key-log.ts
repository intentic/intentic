import { sha256 } from "@noble/hashes/sha2.js";
import { z } from "zod";
import { canonicalBytes, fromBase64Url, HEX32, toHex } from "./bytes.js";
import {
    AtSchema,
    AuthorIdSchema,
    type DeviceKey,
    DeviceKeySchema,
    HkemKeySchema,
    HsigKeySchema,
    HsigRootKeySchema,
    KeyIdSchema,
    keyIdOf,
    type PayloadSigner,
    RecoveryFingerprintSchema,
    type RecoveryKey,
    RecoveryKeySchema,
    s2sKeySetFingerprint,
    s2sRecoveryFingerprint,
    SIGN_PURPOSES,
    SigSchema,
    type SuiteVerifier,
    VOUCH_SUITE_DOMAIN,
    verifyPayload,
} from "./author-id.js";
import { fail, pass, type Verdict } from "./verdict.js";

/* AN AUTHOR'S KEY LOG: self-certifying statements that add and remove the author's device keys, verified from the
   genesis statement, which names the author's first key (whose key id is the author id) and, optionally, an offline
   recovery key. Any holder serves it; nobody vouches for it but the keys themselves.

   The statements form a chain: each names its place `n` and the id of the statement before it (`prev`), and is signed
   by a key in force at that place, or by the recovery key. Five operations:
   - `genesis` (n 0): the first key, signed by itself, and the recovery key if any: its public key, or only its s2s/2
     fingerprint (`isr2:`), which is all a sandbox's identity document publishes. A log that knows only the fingerprint
     learns the key from the first statement that shows it with a matching fingerprint: a `recovery` statement naming
     that very key, or a `vouch` wrapping the recovery key's s2s vouch. Until then nothing else the recovery key signs
     can be checked, so nothing else is accepted;
   - `add`: a new device key;
   - `remove`: a key leaves, keeping what it signed up to a count on each lane (`upTo`, `sealedUpTo`); anything it signed
     above those counts is void, so a stolen key's later work is cut off by count rather than by a clock;
   - `vouch`: an s2s/2 key-set rotation, carried as the very `prev` vouch the sandbox's identity document holds, wrapped
     and signed by the successor key, so a rotation the daemon makes on its own never orphans the author;
   - `recovery`: the recovery key names its successor; only the recovery key itself can.

   CONFLICTS. Two statements may claim the same place (two devices writing at once, or a thief racing the owner). At a
   fork the reader keeps one branch and drops the other whole:
   1. the branch that leads to the newer recovery act wins (a statement the recovery key signed, or a vouch it made, by
      the time the recovery key itself signed), so the owner's recovery key always settles a fight, and a thief holding a
      key an older recovery brought in cannot replay that recovery's vouch at an earlier place to beat a newer one;
   2. otherwise a statement that removes a key beats one that does not, so a removal racing an addition wins;
   3. otherwise the lower statement id wins.
   Place 0 is different: two geneses mean the genesis key signed twice, which only a leaked key (or a lost database)
   does, and each names its own recovery key, so no recovery rank decides between them. The genesis the reader already
   holds stands (`genesis` in checkKeyLog's options); a reader holding none takes the lower id.
   A device whose statement lost signs it again after the winner. A removed key never returns; a restored device takes a
   new key. The recovery key is offline (its secret is shown to the owner once), so nothing routine needs it. */

export const KEY_LOG_MAX = 256;

const StatementIdSchema = z.string().regex(HEX32, "a statement id is SHA-256 hex");
const Bound = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

// A key leaving: what it signed up to these counts stays valid, everything above is void.
const removalFields = {
    key: KeyIdSchema,
    upTo: Bound.describe("The last count on the public lane still valid; 0 voids them all."),
    sealedUpTo: Bound.describe("The last count on the sealed lane still valid."),
};
export const RemovalSchema = z.object(removalFields).catchall(z.json());
export type Removal = z.infer<typeof RemovalSchema>;

// The s2s/2 `prev` of an identity document, exactly as the daemon makes it (`vouchFor`): an s2s/2 key set's vouch for
// its successor, or an s2s/2 recovery key's. s2s/1 vouches are not read: s2s/1 keys sign nothing in intentic-network/3.
const VouchedAt = z.number().int().nonnegative();
export const VouchSchema = z.union([
    z.object({
        by: z.literal("key"),
        fingerprint: z.string().regex(/^isk2:[a-z2-7]{52}$/u),
        keys: z.object({ hsig: HsigKeySchema, hkem: HkemKeySchema }).catchall(z.json()),
        at: VouchedAt,
        sig: z.object({ hsig: SigSchema }).catchall(z.json()),
    }).catchall(z.json()),
    z.object({
        by: z.literal("recovery"),
        fingerprint: RecoveryFingerprintSchema,
        keys: z.object({ hsigRoot: HsigRootKeySchema }).catchall(z.json()),
        at: VouchedAt,
        sig: z.object({ hsigRoot: SigSchema }).catchall(z.json()),
    }).catchall(z.json()),
]);
export type Vouch = z.infer<typeof VouchSchema>;

const base = {
    v: z.literal(3),
    author: AuthorIdSchema,
    n: z.number().int().min(0).max(KEY_LOG_MAX - 1).describe("Its place in the chain, from 0."),
    prev: StatementIdSchema.exactOptional().describe("The id of the statement before it; absent only on genesis."),
    at: AtSchema.describe("When it was signed: the signer's word, never earlier than prev's."),
    signer: z.union([KeyIdSchema, z.literal("recovery")]).describe("The key id that signed, or `recovery`."),
};
// The successor of an s2s rotation: a sandbox's whole s2s/2 key set, so its fingerprint can be recomputed.
const SandboxKeySchema = DeviceKeySchema.extend({ hkem: HkemKeySchema, sandbox: z.string().min(1).max(100) });

export const KeyStatementBodySchema = z
    .discriminatedUnion("op", [
        z
            .object({
                ...base,
                op: z.literal("genesis"),
                key: DeviceKeySchema,
                recovery: z.union([RecoveryKeySchema, RecoveryFingerprintSchema]).exactOptional().describe("The recovery key, or only its s2s/2 fingerprint."),
            })
            .catchall(z.json()),
        z.object({ ...base, op: z.literal("add"), key: DeviceKeySchema }).catchall(z.json()),
        z.object({ ...base, op: z.literal("remove"), ...removalFields }).catchall(z.json()),
        z
            .object({
                ...base,
                op: z.literal("vouch"),
                key: SandboxKeySchema,
                vouch: VouchSchema,
                removes: z.array(RemovalSchema).min(1).max(8).exactOptional().describe("Keys that leave with this rotation, the voucher's own first."),
            })
            .catchall(z.json()),
        z.object({ ...base, op: z.literal("recovery"), recovery: RecoveryKeySchema }).catchall(z.json()),
    ])
    .superRefine((statement, context) => {
        if ((statement.n === 0) !== (statement.op === "genesis") || (statement.n === 0) !== (statement.prev === undefined)) {
            context.addIssue({ code: "custom", message: "genesis, and only genesis, sits at place 0 with no prev" });
        }
    });
export type KeyStatementBody = z.infer<typeof KeyStatementBodySchema>;

export const KeyStatementSchema = z.object({ statement: KeyStatementBodySchema, sig: SigSchema });
export type KeyStatement = z.infer<typeof KeyStatementSchema>;

// A statement's id: SHA-256 hex over its canonical JSON, signature included.
export const statementId = (signed: KeyStatement): string => toHex(sha256(canonicalBytes(signed)));

interface Placed {
    readonly n: number;
    readonly at: string;
    readonly statement: string;
}
export interface KeyRecord {
    readonly id: string;
    readonly key: DeviceKey;
    readonly added: Placed;
    readonly removed?: (Placed & { readonly upTo: number; readonly sealedUpTo: number }) | undefined;
}
// The recovery key a log names: always its s2s/2 fingerprint, and its public key once a statement showed it (from
// genesis on, when the genesis named the key itself).
export interface NamedRecovery {
    readonly fingerprint: string;
    readonly hsigRoot?: string | undefined;
}
const recoveryOfKey = (key: RecoveryKey): NamedRecovery => ({ fingerprint: s2sRecoveryFingerprint(key), hsigRoot: key.hsigRoot });
// What a genesis's `recovery` names: the key itself, or only its fingerprint.
const recoveryAtGenesis = (named: RecoveryKey | string | undefined): NamedRecovery | undefined => {
    const key = RecoveryKeySchema.safeParse(named);
    if (key.success) {
        return recoveryOfKey(key.data);
    }
    const fingerprint = RecoveryFingerprintSchema.safeParse(named);
    return fingerprint.success ? { fingerprint: fingerprint.data } : undefined;
};

// What a key log says at its head.
export interface KeyLogState {
    readonly author: string;
    // Every key the chain ever added, removed ones included (with their bounds).
    readonly keys: ReadonlyMap<string, KeyRecord>;
    readonly recovery?: NamedRecovery | undefined;
    readonly head: { readonly id: string; readonly n: number; readonly at: string };
}
export interface DroppedStatement {
    readonly id: string;
    readonly reason: string;
}
export interface KeyLog {
    readonly state: KeyLogState;
    // The winning chain, from genesis.
    readonly chain: readonly KeyStatement[];
    // Statements not on it: malformed, not verifying, or on a branch that lost a fork.
    readonly dropped: readonly DroppedStatement[];
}

type Signing = { readonly suite: "hsig/1" | "hsig-root/1"; readonly publicKey: string } | { readonly problem: string };

// The recovery key a statement it signed verifies under: the one the log knows, or, while the log knows only its
// fingerprint, the key a `recovery` statement names when that key has the fingerprint (the statement shows the key).
const recoverySigning = (state: KeyLogState, statement: KeyStatementBody): Signing => {
    const named = state.recovery;
    if (named === undefined) {
        return { problem: "it is signed by a recovery key, and the log names none" };
    }
    if (named.hsigRoot !== undefined) {
        return { suite: "hsig-root/1", publicKey: named.hsigRoot };
    }
    if (statement.op !== "recovery") {
        return { problem: "it is signed by a recovery key the log knows only by its fingerprint, and does not show the key" };
    }
    return s2sRecoveryFingerprint(statement.recovery) === named.fingerprint
        ? { suite: "hsig-root/1", publicKey: statement.recovery.hsigRoot }
        : { problem: "it is signed by a recovery key the log knows only by its fingerprint, and the key it names has another" };
};

// Who may sign at this point: a key in force, or the recovery key the log names.
const signingKey = (state: KeyLogState, statement: KeyStatementBody): Signing => {
    const { signer } = statement;
    if (signer === "recovery") {
        return recoverySigning(state, statement);
    }
    const record = state.keys.get(signer);
    if (record === undefined) {
        return { problem: "it is signed by a key the log never added" };
    }
    return record.removed === undefined ? { suite: "hsig/1", publicKey: record.key.hsig } : { problem: "it is signed by a removed key" };
};

const signedBy = (verify: SuiteVerifier, signing: { readonly suite: "hsig/1" | "hsig-root/1"; readonly publicKey: string }, signed: KeyStatement): boolean =>
    verifyPayload({ verify, suite: signing.suite, publicKey: signing.publicKey, purpose: SIGN_PURPOSES.keyLog, payload: signed.statement, sig: signed.sig });

type VouchStatement = Extract<KeyStatementBody, { op: "vouch" }>;

type KeyVouch = Extract<Vouch, { by: "key" }>;
type RecoveryVouch = Extract<Vouch, { by: "recovery" }>;

// Why a key set's vouch does not hold here: its keys are not the ones its fingerprint names, the voucher is not a key in
// force (of the same sandbox), or its signature does not verify.
const keyVouchProblem = (state: KeyLogState, sandbox: string, vouch: KeyVouch, message: Uint8Array, verify: SuiteVerifier): string | undefined => {
    if (s2sKeySetFingerprint(vouch.keys) !== vouch.fingerprint) {
        return "the vouch's keys are not the ones its fingerprint names";
    }
    const voucher = state.keys.get(keyIdOf(vouch.keys.hsig) ?? "");
    if (voucher === undefined || voucher.removed !== undefined) {
        return "the vouching key is not in force";
    }
    if (voucher.key.sandbox !== undefined && voucher.key.sandbox !== sandbox) {
        return "the vouch is for another sandbox than the vouching key's";
    }
    const signature = fromBase64Url(vouch.sig.hsig);
    const publicKey = fromBase64Url(vouch.keys.hsig);
    return signature !== undefined && publicKey !== undefined && verify({ suite: "hsig/1", domain: VOUCH_SUITE_DOMAIN, message, signature, publicKey })
        ? undefined
        : "the vouch's signature does not verify";
};

// Why a recovery key's vouch does not hold here: its key is not the one its fingerprint names, the fingerprint is not
// the one the log names (all the log may know of its recovery key; once it knows the key, the fingerprint is that key's),
// or its signature does not verify.
const recoveryVouchProblem = (state: KeyLogState, vouch: RecoveryVouch, message: Uint8Array, verify: SuiteVerifier): string | undefined => {
    if (s2sRecoveryFingerprint(vouch.keys) !== vouch.fingerprint) {
        return "the vouch's recovery key is not the one its fingerprint names";
    }
    if (state.recovery === undefined) {
        return "the vouch is by a recovery key, and the log names none";
    }
    if (state.recovery.fingerprint !== vouch.fingerprint) {
        return "the vouch is by a recovery key the log does not name";
    }
    const signature = fromBase64Url(vouch.sig.hsigRoot);
    const publicKey = fromBase64Url(vouch.keys.hsigRoot);
    return signature !== undefined && publicKey !== undefined && verify({ suite: "hsig-root/1", domain: VOUCH_SUITE_DOMAIN, message, signature, publicKey })
        ? undefined
        : "the recovery key's vouch does not verify";
};

// Why an s2s vouch does not carry the successor here, or undefined when it does: its signature verifies over the
// canonical `{ sandbox, successor, by, fingerprint, at }` under `s2s/2:identity-prev`, by a key in force or the recovery key.
const vouchProblem = (state: KeyLogState, statement: VouchStatement, verify: SuiteVerifier): string | undefined => {
    const { vouch, key } = statement;
    const successor = s2sKeySetFingerprint({ hsig: key.hsig, hkem: key.hkem });
    const message = canonicalBytes({ sandbox: key.sandbox, successor, by: vouch.by, fingerprint: vouch.fingerprint, at: vouch.at });
    return vouch.by === "key" ? keyVouchProblem(state, key.sandbox, vouch, message, verify) : recoveryVouchProblem(state, vouch, message, verify);
};

const withKey = (state: KeyLogState, record: KeyRecord): Map<string, KeyRecord> => new Map(state.keys).set(record.id, record);

// The keys after these removals at this place, or why one cannot leave: it is not in force, or it is the key just added.
const removing = (keys: Map<string, KeyRecord>, removals: readonly Removal[], placed: Placed, keep?: string): Verdict<Map<string, KeyRecord>> => {
    for (const removal of removals) {
        const record = keys.get(removal.key);
        if (record === undefined || record.removed !== undefined || removal.key === keep) {
            return fail(`${removal.key} is not a key in force it can remove`);
        }
        keys.set(removal.key, { ...record, removed: { ...placed, upTo: removal.upTo, sealedUpTo: removal.sealedUpTo } });
    }
    return pass(keys);
};

const applyGenesis = (signed: KeyStatement, id: string, verify: SuiteVerifier): Verdict<KeyLogState> => {
    const { statement } = signed;
    if (statement.op !== "genesis") {
        return fail("only a genesis statement starts a log");
    }
    if (keyIdOf(statement.key.hsig) !== statement.author || statement.signer !== statement.author) {
        return fail("a genesis statement is signed by the key whose id is the author id");
    }
    if (!signedBy(verify, { suite: "hsig/1", publicKey: statement.key.hsig }, signed)) {
        return fail("its signature does not verify");
    }
    const record: KeyRecord = { id: statement.author, key: statement.key, added: { n: 0, at: statement.at, statement: id } };
    return pass({ author: statement.author, keys: new Map([[record.id, record]]), recovery: recoveryAtGenesis(statement.recovery), head: { id, n: 0, at: statement.at } });
};

// Where a statement lands: after `parent`, at the next place, signed no earlier.
interface Landing {
    readonly parent: KeyLogState;
    readonly signed: KeyStatement;
    readonly placed: Placed;
    readonly verify: SuiteVerifier;
}

const withState = (landing: Landing, keys: Verdict<Map<string, KeyRecord>>): Verdict<KeyLogState> =>
    keys.ok ? pass({ ...landing.parent, keys: keys.value, head: { id: landing.placed.statement, n: landing.placed.n, at: landing.placed.at } }) : keys;

const applyVouch = (landing: Landing, statement: VouchStatement): Verdict<KeyLogState> => {
    const { parent, signed, placed, verify } = landing;
    const successor = keyIdOf(statement.key.hsig) ?? "";
    if (statement.signer !== successor || parent.keys.has(successor)) {
        return fail("a vouch is signed by the successor key, which the log has not had before");
    }
    const problem = vouchProblem(parent, statement, verify);
    if (problem !== undefined) {
        return fail(problem);
    }
    if (!signedBy(verify, { suite: "hsig/1", publicKey: statement.key.hsig }, signed)) {
        return fail("its signature does not verify");
    }
    const next = withState(landing, removing(withKey(parent, { id: successor, key: statement.key, added: placed }), statement.removes ?? [], placed, successor));
    // A recovery key's vouch shows its public key: from here on the log knows it, not only its fingerprint.
    return next.ok && statement.vouch.by === "recovery" ? pass({ ...next.value, recovery: recoveryOfKey(statement.vouch.keys) }) : next;
};

// An add, a remove or a recovery: signed by a key in force or the recovery key, as each allows.
const applySigned = (landing: Landing): Verdict<KeyLogState> => {
    const { parent, signed, placed, verify } = landing;
    const { statement } = signed;
    const signing = signingKey(parent, statement);
    if ("problem" in signing) {
        return fail(signing.problem);
    }
    if (statement.op === "recovery" && statement.signer !== "recovery") {
        return fail("only the recovery key names its successor");
    }
    if (!signedBy(verify, signing, signed)) {
        return fail("its signature does not verify");
    }
    switch (statement.op) {
        case "add": {
            const added = keyIdOf(statement.key.hsig) ?? "";
            return parent.keys.has(added) ? fail("the key it adds was in the log before") : withState(landing, pass(withKey(parent, { id: added, key: statement.key, added: placed })));
        }
        case "remove":
            return withState(landing, removing(new Map(parent.keys), [statement], placed));
        case "recovery": {
            const next = withState(landing, pass(new Map(parent.keys)));
            return next.ok ? pass({ ...next.value, recovery: recoveryOfKey(statement.recovery) }) : next;
        }
        default:
            return fail(`a ${statement.op} statement does not sit here`);
    }
};

// The state after `signed`, placed after `parent`, or why it does not apply there.
const applyStatement = (parent: KeyLogState, signed: KeyStatement, id: string, verify: SuiteVerifier): Verdict<KeyLogState> => {
    const { statement } = signed;
    if (statement.author !== parent.author || statement.n !== parent.head.n + 1 || statement.prev !== parent.head.id) {
        return fail(`it does not follow statement ${parent.head.n} of this author's log`);
    }
    if (statement.at < parent.head.at) {
        return fail("it is signed earlier than the statement before it");
    }
    const landing: Landing = { parent, signed, placed: { n: statement.n, at: statement.at, statement: id }, verify };
    return statement.op === "vouch" ? applyVouch(landing, statement) : applySigned(landing);
};

// When the recovery key acted in a statement, by the time it signed itself: a statement it signed (its `at`), or the s2s
// vouch it made (the vouch's `at`). Only the recovery key sets either, so a replayed act keeps its old time.
const recoveryActAt = ({ statement }: KeyStatement): number | undefined => {
    if (statement.signer === "recovery") {
        return Date.parse(statement.at);
    }
    return statement.op === "vouch" && statement.vouch.by === "recovery" ? statement.vouch.at : undefined;
};
const later = (left: number | undefined, right: number | undefined): number | undefined => (left === undefined ? right : right === undefined ? left : Math.max(left, right));
const removesAKey = ({ statement }: KeyStatement): boolean => statement.op === "remove" || (statement.op === "vouch" && (statement.removes?.length ?? 0) > 0);

interface Grown {
    readonly id: string;
    readonly signed: KeyStatement;
    readonly state: KeyLogState;
    readonly kids: readonly Grown[];
    // The newest recovery act on this branch from here down, or undefined when it leads to none.
    readonly recoveryAt: number | undefined;
}

// The fork rule after genesis: the branch that leads to the newer recovery act, then a removal, then the lower id.
const beats = (left: Grown, right: Grown): number => {
    if (left.recoveryAt !== right.recoveryAt) {
        return (left.recoveryAt ?? Number.NEGATIVE_INFINITY) > (right.recoveryAt ?? Number.NEGATIVE_INFINITY) ? -1 : 1;
    }
    const leftRemoves = removesAKey(left.signed);
    if (leftRemoves !== removesAKey(right.signed)) {
        return leftRemoves ? -1 : 1;
    }
    return left.id < right.id ? -1 : 1;
};

// The rule at place 0, where two geneses mean the genesis key signed twice: each names its own recovery key, so no
// recovery rank decides it. The genesis the reader already holds stands; one holding none takes the lower id.
const firstGenesis =
    (held: string | undefined) =>
    (left: Grown, right: Grown): number => {
        if (left.id === held || right.id === held) {
            return left.id === held ? -1 : 1;
        }
        return left.id < right.id ? -1 : 1;
    };

const subtreeIds = (node: Grown): string[] => [node.id, ...node.kids.flatMap(subtreeIds)];

export interface KeyLogOptions {
    // The id of the genesis statement this reader already holds for the author: a second genesis never displaces it.
    readonly genesis?: string | undefined;
}

// The author's key log from whatever statements were fetched, in any order, from any holders: every statement that
// parses and verifies is placed, forks are settled by the rules above, and what is left out is said with why. Fails only
// when no genesis statement of this author verifies.
export const checkKeyLog = (author: string, statements: readonly unknown[], verify: SuiteVerifier, options: KeyLogOptions = {}): Verdict<KeyLog> => {
    if (statements.length > KEY_LOG_MAX * 4) {
        return fail(`a key log is read from at most ${KEY_LOG_MAX * 4} statements`);
    }
    const dropped: DroppedStatement[] = [];
    const byId = new Map<string, KeyStatement>();
    const children = new Map<string, string[]>();
    for (const item of statements) {
        const parsed = KeyStatementSchema.safeParse(item);
        if (!parsed.success) {
            dropped.push({ id: "", reason: `a statement is malformed: ${parsed.error.issues[0]?.message ?? "malformed"}` });
            continue;
        }
        const id = statementId(parsed.data);
        if (!byId.has(id)) {
            byId.set(id, parsed.data);
            const prev = parsed.data.statement.prev ?? "";
            children.set(prev, [...(children.get(prev) ?? []), id]);
        }
    }
    const grow = (id: string, parent: KeyLogState | undefined): Grown | undefined => {
        const signed = byId.get(id);
        if (signed === undefined) {
            return undefined;
        }
        const applied = parent === undefined ? applyGenesis(signed, id, verify) : applyStatement(parent, signed, id, verify);
        if (!applied.ok) {
            dropped.push({ id, reason: applied.reason });
            return undefined;
        }
        const kids = (children.get(id) ?? []).flatMap((kid) => grow(kid, applied.value) ?? []);
        return { id, signed, state: applied.value, kids, recoveryAt: kids.reduce<number | undefined>((newest, kid) => later(newest, kid.recoveryAt), recoveryActAt(signed)) };
    };
    const roots = (children.get("") ?? []).filter((id) => byId.get(id)?.statement.author === author).flatMap((id) => grow(id, undefined) ?? []);
    let node = roots.toSorted(firstGenesis(options.genesis))[0];
    if (node === undefined) {
        return fail(`no genesis statement of ${author} verifies`);
    }
    for (const loser of roots.filter((root) => root !== node)) {
        dropped.push(...subtreeIds(loser).map((id) => ({ id, reason: `it is on a branch from a second genesis of this author (its genesis key signed two), which lost to ${node?.id ?? ""}` })));
    }
    const chain: Grown[] = [node];
    while (node.kids.length > 0) {
        const [winner, ...losers]: Grown[] = node.kids.toSorted(beats);
        if (winner === undefined) {
            break;
        }
        dropped.push(...losers.flatMap(subtreeIds).map((id) => ({ id, reason: `it is on a branch that lost the fork at place ${winner.signed.statement.n} to ${winner.id}` })));
        chain.push(winner);
        node = winner;
    }
    return pass({ state: node.state, chain: chain.map((grown) => grown.signed), dropped });
};

export type Lane = "public" | "sealed";

// Whether something `signer` signed at count `n` on a lane stands: `ok`, `void` (the key left with a lower bound), or
// `unknown` (the log never added it).
export const keyStatus = (state: KeyLogState, signer: string, lane: Lane, n: number): "ok" | "void" | "unknown" => {
    const record = state.keys.get(signer);
    if (record === undefined) {
        return "unknown";
    }
    const bound = record.removed === undefined ? Number.POSITIVE_INFINITY : lane === "sealed" ? record.removed.sealedUpTo : record.removed.upTo;
    return n <= bound ? "ok" : "void";
};

// The key in force now, by id: added and not removed.
export const keyInForce = (state: KeyLogState, keyId: string): KeyRecord | undefined => {
    const record = state.keys.get(keyId);
    return record?.removed === undefined ? record : undefined;
};
export const keysInForce = (state: KeyLogState): readonly KeyRecord[] => [...state.keys.values()].filter((record) => record.removed === undefined);

// The keys in force at a time, by the signed times of the statements that added and removed them: what to show for a
// moment in the past. Envelopes are judged by count (keyStatus), never by this, since a signed time is only a claim.
export const keysInForceAt = (state: KeyLogState, at: string): readonly KeyRecord[] =>
    [...state.keys.values()].filter((record) => record.added.at <= at && (record.removed === undefined || record.removed.at > at));

// Whether a host is a locator for this author: the s2s identity document it serves names a signing key in force here.
export const locatorBinds = (state: KeyLogState, documentKeys: { readonly hsig: string }): boolean => keyInForce(state, keyIdOf(documentKeys.hsig) ?? "") !== undefined;

// WRITING. A host builds the next statement from the log it holds, then signs it as the device (`signStatement`).

// `recovery` is the recovery key, or only its s2s/2 fingerprint (`isr2:`) when that is all the host knows of it.
export const genesisStatement = (input: { readonly key: DeviceKey; readonly recovery?: RecoveryKey | string; readonly at: string }): KeyStatementBody => {
    const author = keyIdOf(input.key.hsig);
    if (author === undefined) {
        throw new TypeError("a genesis key is an hsig/1 public key");
    }
    const statement = { v: 3 as const, author, n: 0, at: input.at, signer: author, op: "genesis" as const, key: input.key };
    return input.recovery === undefined ? statement : { ...statement, recovery: input.recovery };
};

type Next =
    | { readonly op: "add"; readonly key: DeviceKey; readonly signer: string }
    | ({ readonly op: "remove"; readonly signer: string } & Removal)
    | { readonly op: "vouch"; readonly key: DeviceKey & { readonly hkem: string; readonly sandbox: string }; readonly vouch: Vouch; readonly removes?: readonly Removal[] }
    | { readonly op: "recovery"; readonly recovery: RecoveryKey };

// The statement after the log's head: its place, its prev, a time no earlier than the head's.
export const nextStatement = (state: KeyLogState, at: string, next: Next): KeyStatementBody => {
    const placed = { v: 3 as const, author: state.author, n: state.head.n + 1, prev: state.head.id, at: at < state.head.at ? state.head.at : at };
    switch (next.op) {
        case "add":
            return { ...placed, signer: next.signer, op: "add", key: next.key };
        case "remove":
            return { ...placed, signer: next.signer, op: "remove", key: next.key, upTo: next.upTo, sealedUpTo: next.sealedUpTo };
        case "vouch": {
            const signer = keyIdOf(next.key.hsig);
            if (signer === undefined) {
                throw new TypeError("a vouched key is an hsig/1 public key");
            }
            const vouch = { ...placed, signer, op: "vouch" as const, key: next.key, vouch: next.vouch };
            return next.removes === undefined || next.removes.length === 0 ? vouch : { ...vouch, removes: [...next.removes] };
        }
        case "recovery":
            return { ...placed, signer: "recovery", op: "recovery", recovery: next.recovery };
    }
};

export const signStatement = async (statement: KeyStatementBody, sign: PayloadSigner): Promise<KeyStatement> => ({ statement, sig: await sign(SIGN_PURPOSES.keyLog, statement) });

// What an s2s/2 identity document gives a vouch statement: the successor's keys (and sandbox) and its `prev`, or
// undefined when the document carries no s2s/2 vouch.
export interface S2sDocumentLike {
    readonly sandbox: string;
    readonly keys: { readonly hsig: string; readonly hkem: string };
    readonly prev?: unknown;
}
export const vouchFromDocument = (doc: S2sDocumentLike): { readonly key: DeviceKey & { readonly hkem: string; readonly sandbox: string }; readonly vouch: Vouch } | undefined => {
    const vouch = VouchSchema.safeParse(doc.prev);
    return vouch.success ? { key: { hsig: doc.keys.hsig, hkem: doc.keys.hkem, sandbox: doc.sandbox }, vouch: vouch.data } : undefined;
};
