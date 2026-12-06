import { sha256 } from "@noble/hashes/sha2.js";
import { z } from "zod";
import { canonicalBytes, HEX32, toHex } from "./bytes.js";
import { AtSchema, AuthorIdSchema, KeyIdSchema, NETWORK_PROTOCOL, type PayloadSigner, SIGN_PURPOSES, SigSchema, type SuiteVerifier, verifyPayload } from "./author-id.js";
import { type KeyLogState, keyStatus, type Lane } from "./key-log.js";
import { readRef } from "./log-refs.js";
import { edgesOf } from "./record-edges.js";
import { checkRecord, type NetworkRecord, RecordSchema } from "./records.js";
import { type Sealed, SealedSchema } from "./sealed.js";
import { fail, pass, type Verdict } from "./verdict.js";

/* THE ENVELOPE: the one wrapper intentic-network/4 carries, and a thin one (Atlas's model). It says who signed one
   schema.org record and when, and nothing about what the record means: it names no operation and no record key. Whether
   the record replaces an earlier one, takes one down, likes or follows something is read from the record itself
   (records.ts, envelope-state.ts). One of the author's device keys signs each envelope on its own, so anyone holding it
   and the author's key log verifies it: no checkpoint, no proof, no trust in whoever served it.

   `head` is exactly what the device signs (`api.identity.sign("envelope", head)`):
   - who: `author` (the author id) and `signer` (the device key's id);
   - the count: `n`, the signer's own counter on its lane, 1, 2, 3…; the public lane by default, `lane: "sealed"` for a
     sealed record, so the public count never shows private volume. A removed key's work is cut off by this count
     (key-log.ts), and how complete a holder is is measured in it (heads.ts);
   - when: `at`, the device's clock, which only orders versions of a record;
   - what: `body`, the SHA-256 of the canonical JSON of the record, or sealed record, that travels beside the head as
     `record` or `sealed`. Signing the digest rather than the record keeps the signed payload small whatever it weighs.

   The envelope's id is the SHA-256 of the canonical `{ head, sig }`.

   A HUSK is an envelope without what it carried: `{ head, sig }` alone. A holder that dropped an envelope's content (a
   later version replaced it, a DeleteAction covers it, or the holder's own policy) may keep and serve the husk. The
   signature is over the head, so a husk verifies on its own and has the envelope's id: its count is accounted for, and
   nothing of the record is left. */

export const ENVELOPE_MAX_BYTES = 512 * 1024;
export const HEAD_MAX_BYTES = 4 * 1024;

const Count = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
export const EnvelopeIdSchema = z.string().regex(HEX32, "an envelope id is SHA-256 hex");

export const EnvelopeHeadSchema = z
    .object({
        v: z.literal(4),
        author: AuthorIdSchema,
        signer: KeyIdSchema,
        n: Count.describe("The signer's count on this lane, from 1."),
        lane: z.literal("sealed").exactOptional().describe("The sealed lane; absent for the public one."),
        at: AtSchema.describe("When the device signed it: its clock, which orders versions of a record and nothing else."),
        body: z.string().regex(HEX32).describe("SHA-256 hex of the canonical record, or sealed record, it was signed with."),
    })
    .catchall(z.json());
export type EnvelopeHead = z.infer<typeof EnvelopeHeadSchema>;

const signed = { head: EnvelopeHeadSchema, sig: SigSchema.describe("The signer's hsig/1 signature over the head, for the purpose `envelope`.") };
const none = z.undefined().optional();

// A full envelope carries what its head signed: a record on the public lane, a sealed record on the sealed lane.
export const EnvelopeSchema = z
    .union([
        z.object({ ...signed, record: RecordSchema.describe("The record, on the public lane."), sealed: none }),
        z.object({ ...signed, sealed: SealedSchema.describe("The record sealed to its recipients, on the sealed lane."), record: none }),
    ])
    .refine(({ head, sealed }) => (sealed !== undefined) === (head.lane === "sealed"), { message: "a record rides the public lane and a sealed record the sealed lane" });
export type Envelope = z.infer<typeof EnvelopeSchema>;

// What is left of an envelope whose holder dropped its content: the signed head.
export const HuskSchema = z.object({ ...signed, record: none, sealed: none });
export type Husk = z.infer<typeof HuskSchema>;

// What a holder serves at a count or for an id: the envelope, or its husk.
export const ServedEnvelopeSchema = z.union([EnvelopeSchema, HuskSchema]);
export type ServedEnvelope = z.infer<typeof ServedEnvelopeSchema>;

export const isHusk = (served: ServedEnvelope): served is Husk => served.record === undefined && served.sealed === undefined;
// The husk a holder keeps once it drops an envelope's content.
export const huskOf = (served: ServedEnvelope): Husk => ({ head: served.head, sig: served.sig });

export const envelopeId = (envelope: Pick<ServedEnvelope, "head" | "sig">): string => toHex(sha256(canonicalBytes({ head: envelope.head, sig: envelope.sig })));
export const bodyDigest = (carried: NetworkRecord | Sealed): string => toHex(sha256(canonicalBytes(carried)));
export const laneOf = (head: Pick<EnvelopeHead, "lane">): Lane => (head.lane === "sealed" ? "sealed" : "public");

// WRITING. The device builds the head from what it holds (its next count on the lane, its clock) and signs it.
interface Signing {
    readonly author: string;
    readonly signer: string;
    readonly n: number;
    readonly at: string;
}
export type EnvelopeDraft = Signing & ({ readonly record: NetworkRecord; readonly sealed?: undefined } | { readonly sealed: Sealed; readonly record?: undefined });

