import { sha256 } from "@noble/hashes/sha2.js";
import { z } from "zod";
import {
    AtSchema,
    AuthorIdSchema,
    authorIdOf,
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
    SIGN_PURPOSES,
    SigSchema,
} from "../author-id.js";
import { canonicalBytes, concatBytes, HEX32, toHex, utf8 } from "../bytes.js";

/* KEY STATEMENTS (intentic-network/4): what an author's keys sign about its keys. An author's statements are a SET: none
   names the one before it, none has a place, and they are read in whatever order they arrive (key-set.ts). Six kinds:
   - `inception`: the first device key and, optionally, the recovery key (its public key, or only its s2s/2 `isr2:`
     fingerprint), signed by that device key. The author id is the hash of this statement, so a second inception by the
     same key is another author;
   - `add`: a key in force, or the recovery key, brings in a device key, which accepts that parent with a signature of
     its own (`accept`), so no key can be given a parent it did not choose;
   - `remove`: a key removes itself or a key below it (the recovery key removes any), keeping what the removed key signed
     up to a count on each of its three lanes;
   - `handover`: an s2s/2 key rotation, signed by the successor and carrying the very vouch the sandbox's identity
     document holds; the successor takes the place of the key that vouched for it;
   - `recovery`: the recovery key names its successor, and which of the handovers it vouched for still count;
   - `annul`: the recovery key names statements to read as absent.

   Every statement but the inception names its author and its signer. `add`, `remove`, `recovery` and `annul` carry the
   signer's own count on its KEYS lane (1, 2, 3…), a third lane beside the two its envelopes count on; the recovery key
   counts its own. A handover carries none: it is how its signer enters, and a count could only be used to cut it off.
   A statement the recovery key signs carries that key (`recoveryKey`, 96 bytes), so a set whose inception names it only
   by fingerprint checks the statement with nothing else in hand. */

// The most statements a holder keeps for one author, and the most a key may need to be verified from nothing (its
// inception included), which is also the most a push carries (doors/node-wire.ts STATEMENTS_CARRIED_MAX). A statement
// is about 20 KB, most of it post-quantum keys and signatures, so a whole path stays under a megabyte.
export const KEY_SET_MAX = 1024;
export const KEY_PATH_MAX = 32;
export const KEEPS_MAX = 256;
export const ANNULS_MAX = 64;
export const HANDOVER_REMOVES_MAX = 8;

const StatementIdSchema = z.string().regex(HEX32, "a statement id is SHA-256 hex");
const Count = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const Bound = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

// What a key that leaves keeps: what it signed up to these counts stays valid, everything above is void.
const boundFields = {
    upTo: Bound.describe("The last count on the public lane still valid; 0 voids them all."),
    sealedUpTo: Bound.describe("The last count on the sealed lane still valid."),
    keysUpTo: Bound.describe("The last count on the keys lane still valid: a key it added above this count never counts."),
};
export const BoundsSchema = z.object(boundFields).catchall(z.json());
export type Bounds = z.infer<typeof BoundsSchema>;
export const RemovalSchema = z.object({ key: KeyIdSchema, ...boundFields }).catchall(z.json());
export type Removal = z.infer<typeof RemovalSchema>;

// The s2s/2 `prev` of an identity document, exactly as the daemon makes it (`vouchFor`): an s2s/2 key set's vouch for
// its successor, or an s2s/2 recovery key's. s2s/1 vouches are not read: s2s/1 keys sign nothing in intentic-network/4.
const VouchedAt = z.number().int().nonnegative();
export const VouchSchema = z.union([
    z
        .object({
            by: z.literal("key"),
            fingerprint: z.string().regex(/^isk2:[a-z2-7]{52}$/u),
            keys: z.object({ hsig: HsigKeySchema, hkem: HkemKeySchema }).catchall(z.json()),
            at: VouchedAt,
            sig: z.object({ hsig: SigSchema }).catchall(z.json()),
        })
        .catchall(z.json()),
    z
        .object({
            by: z.literal("recovery"),
            fingerprint: RecoveryFingerprintSchema,
            keys: z.object({ hsigRoot: HsigRootKeySchema }).catchall(z.json()),
            at: VouchedAt,
            sig: z.object({ hsigRoot: SigSchema }).catchall(z.json()),
        })
        .catchall(z.json()),
]);
export type Vouch = z.infer<typeof VouchSchema>;

