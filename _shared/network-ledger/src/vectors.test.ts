import { readFileSync } from "node:fs";
import { canonicalBytes, canonicalJson, utf8 } from "@intentic/network-protocol";
import { hsigPublicFromBytes, hsigSigFromBytes, hsigVerify } from "@intentic/sandbox-contract/crypto";
import { z } from "zod";
import { capWeights, closeBalance, quorumOf } from "./amounts.js";
import { keyDigest, logKeyOf } from "./chain.js";
import { certificateSetRoot, checkCloseCertificate, CloseCertificateSchema, CloseStatementSchema, closeValueId, EvidenceSchema, isHidden, proposerOf } from "./close.js";
import { fromBase64Url, HsigPublicKeySchema, ledgerIdOf, personhoodAccountOf, type HsigPublicKey } from "./codec.js";
import { KeyChainEntrySchema, keyChainEntryId, logEntryId, LogEntryProofSchema, unsignedKeyChainEntry } from "./entries.js";
import { checkpointKeyOf, genesisState } from "./ledger.js";
import { DEFAULT_PARAMS, GenesisSchema } from "./params.js";
import {
    AuthorizeActionSchema,
    BurnActionSchema,
    ConsensusRecordSchema,
    LegislationSchema,
    MoneyTransferSchema,
    PersonhoodAttestationSchema,
    PersonhoodRevocationSchema,
    RegisterActionSchema,
    VoteActionSchema,
} from "./records.js";
import { checkpointMessage, checkpointSignedBy, type HsigVerifier, KEY_CHAIN_DOMAIN, OPERATOR_DOMAIN, operatorConsent, verifyWitness } from "./signing.js";
import { LeafSchema, LightProofSchema, stateRoot, StateProofSchema, verifyState } from "./state.js";
import {
    BatchHeaderSchema,
    batchHash,
    batchRoot,
    CertificateSchema,
    checkCertificate,
    CompactCertificateSchema,
    CertifyRequestSchema,
    CertifyResponseSchema,
    LodgeRequestSchema,
    voteId,
    voteLeaf,
    VoteSchema,
    type WitnessSet,
} from "./witness.js";

/* The golden vectors in ../vectors: every valid shape parses and every invalid one is refused, and every derived value
   (ids, roots, the certificate checks with real hsig/1 signatures, the integer arithmetic) is what this code computes. */

const Json = z.json();
const read = (name: string): z.infer<typeof Json> => Json.parse(JSON.parse(readFileSync(new URL(`../vectors/${name}.json`, import.meta.url), "utf8")));
const Vector = z.object({ name: z.string().optional(), schema: z.string().optional(), why: z.string().optional(), value: z.json() });
const VectorFile = z.object({ valid: z.array(Vector), invalid: z.array(Vector) });

const SCHEMAS = new Map<string, z.ZodType>(
    Object.entries({
    MoneyTransferSchema,
    BurnActionSchema,
    VoteActionSchema,
    LegislationSchema,
    PersonhoodAttestationSchema,
    PersonhoodRevocationSchema,
    RegisterActionSchema,
    AuthorizeActionSchema,
    GenesisSchema,
    VoteSchema,
    BatchHeaderSchema,
    CertificateSchema,
    CompactCertificateSchema,
    KeyChainEntrySchema,
    LogEntryProofSchema,
    CertifyRequestSchema,
    CertifyResponseSchema,
    LodgeRequestSchema,
    CloseStatementSchema,
    CloseCertificateSchema,
    EvidenceSchema,
    StateProofSchema,
    LightProofSchema,
    }),
);
const schemaOf = (name: string | undefined): z.ZodType => {
    const schema = SCHEMAS.get(name ?? "");
    if (schema === undefined) {
        throw new Error(`no schema ${name}`);
    }
    return schema;
};

// The host's hsig/1 verifier, as a node hands it in.
const verify: HsigVerifier = (domain, message, key, sig) => {
    const publicKey = hsigPublicFromBytes("hsig/1", fromBase64Url(key.hsig) ?? new Uint8Array());
    const signature = hsigSigFromBytes("hsig/1", fromBase64Url(sig.hsig) ?? new Uint8Array());
    return publicKey !== undefined && signature !== undefined && hsigVerify("hsig/1", domain, message, signature, publicKey);
};

const records = VectorFile.parse(read("records"));
const wire = VectorFile.parse(read("wire"));
const crypto = z.looseObject({}).parse(read("crypto"));
// A hash or name the crypto vectors hold.
const text = (name: string): string => z.string().parse(crypto[name]);
const wireValue = <T>(name: string, schema: z.ZodType<T>): T => schema.parse(wire.valid.find((vector) => vector.name === name)?.value);
const recordValue = <T>(name: string, schema: z.ZodType<T>): T => schema.parse(records.valid.find((vector) => vector.name === name)?.value);

