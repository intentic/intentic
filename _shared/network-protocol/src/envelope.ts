import { sha256 } from "@noble/hashes/sha2.js";
import { z } from "zod";
import { canonicalBytes, HEX32, toHex } from "./bytes.js";
import { AtSchema, AuthorIdSchema, KeyIdSchema, NETWORK_PROTOCOL, type PayloadSigner, SIGN_PURPOSES, SigSchema, type SuiteVerifier, verifyPayload } from "./author-id.js";
import { type KeyLogState, keyStatus, type Lane } from "./key-log.js";
import { readRef } from "./log-refs.js";
import { edgesOf } from "./record-edges.js";
import { RecordKeySchema } from "./record-key.js";
import { checkRecord, isConsensusTier, type NetworkRecord, RecordSchema } from "./records.js";
import { checkSealedKey, type Sealed, SealedSchema } from "./sealed.js";
import { fail, pass, type Verdict } from "./verdict.js";

/* THE ENVELOPE: the one wrapper intentic-network/3 carries. One envelope holds one operation on one record key of one
   author, signed on its own by one of the author's device keys, so anyone holding it and the author's key log verifies
   it: no checkpoint, no proof, no trust in whoever served it.

   `head` is exactly what the device signs (`api.identity.sign("envelope", head)`):
   - who: `author` (the author id) and `signer` (the device key's id);
   - the count: `n`, the signer's own counter on its lane, 1, 2, 3…; the public lane by default, `lane: "sealed"` for a
     sealed record, so the public count never shows private volume;
   - when: `at`, the device's clock, which only orders versions of a record;
   - what: `op` (`put` or `del`), the record `key`, and for a put `body`, the SHA-256 of the record's (or the sealed
     record's) canonical JSON, which travels beside the head as `record` or `sealed`;
   - `erases`: earlier envelopes of this author, by signer, count and lane, whose content holders delete.
   Signing the body's digest rather than the body keeps the signed payload small whatever the record weighs.

   The envelope's id is the SHA-256 of the canonical `{ head, sig }`. A holder that erased an envelope serves a stub in
   its place, `{ erased: { author, signer, n, lane? }, by: <eraser's id> }`, which carries none of the content and is
   explained by the eraser: the gap in the count is accounted for. */

export const ENVELOPE_MAX_BYTES = 512 * 1024;
export const HEAD_MAX_BYTES = 4 * 1024;
export const ERASES_MAX = 64;

const Count = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
export const EnvelopeIdSchema = z.string().regex(HEX32, "an envelope id is SHA-256 hex");
const SealedLane = z.literal("sealed").exactOptional().describe("The sealed lane; absent for the public one.");

// An earlier envelope named for erasure: by the key that signed it, its count and its lane.
export const ErasureSchema = z.object({ signer: KeyIdSchema, n: Count, lane: SealedLane }).catchall(z.json());
export type Erasure = z.infer<typeof ErasureSchema>;

const laneName = (lane: "sealed" | undefined): Lane => (lane === "sealed" ? "sealed" : "public");
const sameSlot = (left: { readonly signer: string; readonly n: number; readonly lane?: "sealed" | undefined }, right: typeof left): boolean =>
    left.signer === right.signer && left.n === right.n && laneName(left.lane) === laneName(right.lane);

export const EnvelopeHeadSchema = z
    .object({
        v: z.literal(3),
        author: AuthorIdSchema,
        signer: KeyIdSchema,
        n: Count.describe("The signer's count on this lane, from 1."),
        lane: SealedLane,
        at: AtSchema.describe("When the device signed it: its clock, which orders versions of a record and nothing else."),
        op: z.enum(["put", "del"]),
        key: RecordKeySchema,
        body: z.string().regex(HEX32).exactOptional().describe("A put's: SHA-256 hex of the canonical record, or sealed record, it carries."),
        erases: z.array(ErasureSchema).min(1).max(ERASES_MAX).exactOptional(),
    })
    .catchall(z.json())
    .superRefine((head, context) => {
        if ((head.op === "put") !== (head.body !== undefined)) {
            context.addIssue({ code: "custom", message: "a put names its body's digest and a del names none" });
        }
        const erases = head.erases ?? [];
        if (erases.some((erasure, at) => sameSlot(erasure, head) || erases.findIndex((other) => sameSlot(other, erasure)) !== at)) {
            context.addIssue({ code: "custom", message: "erases names other envelopes, each once" });
        }
    });
export type EnvelopeHead = z.infer<typeof EnvelopeHeadSchema>;