// The successor of an s2s rotation: a sandbox's whole s2s/2 key set, so its fingerprint can be recomputed.
export const SandboxKeySchema = DeviceKeySchema.extend({ hkem: HkemKeySchema, sandbox: z.string().min(1).max(100) });
export type SandboxKey = z.infer<typeof SandboxKeySchema>;

const written = {
    v: z.literal(4),
    author: AuthorIdSchema,
    at: AtSchema.describe("When it was signed: the signer's word, shown to people and never used to decide anything."),
};
const counted = {
    ...written,
    signer: z.union([KeyIdSchema, z.literal("recovery")]).describe("The key id that signed, or `recovery`."),
    n: Count.describe("The signer's own count on its keys lane, from 1."),
    recoveryKey: RecoveryKeySchema.exactOptional().describe("The recovery key that signed, when `signer` is `recovery`."),
};
const byRecovery = {
    ...written,
    signer: z.literal("recovery"),
    n: Count.describe("The recovery key's own count, from 1."),
    recoveryKey: RecoveryKeySchema.describe("The recovery key that signed."),
};

const Bodies = z.discriminatedUnion("op", [
    z
        .object({
            v: z.literal(4),
            op: z.literal("inception"),
            at: written.at,
            key: DeviceKeySchema,
            recovery: z.union([RecoveryKeySchema, RecoveryFingerprintSchema]).exactOptional().describe("The recovery key, or only its s2s/2 fingerprint."),
        })
        .catchall(z.json()),
    z.object({ ...counted, op: z.literal("add"), key: DeviceKeySchema, accept: SigSchema.describe("The added key's own signature over `{ v, author, key, parent }`.") }).catchall(z.json()),
    z
        .object({
            ...counted,
            op: z.literal("remove"),
            key: KeyIdSchema,
            ...boundFields,
            keeps: z.array(StatementIdSchema).max(KEEPS_MAX).exactOptional().describe("The only statements carrying the removed key's signature that still count."),
        })
        .catchall(z.json()),
    z
        .object({
            ...written,
            signer: KeyIdSchema.describe("The successor's key id: the key the handover brings in signs it."),
            op: z.literal("handover"),
            key: SandboxKeySchema,
            vouch: VouchSchema,
            retires: BoundsSchema.exactOptional().describe("What the key that vouched keeps; absent when the recovery key vouched."),
            removes: z.array(RemovalSchema).min(1).max(HANDOVER_REMOVES_MAX).exactOptional().describe("The sandbox's earlier keys that leave with a recovery."),
        })
        .catchall(z.json()),
    z
        .object({
            ...byRecovery,
            op: z.literal("recovery"),
            recovery: RecoveryKeySchema.describe("The next recovery key."),
            keeps: z.array(StatementIdSchema).max(KEEPS_MAX).exactOptional().describe("The only handovers the outgoing recovery key vouched for that still count."),
        })
        .catchall(z.json()),
    z.object({ ...byRecovery, op: z.literal("annul"), statements: z.array(StatementIdSchema).min(1).max(ANNULS_MAX) }).catchall(z.json()),
]);
type Body = z.infer<typeof Bodies>;

const handoverProblem = (statement: Extract<Body, { op: "handover" }>): string | undefined => {
    if (statement.signer !== keyIdOf(statement.key.hsig)) {
        return "a handover is signed by the key it brings in";
    }
    if ((statement.vouch.by === "key") !== (statement.retires !== undefined)) {
        return "a handover says what the key it replaces keeps (`retires`), and nothing of the kind when the recovery key vouched";
    }
    return statement.removes !== undefined && statement.vouch.by !== "recovery" ? "only a handover the recovery key vouched for removes other keys" : undefined;
};