export const envelopeHead = (draft: EnvelopeDraft): EnvelopeHead => {
    const { author, signer, n, at } = draft;
    return draft.sealed === undefined ? { v: 4, author, signer, n, at, body: bodyDigest(draft.record) } : { v: 4, author, signer, n, lane: "sealed", at, body: bodyDigest(draft.sealed) };
};

export const buildEnvelope = async (draft: EnvelopeDraft, sign: PayloadSigner): Promise<Envelope> => {
    const head = envelopeHead(draft);
    const sig = await sign(SIGN_PURPOSES.envelope, head);
    return draft.sealed === undefined ? { head, sig, record: draft.record } : { head, sig, sealed: draft.sealed };
};

/* APPROVAL. A host that lets a person approve an envelope before its device signs it (a sandbox's approvals queue) shows
   them a digest of what will be signed, leaving out what the device only takes at signing (its key, count and clock):
   `approvalDigest`. What is approved is the record itself, through its digest, so nothing about its meaning can change
   between the yes and the signature. The head may carry the host's proof of that yes as `cosign`, an unknown field to
   this version and so inside what the device signs. A reader that knows its form checks it over `approvalDigest(head)`;
   one that does not still verifies the envelope. */
export const APPROVAL_FIELD = "cosign";

export const approvalDigest = (head: Pick<EnvelopeHead, "author" | "body" | "lane">): string => {
    const approved = { protocol: NETWORK_PROTOCOL, kind: "envelope", author: head.author, body: head.body };
    return toHex(sha256(canonicalBytes(head.lane === undefined ? approved : { ...approved, lane: head.lane })));
};

export interface CheckedEnvelope {
    readonly kind: "envelope";
    readonly id: string;
    readonly envelope: Envelope;
    readonly lane: Lane;
}
export interface CheckedHusk {
    readonly kind: "husk";
    readonly id: string;
    readonly husk: Husk;
    readonly lane: Lane;
}

// Why a head is not its author's, or undefined: within its size, by the author whose key log was given, signed by a key
// the log added and whose bound covers this count, with a signature that verifies. All a husk has to show.
const headProblem = ({ head, sig }: Pick<ServedEnvelope, "head" | "sig">, state: KeyLogState, verify: SuiteVerifier): string | undefined => {
    if (canonicalBytes(head).length > HEAD_MAX_BYTES) {
        return `its head is over ${HEAD_MAX_BYTES / 1024} KB`;
    }
    if (head.author !== state.author) {
        return `it is by ${head.author}, not by the author whose key log was given (${state.author})`;
    }
    const lane = laneOf(head);
    const status = keyStatus(state, head.signer, lane, head.n);
    const signer = state.keys.get(head.signer);
    if (status === "unknown" || signer === undefined) {
        return "it is signed by a key the author's key log never added";
    }
    if (status === "void") {
        return `its signer left the author's key log before count ${head.n} on the ${lane} lane`;
    }
    return verifyPayload({ verify, suite: "hsig/1", publicKey: signer.key.hsig, purpose: SIGN_PURPOSES.envelope, payload: head, sig }) ? undefined : "its signature does not verify";
};

// Why what an envelope carries is not what its head signed, or undefined: the digest matches, and a record is one its
// author may sign (records.ts) that names authors and envelopes in this version's forms. A sealed record shows a holder
// nothing more to check; its recipients check what they open (sealed.ts).
const carriedProblem = (envelope: Envelope): string | undefined => {
    const { head, record } = envelope;
    if (bodyDigest(envelope.sealed === undefined ? envelope.record : envelope.sealed) !== head.body) {
        return "what it carries is not the body it signed";
    }
    if (record === undefined) {
        return undefined;
    }
    const checked = checkRecord(record, head.author);
    if (!checked.ok) {
        return checked.reason;
    }
    const strict = edgesOf(record).find((edge) => readRef(edge.target)?.strictLog === true);
    return strict === undefined ? undefined : `its ${strict.rel} names a host (${strict.target}); an envelope names authors by author id`;
};

const bytesOf = (envelope: Envelope): number => {
    const { head, sig } = envelope;
    return canonicalBytes(envelope.sealed === undefined ? { head, sig, record: envelope.record } : { head, sig, sealed: envelope.sealed }).length;
};

// Whether `envelope` is what its author signed: its size, its head (a signer the key log added and whose bound covers
// this count, its signature), and what it carries.
export const checkEnvelope = (envelope: Envelope, state: KeyLogState, verify: SuiteVerifier): Verdict<CheckedEnvelope> => {
    if (bytesOf(envelope) > ENVELOPE_MAX_BYTES) {
        return fail(`the envelope is over ${ENVELOPE_MAX_BYTES / 1024} KB`);
    }
    const problem = headProblem(envelope, state, verify) ?? carriedProblem(envelope);
    return problem === undefined ? pass({ kind: "envelope", id: envelopeId(envelope), envelope, lane: laneOf(envelope.head) }) : fail(problem);
};

// Whether a husk is the head its author signed. It shows that the author's device signed at this count, and nothing of
// what it signed.
export const checkHusk = (husk: Husk, state: KeyLogState, verify: SuiteVerifier): Verdict<CheckedHusk> => {
    const problem = headProblem(husk, state, verify);
    return problem === undefined ? pass({ kind: "husk", id: envelopeId(husk), husk: huskOf(husk), lane: laneOf(husk.head) }) : fail(problem);
};

// What a holder served, checked as what it is, saying which: an envelope or a husk.
export const checkServed = (served: ServedEnvelope, state: KeyLogState, verify: SuiteVerifier): Verdict<CheckedEnvelope | CheckedHusk> =>
    isHusk(served) ? checkHusk(served, state, verify) : checkEnvelope(served, state, verify);