export const EnvelopeSchema = z
    .object({
        head: EnvelopeHeadSchema,
        sig: SigSchema.describe("The signer's hsig/1 signature over the head, for the purpose `envelope`."),
        record: RecordSchema.optional().describe("A public put's record."),
        sealed: SealedSchema.optional().describe("A sealed put's record, sealed to its recipients."),
    })
    .superRefine(({ head, record, sealed }, context) => {
        const carried = head.op === "del" ? "none" : head.lane === "sealed" ? "sealed" : "record";
        if ((record !== undefined) !== (carried === "record") || (sealed !== undefined) !== (carried === "sealed")) {
            context.addIssue({ code: "custom", message: "a del carries nothing, a public put its record, a sealed put its sealed record" });
        }
    });
export type Envelope = z.infer<typeof EnvelopeSchema>;

// What a holder serves in place of an envelope it erased.
export const ErasedSchema = z.object({
    erased: z.object({ author: AuthorIdSchema, signer: KeyIdSchema, n: Count, lane: SealedLane }),
    by: EnvelopeIdSchema.describe("The id of the envelope that erased it."),
});
export type Erased = z.infer<typeof ErasedSchema>;
export const ServedEnvelopeSchema = z.union([EnvelopeSchema, ErasedSchema]);
export type ServedEnvelope = z.infer<typeof ServedEnvelopeSchema>;

export const envelopeId = (envelope: Pick<Envelope, "head" | "sig">): string => toHex(sha256(canonicalBytes({ head: envelope.head, sig: envelope.sig })));
export const bodyDigest = (carried: NetworkRecord | Sealed): string => toHex(sha256(canonicalBytes(carried)));
export const laneOf = (head: Pick<EnvelopeHead, "lane">): Lane => laneName(head.lane);

// WRITING. The device builds the head from what it holds (its next count on the lane, its clock) and signs it.
export interface EnvelopeDraft {
    readonly author: string;
    readonly signer: string;
    readonly n: number;
    readonly at: string;
    readonly key: string;
    readonly op: "put" | "del";
    readonly record?: NetworkRecord;
    readonly sealed?: Sealed;
    readonly delLane?: Lane;
    readonly erases?: readonly Erasure[];
}

export const envelopeHead = (draft: EnvelopeDraft): EnvelopeHead => {
    const carried = draft.op === "put" ? (draft.record ?? draft.sealed) : undefined;
    const sealedLane = draft.sealed !== undefined || (draft.op === "del" && draft.delLane === "sealed");
    const head: EnvelopeHead = { v: 3, author: draft.author, signer: draft.signer, n: draft.n, at: draft.at, op: draft.op, key: draft.key };
    if (sealedLane) {
        head.lane = "sealed";
    }
    if (carried !== undefined) {
        head.body = bodyDigest(carried);
    }
    if (draft.erases !== undefined && draft.erases.length > 0) {
        head.erases = draft.erases.map((erasure) => ({ ...erasure }));
    }
    return head;
};

export const buildEnvelope = async (draft: EnvelopeDraft, sign: PayloadSigner): Promise<Envelope> => {
    const head = envelopeHead(draft);
    const sig = await sign(SIGN_PURPOSES.envelope, head);
    if (draft.op === "del") {
        return { head, sig };
    }
    return draft.sealed === undefined ? { head, sig, record: draft.record } : { head, sig, sealed: draft.sealed };
};

/* APPROVAL. A host that lets a person approve an envelope before its device signs it (a sandbox's approvals queue) shows
   them a digest of what will be signed, leaving out what the device only takes at signing (its key, count and clock):
   `approvalDigest`. The head may carry the host's proof of that yes as `cosign`, an unknown field to this version and so
   inside what the device signs. A reader that knows its form checks it over `approvalDigest(head)`; one that does not
   still verifies the envelope. */
export const APPROVAL_FIELD = "cosign";

// What a person approves: the head without its key, count and clock.
interface Approved {
    readonly protocol: typeof NETWORK_PROTOCOL;
    readonly kind: "envelope";
    readonly author: string;
    readonly op: EnvelopeHead["op"];
    readonly key: string;
    body?: string;
    lane?: "sealed";
    erases?: Erasure[];
}