// Why a statement that parses is still not one: what its fields must agree on.
const fieldsProblem = (statement: Body): string | undefined => {
    if (statement.op === "inception" || statement.op === "annul") {
        return undefined;
    }
    if (statement.op === "handover") {
        return handoverProblem(statement);
    }
    if (statement.op === "recovery") {
        return statement.recovery.hsigRoot === statement.recoveryKey.hsigRoot ? "a `recovery` statement names another key than the one that signs it" : undefined;
    }
    if ((statement.signer === "recovery") !== (statement.recoveryKey !== undefined)) {
        return "a statement the recovery key signs carries that key (`recoveryKey`), and no other statement does";
    }
    if (statement.op === "remove" && statement.signer === statement.key && (statement.keysUpTo < statement.n || statement.keeps !== undefined)) {
        return "a key that removes itself keeps its own statements up to this one, and names no `keeps`";
    }
    return undefined;
};

export const KeyStatementBodySchema = Bodies.superRefine((statement, context) => {
    const problem = fieldsProblem(statement);
    if (problem !== undefined) {
        context.addIssue({ code: "custom", message: problem });
    }
});
export type KeyStatementBody = z.infer<typeof KeyStatementBodySchema>;
export type InceptionBody = Extract<KeyStatementBody, { op: "inception" }>;
export type AddBody = Extract<KeyStatementBody, { op: "add" }>;
export type RemoveBody = Extract<KeyStatementBody, { op: "remove" }>;
export type HandoverBody = Extract<KeyStatementBody, { op: "handover" }>;
export type RecoveryBody = Extract<KeyStatementBody, { op: "recovery" }>;
export type AnnulBody = Extract<KeyStatementBody, { op: "annul" }>;

export const KeyStatementSchema = z.object({ statement: KeyStatementBodySchema, sig: SigSchema });
export type KeyStatement = z.infer<typeof KeyStatementSchema>;

const STATEMENT_LABEL = "intentic-network/4 statement\n";

// A statement's id: SHA-256 hex over a label and the canonical JSON of what it says. Its signature is left out, since
// hsig/1 signs anew each time: one statement signed twice is one statement, and nobody can try signatures for an id.
export const statementId = (signed: { readonly statement: KeyStatementBody }): string => toHex(sha256(concatBytes(utf8(STATEMENT_LABEL), canonicalBytes(signed.statement))));

// The author a statement belongs to: the one an inception starts, or the one any other names.
export const authorOf = (statement: KeyStatementBody): string => (statement.op === "inception" ? authorIdOf(statement) : statement.author);

// What a key signs to accept a parent, for the purpose `key-accept`: `parent` is the key id that adds it, or `recovery`.
export const acceptPayload = (input: { readonly author: string; readonly key: string; readonly parent: string }) => ({ v: 4 as const, author: input.author, key: input.key, parent: input.parent });

// WRITING. A host builds a statement, then signs it as the device (`signStatement`). The count is the signer's next on
// its keys lane: `nextCount` in key-set-state.ts reads it from the set the host holds.

// `recovery` is the recovery key, or only its s2s/2 fingerprint (`isr2:`) when that is all the host knows of it.
export const inceptionStatement = (input: { readonly key: DeviceKey; readonly recovery?: RecoveryKey | string; readonly at: string }): InceptionBody => {
    if (keyIdOf(input.key.hsig) === undefined) {
        throw new TypeError("an inception key is an hsig/1 public key");
    }
    const statement = { v: 4 as const, op: "inception" as const, at: input.at, key: input.key };
    return input.recovery === undefined ? statement : { ...statement, recovery: input.recovery };
};

// The added key's acceptance of its parent, signed by the added key itself.
export const signAccept = (input: { readonly author: string; readonly key: string; readonly parent: string }, sign: PayloadSigner): Promise<string> =>
    sign(SIGN_PURPOSES.keyAccept, acceptPayload(input));

interface Counted {
    readonly author: string;
    // A key id, or `recovery`, which then names the recovery key that signs (`recoveryKey`).
    readonly signer: string;
    readonly n: number;
    readonly at: string;
    readonly recoveryKey?: RecoveryKey | undefined;
}