describe("record profiles", () => {
    it("accepts every valid record, and it round-trips unchanged", () => {
        expect(records.valid.length).toBeGreaterThan(10);
        for (const vector of records.valid) {
            const parsed = ConsensusRecordSchema.safeParse(vector.value);
            expect({ name: vector.name, ok: parsed.success }).toEqual({ name: vector.name, ok: true });
            expect(canonicalJson(parsed.data)).toBe(canonicalJson(vector.value));
        }
    });

    it("refuses every invalid record, under its own profile and the union", () => {
        for (const vector of records.invalid) {
            expect({ why: vector.why, own: schemaOf(vector.schema).safeParse(vector.value).success }).toEqual({ why: vector.why, own: false });
            expect({ why: vector.why, union: ConsensusRecordSchema.safeParse(vector.value).success }).toEqual({ why: vector.why, union: false });
        }
    });

    it("carries the operator's real consent signature on a RegisterAction", async () => {
        const register = recordValue("register", RegisterActionSchema);
        // The operator's key is not in the record: a witness takes it from the operator's attestation (its holder).
        const operatorKey = HsigPublicKeySchema.parse(crypto["operatorKey"]);
        expect(personhoodAccountOf(operatorKey)).toBe(register.agent["@id"]);
        const consent = (witnessKey: HsigPublicKey): Uint8Array => canonicalBytes(operatorConsent(register.ledger, "inp://alpha.example", witnessKey));
        expect(await verify(OPERATOR_DOMAIN, consent(register.witnessKey), operatorKey, register.operatorSig)).toBe(true);
        const other = wireValue("genesis", GenesisSchema).witnesses[1]?.key ?? register.witnessKey;
        expect(await verify(OPERATOR_DOMAIN, consent(other), operatorKey, register.operatorSig)).toBe(false);
    });
});

describe("wire shapes", () => {
    it("accepts every valid shape", () => {
        for (const vector of wire.valid) {
            expect({ name: vector.name, ok: schemaOf(vector.schema).safeParse(vector.value).success }).toEqual({ name: vector.name, ok: true });
        }
    });

    it("refuses every invalid shape", () => {
        for (const vector of wire.invalid) {
            expect({ why: vector.why, ok: schemaOf(vector.schema).safeParse(vector.value).success }).toEqual({ why: vector.why, ok: false });
        }
    });
});