export const approvalDigest = (head: Pick<EnvelopeHead, "author" | "op" | "key" | "body" | "lane" | "erases">): string => {
    const approved: Approved = { protocol: NETWORK_PROTOCOL, kind: "envelope", author: head.author, op: head.op, key: head.key };
    if (head.body !== undefined) {
        approved.body = head.body;
    }
    if (head.lane !== undefined) {
        approved.lane = head.lane;
    }
    if (head.erases !== undefined && head.erases.length > 0) {
        approved.erases = head.erases.map((erasure) => (erasure.lane === undefined ? { signer: erasure.signer, n: erasure.n } : { signer: erasure.signer, n: erasure.n, lane: erasure.lane }));
    }
    return toHex(sha256(canonicalBytes(approved)));
};

export interface CheckedEnvelope {
    readonly id: string;
    readonly envelope: Envelope;
    readonly lane: Lane;
}

// Why what a put carries is not what its head signed, or undefined: the digest matches, a record fits its key and
// profile and names authors and envelopes in intentic-network/3's forms, a sealed record sits at a record key.
const carriedProblem = ({ head, record, sealed }: Envelope): string | undefined => {
    const carried = record ?? sealed;
    if (carried === undefined) {
        return undefined;
    }
    if (bodyDigest(carried) !== head.body) {
        return "what it carries is not the body it signed";
    }
    const checked = record === undefined ? checkSealedKey(head.key) : checkRecord(head.key, record);
    if (!checked.ok) {
        return checked.reason;
    }
    const strict = record === undefined ? undefined : edgesOf(record).find((edge) => readRef(edge.target)?.strictLog === true);
    return strict === undefined ? undefined : `its ${strict.rel} names a host (${strict.target}); an envelope names authors by author id`;
};

// Whether `envelope` is what its author signed: its size, a signer the key log added and whose bound covers this count,
// its signature, and what it carries.
export const checkEnvelope = (envelope: Envelope, state: KeyLogState, verify: SuiteVerifier): Verdict<CheckedEnvelope> => {
    const { head } = envelope;
    if (canonicalBytes(head).length > HEAD_MAX_BYTES || canonicalBytes(envelope).length > ENVELOPE_MAX_BYTES) {
        return fail(`the envelope is over its size limit (head ${HEAD_MAX_BYTES / 1024} KB, all ${ENVELOPE_MAX_BYTES / 1024} KB)`);
    }
    if (head.author !== state.author) {
        return fail(`it is by ${head.author}, not by the author whose key log was given (${state.author})`);
    }
    const lane = laneOf(head);
    const status = keyStatus(state, head.signer, lane, head.n);
    const signer = state.keys.get(head.signer);
    if (status === "unknown" || signer === undefined) {
        return fail("it is signed by a key the author's key log never added");
    }
    if (status === "void") {
        return fail(`its signer left the author's key log before count ${head.n} on the ${lane} lane`);
    }
    if (!verifyPayload({ verify, suite: "hsig/1", publicKey: signer.key.hsig, purpose: SIGN_PURPOSES.envelope, payload: head, sig: envelope.sig })) {
        return fail("its signature does not verify");
    }
    const problem = carriedProblem(envelope);
    return problem === undefined ? pass({ id: envelopeId(envelope), envelope, lane }) : fail(problem);
};

// The stub a holder serves for an envelope `eraser` erased.
export const stubOf = (envelope: Envelope, eraserId: string): Erased => {
    const { author, signer, n, lane } = envelope.head;
    return { erased: lane === undefined ? { author, signer, n } : { author, signer, n, lane }, by: eraserId };
};

// Whether a stub is explained: `eraser` (checked) is the envelope it says, of the same author, and names its slot.
export const checkErased = (stub: Erased, eraser: CheckedEnvelope): Verdict<Erased> => {
    const { head } = eraser.envelope;
    if (eraser.id !== stub.by || head.author !== stub.erased.author) {
        return fail("the stub names another eraser");
    }
    return (head.erases ?? []).some((erasure) => sameSlot(erasure, stub.erased)) ? pass(stub) : fail(`its eraser does not name count ${stub.erased.n} of ${stub.erased.signer}`);
};

// Whether the envelopes an eraser names are ones it may erase, among those the checker holds for each slot: never a
// consensus-tier record. A holder checks it before it erases; a reader that kept one checks it too.
export const checkEnvelopeErasures = (eraser: Envelope, held: (erasure: Erasure) => readonly Envelope[]): Verdict<Envelope> => {
    const named = (eraser.head.erases ?? []).find((erasure) => held(erasure).some((envelope) => envelope.head.author === eraser.head.author && envelope.record !== undefined && isConsensusTier(envelope.record)));
    return named === undefined ? pass(eraser) : fail(`it erases count ${named.n} of ${named.signer}, which is on the consensus tier`);
};