export const addStatement = (input: Counted & { readonly key: DeviceKey; readonly accept: string }): AddBody => {
    const statement: AddBody = { v: 4, author: input.author, signer: input.signer, n: input.n, at: input.at, op: "add", key: input.key, accept: input.accept };
    if (input.recoveryKey !== undefined) {
        statement.recoveryKey = input.recoveryKey;
    }
    return statement;
};

export const removeStatement = (
    input: Counted & { readonly key: string; readonly upTo: number; readonly sealedUpTo: number; readonly keysUpTo: number; readonly keeps?: readonly string[] | undefined },
): RemoveBody => {
    const statement: RemoveBody = { v: 4, author: input.author, signer: input.signer, n: input.n, at: input.at, op: "remove", key: input.key, upTo: input.upTo, sealedUpTo: input.sealedUpTo, keysUpTo: input.keysUpTo };
    if (input.recoveryKey !== undefined) {
        statement.recoveryKey = input.recoveryKey;
    }
    if (input.keeps !== undefined) {
        statement.keeps = [...input.keeps];
    }
    return statement;
};

export interface HandoverInput {
    readonly author: string;
    readonly at: string;
    readonly key: SandboxKey;
    readonly vouch: Vouch;
    readonly retires?: Bounds | undefined;
    readonly removes?: readonly Removal[] | undefined;
}
export const handoverStatement = (input: HandoverInput): HandoverBody => {
    const signer = keyIdOf(input.key.hsig);
    if (signer === undefined) {
        throw new TypeError("a handed-over key is an hsig/1 public key");
    }
    const statement: HandoverBody = { v: 4, author: input.author, signer, at: input.at, op: "handover", key: input.key, vouch: input.vouch };
    if (input.retires !== undefined) {
        statement.retires = input.retires;
    }
    if (input.removes !== undefined && input.removes.length > 0) {
        statement.removes = [...input.removes];
    }
    return statement;
};

interface ByRecovery {
    readonly author: string;
    readonly n: number;
    readonly at: string;
    // The recovery key that signs.
    readonly recoveryKey: RecoveryKey;
}

// The recovery key names its successor. `keeps` lists the handovers the outgoing key vouched for that still count
// (`recoveryHandovers` in key-set.ts lists the ones a set rests on). Left out, none does.
export const recoveryStatement = (input: ByRecovery & { readonly recovery: RecoveryKey; readonly keeps?: readonly string[] | undefined }): RecoveryBody => {
    const statement: RecoveryBody = { v: 4, author: input.author, signer: "recovery", n: input.n, at: input.at, recoveryKey: input.recoveryKey, op: "recovery", recovery: input.recovery };
    if (input.keeps !== undefined) {
        statement.keeps = [...input.keeps];
    }
    return statement;
};

export const annulStatement = (input: ByRecovery & { readonly statements: readonly string[] }): AnnulBody => ({
    v: 4,
    author: input.author,
    signer: "recovery",
    n: input.n,
    at: input.at,
    recoveryKey: input.recoveryKey,
    op: "annul",
    statements: [...input.statements],
});

export const signStatement = async (statement: KeyStatementBody, sign: PayloadSigner): Promise<KeyStatement> => ({ statement, sig: await sign(SIGN_PURPOSES.keySet, statement) });

// What an s2s/2 identity document gives a handover statement: the successor's keys (and sandbox) and its `prev`, or
// undefined when the document carries no s2s/2 vouch.
export interface S2sDocumentLike {
    readonly sandbox: string;
    readonly keys: { readonly hsig: string; readonly hkem: string };
    readonly prev?: unknown;
}
export const vouchFromDocument = (doc: S2sDocumentLike): { readonly key: SandboxKey; readonly vouch: Vouch } | undefined => {
    const vouch = VouchSchema.safeParse(doc.prev);
    return vouch.success ? { key: { hsig: doc.keys.hsig, hkem: doc.keys.hkem, sandbox: doc.sandbox }, vouch: vouch.data } : undefined;
};