describe("derived values", () => {
    const genesis = wireValue("genesis", GenesisSchema);
    const vote = wireValue("vote", VoteSchema);
    const certificate = wireValue("certificate", CertificateSchema);
    const keyEntry = wireValue("keyChainEntry", KeyChainEntrySchema);
    const SetVector = z.object({ epoch: z.number(), members: z.array(z.object({ witness: z.string(), weight: z.number(), keyName: z.string() })) });
    const setVector = SetVector.parse(crypto["set"]);
    const keyOf = (witness: string): HsigPublicKey => genesis.witnesses.find((entry) => entry.witness === witness)?.key ?? { hsig: "" };
    const set: WitnessSet = { epoch: setVector.epoch, members: setVector.members.map((member) => ({ witness: member.witness, weight: member.weight, key: keyOf(member.witness) })) };

    it("names the ledger by its genesis document, and accounts by their keys", () => {
        expect(ledgerIdOf(genesis)).toBe(text("ledgerId"));
        expect(genesis.founders.every((founder) => personhoodAccountOf(founder.key) === founder.account)).toBe(true);
        expect(keyEntry.account).toBe((keyEntry.key === undefined ? undefined : personhoodAccountOf(keyEntry.key)) ?? "");
    });

    it("hashes votes, batches and entries as the vectors say", () => {
        expect(Buffer.from(voteLeaf(vote)).toString("hex")).toBe(text("voteLeaf"));
        expect(voteId(vote)).toBe(text("voteId"));
        expect(keyChainEntryId(keyEntry)).toBe(text("keyChainEntryId"));
        const log = wireValue("logEntryProof", LogEntryProofSchema);
        expect(logEntryId(log.entry)).toBe(text("logEntryId"));
        const batch = wireValue("batch", BatchHeaderSchema);
        expect(z.array(z.object({ witness: z.string(), root: z.string() })).parse(crypto["batchRoots"])[4]?.root).toBe(batch.root);
        expect(certificate.signatures[0]?.batch.root).toBe(batchRoot([vote]));
    });

    it("verifies a key-chain entry's signature by the key its account is", async () => {
        const key = HsigPublicKeySchema.parse(keyEntry.key);
        expect(await verify(KEY_CHAIN_DOMAIN, canonicalBytes(unsignedKeyChainEntry(keyEntry)), key, keyEntry.sig)).toBe(true);
        const forged = { ...keyEntry, record: { ...keyEntry.record, fee: 1 } };
        expect(await verify(KEY_CHAIN_DOMAIN, canonicalBytes(unsignedKeyChainEntry(forged)), key, keyEntry.sig)).toBe(false);
    });

    it("signs a log's checkpoints with the key the state pins, and names that key in the anchor", async () => {
        const Keys = z.object({ registered: HsigPublicKeySchema, rotated: HsigPublicKeySchema, registeredDigest: z.string(), rotatedDigest: z.string() });
        const keys = Keys.parse(crypto["checkpointKeys"]);
        expect([keyDigest(keys.registered), keyDigest(keys.rotated)]).toEqual([keys.registeredDigest, keys.rotatedDigest]);
        const log = wireValue("logEntryProof", LogEntryProofSchema);
        expect(Buffer.from(checkpointMessage(log.checkpoint.body)).toString("base64")).toBe(text("checkpointMessage"));
        expect(wireValue("logVote", VoteSchema).anchor?.key).toBe(keys.registeredDigest);
        expect([await checkpointSignedBy(verify, keys.registered, log.checkpoint), await checkpointSignedBy(verify, keys.rotated, log.checkpoint)]).toEqual([true, false]);
        // A forger's checkpoint over the same log parses, and is not signed by the pinned key.
        const forged = wireValue("logEntryProofForged", LogEntryProofSchema);
        expect(forged.entry).toEqual(log.entry);
        expect(await checkpointSignedBy(verify, keys.registered, forged.checkpoint)).toBe(false);
        // The rotation names the next key and is signed by the key it replaces.
        const rotation = wireValue("logEntryProofRotation", LogEntryProofSchema);
        const record = AuthorizeActionSchema.parse(rotation.entry.record);
        expect(record.checkpointKey).toEqual(keys.rotated);
        expect(rotation.entry.key).toBe(logKeyOf(record, record.ledger) ?? "");
        expect(rotation.entry.key).toBe(`AuthorizeAction/${z.object({ authorize: z.string() }).parse(crypto["targetRkeys"]).authorize}`);
        expect([await checkpointSignedBy(verify, keys.registered, rotation.checkpoint), await checkpointSignedBy(verify, keys.rotated, rotation.checkpoint)]).toEqual([true, false]);
        // A genesis allocation to a log account pins its key from the start.
        const pinned = checkpointKeyOf(genesisState(wireValue("genesisLogAllocation", GenesisSchema)), log.account);
        expect(pinned).toEqual({ kind: "checkpoint-key", key: keys.registered, height: 0 });
        expect(checkpointKeyOf(genesisState(genesis), log.account)).toBeUndefined();
    });

    it("checks a certificate whose witnesses batched differently", async () => {
        expect(new Set(certificate.signatures.map((part) => part.batch.count)).size).toBeGreaterThan(1);
        const result = await checkCertificate(certificate, set, verify);
        expect(result).toEqual({ ok: true, weight: z.object({ weight: z.number() }).parse(crypto["certificate"]).weight });
    });

    it("refuses a certificate below the quorum, for another vote, or under another epoch's set", async () => {
        const weak = CertificateSchema.parse(crypto["weakCertificate"]);
        expect((await checkCertificate(weak, set, verify)).ok).toBe(false);
        const moved = { ...certificate, vote: { ...certificate.vote, entry: "ab".repeat(32) } };
        expect(await checkCertificate(moved, set, verify)).toEqual({ ok: false, reason: "the vote is not in inp://alpha.example's batch where it says" });
        expect((await checkCertificate(certificate, { ...set, epoch: 4 }, verify)).ok).toBe(false);
        const strange = { ...set, members: set.members.filter((member) => member.witness !== "inp://charlie.example") };
        expect((await checkCertificate(certificate, strange, verify)).ok).toBe(false);
    });

    it("checks a close certificate, and refuses it for a changed value", async () => {
        const close = wireValue("closeCertificate", CloseCertificateSchema);
        expect(closeValueId(close.value)).toBe(text("closeValueId"));
        const committed = z.object({ voteIds: z.array(z.string()), root: z.string() }).parse(crypto["certificateSetRoot"]);
        expect(certificateSetRoot(committed.voteIds.toReversed())).toBe(committed.root);
        expect((await checkCloseCertificate(close, set, verify)).ok).toBe(true);
        expect((await checkCloseCertificate({ ...close, value: { ...close.value, state: "00".repeat(32) } }, set, verify)).ok).toBe(false);
        expect((await checkCloseCertificate({ ...close, round: 1 }, set, verify)).ok).toBe(false);
        expect(proposerOf(close.value.ledger, set, 0)).toBe(text("proposerRound0"));
        expect(proposerOf(close.value.ledger, set, 1)).toBe(text("proposerRound1"));
    });

    it("carries evidence whose two statements both verify", async () => {
        const evidence = wire.valid.filter((vector) => vector.schema === "EvidenceSchema").map((vector) => EvidenceSchema.parse(vector.value));
        for (const item of evidence) {
            const key = keyOf(item.witness);
            if (item.kind === "double-vote") {
                expect(await verifyWitness(verify, key, "ledger.batch", item.first.signature.batch, item.first.signature.sig)).toBe(true);
                expect(await verifyWitness(verify, key, "ledger.batch", item.second.signature.batch, item.second.signature.sig)).toBe(true);
            } else if (item.kind === "double-close") {
                expect(await verifyWitness(verify, key, "ledger.close", item.first.statement, item.first.sig)).toBe(true);
                expect(await verifyWitness(verify, key, "ledger.close", item.second.statement, item.second.sig)).toBe(true);
            } else if (item.kind === "hidden-batch") {
                expect(await verifyWitness(verify, key, "ledger.close", item.reveal.statement, item.reveal.sig)).toBe(true);
                expect(await verifyWitness(verify, key, "ledger.batch", item.batch.header, item.batch.sig)).toBe(true);
                expect(item.reveal.statement.kind === "reveal" && isHidden(item.reveal.statement, item.batch.header, batchHash(item.batch.header))).toBe(true);
            }
        }
        expect(evidence.map((item) => item.kind).toSorted()).toEqual(["double-close", "double-vote", "hidden-batch"]);
    });

    it("roots the state, and proves a leaf and an absent one under it", () => {
        const State = z.object({ root: z.string(), leaves: z.array(z.object({ key: z.string(), value: LeafSchema })), proofs: z.array(StateProofSchema) });
        const state = State.parse(crypto["state"]);
        expect(stateRoot(new Map(state.leaves.map((leaf) => [leaf.key, leaf.value])))).toBe(state.root);
        expect(state.proofs.every((proof) => verifyState(proof, state.root))).toBe(true);
        expect(state.proofs.at(-1)?.value).toBeNull();
        const [first] = state.proofs;
        expect(first !== undefined && first.value?.kind === "account" && verifyState({ ...first, value: { ...first.value, balance: first.value.balance + 1 } }, state.root)).toBe(false);
        expect(stateRoot(new Map())).toBe("00".repeat(32));
    });

    it("does the close's arithmetic in integers", () => {
        const Row = z.object({ balance: z.number(), income: z.number(), result: z.object({ balance: z.number(), decayed: z.string(), issued: z.string(), destroyed: z.string() }) });
        for (const row of z.array(Row).parse(crypto["closeBalance"])) {
            const got = closeBalance(row.balance, row.income, DEFAULT_PARAMS);
            expect({ balance: got.balance, decayed: String(got.decayed), issued: String(got.issued), destroyed: String(got.destroyed) }).toEqual(row.result);
            expect(BigInt(row.balance) - got.decayed + got.issued - got.destroyed).toBe(BigInt(got.balance));
        }
        for (const row of z.array(z.object({ total: z.number(), quorum: z.number() })).parse(crypto["quorum"])) {
            expect(quorumOf(row.total)).toBe(row.quorum);
        }
    });

    it("shares weight under the operator cap", () => {
        const Row = z.object({
            capBps: z.number(),
            candidates: z.array(z.object({ witness: z.string(), operator: z.string(), raw: z.string() })),
            weights: z.array(z.object({ witness: z.string(), weight: z.number() })),
        });
        for (const row of z.array(Row).parse(crypto["capWeights"])) {
            const weights = capWeights(
                row.candidates.map((candidate) => ({ ...candidate, raw: BigInt(candidate.raw) })),
                row.capBps,
            );
            expect(weights).toEqual(row.weights);
            expect(weights.reduce((sum, entry) => sum + entry.weight, 0)).toBe(10_000);
            const operators = new Set(row.candidates.map((candidate) => candidate.operator));
            const cap = Math.max(row.capBps, Math.ceil(10_000 / operators.size));
            for (const operator of operators) {
                const mine = new Set(row.candidates.filter((candidate) => candidate.operator === operator).map((candidate) => candidate.witness));
                expect(weights.filter((entry) => mine.has(entry.witness)).reduce((sum, entry) => sum + entry.weight, 0)).toBeLessThanOrEqual(cap);
            }
        }
    });

    it("hashes nothing but canonical bytes", () => {
        expect(utf8(JSON.stringify({ b: 1, a: 2 }))).not.toEqual(canonicalBytes({ b: 1, a: 2 }));
    });
});
