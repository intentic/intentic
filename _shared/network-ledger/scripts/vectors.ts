import { writeFileSync } from "node:fs";
import { sha256 } from "@noble/hashes/sha2.js";
import { canonicalBytes, checkpointBody, type Entry, entryLeaf, inclusionProof, originOf, rootOf, targetRkey, toBase64, toHex, utf8 } from "@intentic/network-protocol";
import { type HsigKeyPair, hsigKeyPairFromSeed, hsigPublicToBytes, hsigSign, hsigSigToBytes } from "@intentic/sandbox-contract/crypto";
import * as L from "../src/index.js";

/* THE GOLDEN VECTORS (README, Commands): writes ../vectors/{records,wire,crypto}.json, which src/vectors.test.ts reads
   back. Deterministic: every key from a fixed seed, every signature hsig/1 with deterministic ML-DSA-87, every time
   fixed, so a run on unchanged sources rewrites the files byte for byte. Run: pnpm --filter @intentic/network-ledger vectors. */

const OUT = new URL("../vectors/", import.meta.url);

// A value the vectors built a line above: always there.
const must = <T>(value: T | undefined | null, what: string): T => {
    if (value === undefined || value === null) {
        throw new Error(`no ${what}`);
    }
    return value;
};

const seed = (name: string): Uint8Array => {
    const out = new Uint8Array(64);
    out.set(sha256(utf8(`intentic-ledger/1 vector ${name} ed25519`)), 0);
    out.set(sha256(utf8(`intentic-ledger/1 vector ${name} ml-dsa-87`)), 32);
    return out;
};
const keys = new Map<string, HsigKeyPair>();
const pair = (name: string): HsigKeyPair => {
    const found = keys.get(name) ?? hsigKeyPairFromSeed("hsig/1", seed(name));
    keys.set(name, found);
    return found;
};
const pub = (name: string): L.HsigPublicKey => ({ hsig: L.toBase64Url(hsigPublicToBytes(pair(name).public)) });
const sign = (name: string, domain: string, message: Uint8Array): L.HsigSig => ({ hsig: L.toBase64Url(hsigSigToBytes(hsigSign(domain, message, pair(name), true))) });
const witnessSign = <T>(name: string, purpose: L.WitnessPurpose, statement: T): L.HsigSig => sign(name, L.EXTENSION_SUITE_DOMAIN, L.witnessMessage(purpose, statement));
const blob = (text: string): string => L.niOf(sha256(utf8(text)));
const accountOf = (key: L.HsigPublicKey): string => must(L.personhoodAccountOf(key), "personhood account");
const amountOf = (value: number) => ({ "@type": "MonetaryAmount", currency: "uFAIRS", value }) as const;

// ---- genesis
const WITNESSES = ["alpha.example", "bravo.example", "charlie.example", "delta.example", "echo.example", "foxtrot.example", "golf.example"].map((host) => `inp://${host}`);
const witnessAt = (at: number): string => must(WITNESSES[at], `witness ${String(at)}`);
const founderKey = pub("founder");
const founder = accountOf(founderKey);
const operators = WITNESSES.map((_, at) => accountOf(pub(`operator-${String(at)}`)));
const genesis: L.Genesis = {
    v: 1,
    kind: "genesis",
    protocol: "intentic-ledger/1",
    startsAt: "2027-01-01T00:00:00.000Z",
    core: { version: "1.0.0", sha256: toHex(sha256(utf8("ledger-core 1.0.0 tarball"))) },
    params: L.DEFAULT_PARAMS,
    founders: [{ account: founder, key: founderKey }],
    witnesses: WITNESSES.map((witness, at) => ({ witness, key: pub(witness), operator: must(operators[at], "operator") })),
    verifiers: [{ account: "inp://verify.example", ns: ["person", "operator"], capPerEpoch: 1000, maxAssurance: "substantial" }],
    eras: [{ era: 0, fromEpoch: 0, toEpoch: 730, committee: ["inp://oprf-1.example", "inp://oprf-2.example", "inp://oprf-3.example", "inp://oprf-4.example", "inp://oprf-5.example"], threshold: 3 }],
    allocations: [{ account: founder, amount: 1_000_000_000 }],
    document: { "@id": blob("The founding text of the vector ledger.") },
};
const ledger = L.ledgerIdOf(genesis);
const set: L.WitnessSet = { epoch: 3, members: WITNESSES.map((witness) => ({ witness, weight: 1428 + (witness === WITNESSES[0] ? 4 : 0), key: pub(witness) })) };

// The registry whose log the log vectors read: registered with the key "registry", rotating to "registry-2".
const regAddress = "witness-registry.example";
const regAccount = `inp://${regAddress}`;
const registryKey = pub("registry");
const rotatedKey = pub("registry-2");
// A genesis that funds the registry and pins its checkpoint key, as every allocation to a log account must.
const genesisLogAllocation: L.Genesis = { ...genesis, allocations: [...genesis.allocations, { account: regAccount, amount: 5_000_000, checkpointKey: registryKey }] };

// ---- records
const base = { "@context": "https://schema.org", additionalType: "intentic-ledger/1", ledger } as const;
const person = pub("person-1");
const personAccount = accountOf(person);
const payee = accountOf(pub("person-2"));
const work = `inp://writer.example/12/${toHex(sha256(utf8("a work")))}`;
const records = {
    transfer: { ...base, "@type": "MoneyTransfer", previous: toHex(sha256(utf8("prev"))), recipient: { "@id": payee }, amount: amountOf(2_500_000) },
    burn: { ...base, "@type": "BurnAction", object: { "@id": work }, registry: { "@id": witnessAt(0) }, amount: amountOf(1_000_000) },
    burnWithFee: { ...base, "@type": "BurnAction", fee: 100_000, object: { "@id": work }, registry: { "@id": witnessAt(1) }, amount: amountOf(1) },
    vote: { ...base, "@type": "VoteAction", object: { "@id": L.niOf(sha256(utf8("law"))) }, actionOption: "yes" },
    lawParameters: { ...base, "@type": "Legislation", legislationType: "parameters", changes: { params: { transfers: true, entryFee: 50_000 } }, document: { "@id": blob("Turn transfers on.") } },
    lawVerifiers: {
        ...base,
        "@type": "Legislation",
        legislationType: "verifiers",
        changes: { add: [{ account: "inp://eid-verify.example", ns: ["person"], capPerEpoch: 5000, maxAssurance: "high" }], remove: ["inp://verify.example"] },
        document: { "@id": blob("Add an eID verifier.") },
    },
    lawEras: {
        ...base,
        "@type": "Legislation",
        legislationType: "eras",
        changes: { add: [{ era: 1, fromEpoch: 731, toEpoch: 1461, committee: ["inp://oprf-1.example", "inp://oprf-2.example", "inp://oprf-6.example"], threshold: 2 }] },
        document: { "@id": blob("Era 1.") },
    },
    lawUpgrade: { ...base, "@type": "Legislation", legislationType: "upgrade", changes: { core: { version: "1.1.0", sha256: toHex(sha256(utf8("ledger-core 1.1.0"))) }, activatesEpoch: 400 }, document: { "@id": blob("Upgrade.") } },
    lawHandover: { ...base, "@type": "Legislation", legislationType: "handover", changes: {}, document: { "@id": blob("The founders step down.") } },
    attestation: {
        ...base,
        "@type": "PersonhoodAttestation",
        era: 0,
        ns: "person",
        tag: toHex(sha256(utf8("oprf output"))),
        holder: person,
        verifier: { "@id": "inp://verify.example" },
        method: "in-person",
        assurance: "substantial",
        notBefore: 0,
        notAfter: 730,
    },
    revocation: { ...base, "@type": "PersonhoodRevocation", attestation: { "@id": `inp://verify.example/40/${toHex(sha256(utf8("att")))}` }, reason: "key-lost" },
    register: {
        ...base,
        "@type": "RegisterAction",
        agent: { "@id": operators[0] },
        witnessKey: pub(witnessAt(0)),
        actionStatus: "ActiveActionStatus",
        operatorSig: sign("operator-0", L.OPERATOR_DOMAIN, canonicalBytes(L.operatorConsent(ledger, witnessAt(0), pub(witnessAt(0))))),
    },
    // A log account registering the key its checkpoints are signed with (its first entry), then rotating to another.
    authorize: { ...base, "@type": "AuthorizeAction", fee: 100_000, checkpointKey: registryKey },
    rotate: { ...base, "@type": "AuthorizeAction", previous: toHex(sha256(utf8("registry height 2"))), fee: 100_000, checkpointKey: rotatedKey },
} as const;
const { additionalType: _untiered, ...untieredTransfer } = records.transfer;
const { checkpointKey: _keyless, ...keylessAuthorize } = records.authorize;
const recordsInvalid = [
    { schema: "MoneyTransferSchema", why: "a float amount", value: { ...records.transfer, amount: amountOf(2.5) } },
    { schema: "MoneyTransferSchema", why: "an amount of 0", value: { ...records.transfer, amount: amountOf(0) } },
    { schema: "MoneyTransferSchema", why: "an amount of 2^53", value: { ...records.transfer, amount: amountOf(2 ** 53) } },
    { schema: "MoneyTransferSchema", why: "free text (a description)", value: { ...records.transfer, description: "for the rent" } },
    { schema: "MoneyTransferSchema", why: "another currency", value: { ...records.transfer, amount: { ...records.transfer.amount, currency: "EUR" } } },
    { schema: "MoneyTransferSchema", why: "no tier marker", value: untieredTransfer },
    { schema: "MoneyTransferSchema", why: "a recipient that is a name", value: { ...records.transfer, recipient: { "@id": "Alice" } } },
    { schema: "BurnActionSchema", why: "a registry that is a personhood account", value: { ...records.burn, registry: { "@id": payee } } },
    { schema: "BurnActionSchema", why: "an object by record key, not entry", value: { ...records.burn, object: { "@id": "inp://writer.example/Article/abc" } } },
    { schema: "VoteActionSchema", why: "an option outside yes/no/abstain", value: { ...records.vote, actionOption: "maybe" } },
    { schema: "VoteActionSchema", why: "a comment on the ballot", value: { ...records.vote, comment: "I agree" } },
    { schema: "LegislationSchema", why: "a parameter out of bounds (k = 1)", value: { ...records.lawParameters, changes: { params: { equilibriumEpochs: 1 } } } },
    { schema: "LegislationSchema", why: "a parameter law that changes nothing", value: { ...records.lawParameters, changes: { params: {} } } },
    { schema: "LegislationSchema", why: "an unknown parameter", value: { ...records.lawParameters, changes: { params: { quorumBps: 5000 } } } },
    { schema: "LegislationSchema", why: "an era longer than 731 epochs", value: { ...records.lawEras, changes: { add: [{ ...records.lawEras.changes.add[0], toEpoch: 2000 }] } } },
    { schema: "LegislationSchema", why: "the law's words in the record", value: { ...records.lawHandover, text: "The founders step down." } },
    { schema: "PersonhoodAttestationSchema", why: "a birth date", value: { ...records.attestation, birthDate: "1990-01-01" } },
    { schema: "PersonhoodAttestationSchema", why: "a name", value: { ...records.attestation, name: "Alice" } },
    { schema: "PersonhoodAttestationSchema", why: "an Ed25519-only holder key", value: { ...records.attestation, holder: { hsig: L.toBase64Url(new Uint8Array(32)) } } },
    { schema: "PersonhoodAttestationSchema", why: "a tag that is not 32 bytes of hex", value: { ...records.attestation, tag: "ABC" } },
    { schema: "PersonhoodAttestationSchema", why: "an assurance level not in eIDAS's three", value: { ...records.attestation, assurance: "very-high" } },
    { schema: "PersonhoodRevocationSchema", why: "a reason in words", value: { ...records.revocation, reason: "they moved abroad" } },
    { schema: "RegisterActionSchema", why: "an operator signature of another suite's length", value: { ...records.register, operatorSig: { hsig: L.toBase64Url(new Uint8Array(64)) } } },
    { schema: "AuthorizeActionSchema", why: "an Ed25519-only checkpoint key", value: { ...records.authorize, checkpointKey: { hsig: L.toBase64Url(new Uint8Array(32)) } } },
    { schema: "AuthorizeActionSchema", why: "no checkpoint key", value: keylessAuthorize },
    { schema: "AuthorizeActionSchema", why: "a recovery key beside the checkpoint key (there is none)", value: { ...records.rotate, recoveryKey: registryKey } },
];

// ---- key chain entry, certify request
const keyEntryUnsigned = { v: 1 as const, account: personAccount, key: person, record: { ...records.burn } };
const keyEntry: L.KeyChainEntry = { ...keyEntryUnsigned, sig: sign("person-1", L.KEY_CHAIN_DOMAIN, canonicalBytes(keyEntryUnsigned)) };
const keyEntryId = L.keyChainEntryId(keyEntry);

// ---- the registry's log: two posts, a burn at seq 2, its key rotation at seq 3; each checkpoint signed by the key in force
const article = (seq: number): Entry => ({ v: 2, seq, at: `2027-01-04T10:00:0${String(seq)}.000Z`, op: "put", key: `Article/3l2kq4xyz000${String(seq)}`, record: { "@context": "https://schema.org", "@type": "Article", headline: `Post ${String(seq)}` } });
const logEntries: Entry[] = [
    article(0),
    article(1),
    { v: 2, seq: 2, at: "2027-01-04T10:00:02.000Z", op: "put", key: "BurnAction/3l2kq4xyz0002", record: { ...records.burn, registry: { "@id": witnessAt(2) } } },
    { v: 2, seq: 3, at: "2027-01-04T10:00:03.000Z", op: "put", key: `AuthorizeAction/${targetRkey(ledger)}`, record: records.rotate },
];
const logLeaves = logEntries.map((entry) => entryLeaf(entry));
const checkpointOf = (size: number, signer: string): L.LogEntryProof["checkpoint"] => {
    const body = checkpointBody({ origin: originOf(regAddress), size, root: rootOf(logLeaves.slice(0, size)), publishedAt: `2027-01-04T10:00:0${String(size)}.000Z` });
    return { body, sig: sign(signer, L.EXTENSION_SUITE_DOMAIN, L.checkpointMessage(body)), fingerprint: "vector-fingerprint" };
};
const proofAt = (seq: number, size: number, signer: string): L.LogEntryProof => ({
    account: regAccount,
    entry: must(logEntries[seq], `log entry ${String(seq)}`),
    checkpoint: checkpointOf(size, signer),
    inclusion: inclusionProof(seq, logLeaves.slice(0, size)).map((hash) => toBase64(hash)),
    consistency: [],
});
const logRoot = rootOf(logLeaves.slice(0, 3));
const logProof = proofAt(2, 3, "registry");
const logEntryId = L.logEntryId(must(logEntries[2], "the burn"));
// The rotation, shown under a checkpoint the key it replaces signed; and the burn under a checkpoint a forger signed.
const rotationProof = proofAt(3, 4, "registry");
const forgedProof = proofAt(2, 3, "forger");

// ---- votes, batches, a certificate
const vote: L.Vote = { v: 1, kind: "vote", ledger, epoch: 3, account: personAccount, height: 5, entry: keyEntryId, previous: toHex(sha256(utf8("height 4"))) };
const logVote: L.Vote = { v: 1, kind: "vote", ledger, epoch: 3, account: regAccount, height: 1, entry: logEntryId, anchor: { seq: 2, size: 3, root: toHex(logRoot), key: L.keyDigest(registryKey) } };
const fillers = [0, 1, 2].map((n): L.Vote => ({ v: 1, kind: "vote", ledger, epoch: 3, account: accountOf(pub(`filler-${String(n)}`)), height: 1, entry: toHex(sha256(utf8(`filler ${String(n)}`))) }));
const filler = (n: number): L.Vote => must(fillers[n], `filler ${String(n)}`);
// Witnesses batch differently: alpha..delta put the vote alone; echo puts it third of four; foxtrot second of two.
const batches = new Map<string, { header: L.BatchHeader; votes: L.Vote[] }>();
for (const [at, witness] of WITNESSES.entries()) {
    const votes = at < 4 ? [vote] : at === 4 ? [filler(0), filler(1), vote, logVote] : at === 5 ? [filler(2), vote] : [logVote];
    const header: L.BatchHeader = { v: 1, kind: "batch", ledger, epoch: 3, witness, number: at === 4 ? 1 : 0, count: votes.length, root: L.batchRoot(votes) };
    if (at === 4) {
        header.previous = toHex(sha256(utf8("echo batch 0")));
    }
    batches.set(witness, { header, votes });
}
const batchOf = (witness: string): { header: L.BatchHeader; votes: L.Vote[] } => must(batches.get(witness), `${witness}'s batch`);
const sigPart = (witness: string, target: L.Vote): L.VoteSignature => {
    const { header, votes } = batchOf(witness);
    const index = votes.findIndex((candidate) => L.voteId(candidate) === L.voteId(target));
    return { witness, batch: header, sig: witnessSign(witness, "ledger.batch", header), index, proof: inclusionProof(index, votes.map((candidate) => L.voteLeaf(candidate))).map((hash) => toBase64(hash)) };
};
const certificate: L.Certificate = { vote, signatures: WITNESSES.slice(0, 6).map((witness) => sigPart(witness, vote)) };
const weakCertificate: L.Certificate = { vote, signatures: WITNESSES.slice(0, 4).map((witness) => sigPart(witness, vote)) };

// ---- close
const reveal = (witness: string): L.Reveal => ({
    v: 1,
    kind: "reveal",
    ledger,
    epoch: 3,
    witness,
    salt: toHex(sha256(utf8(`salt ${witness}`))),
    batches: witness === WITNESSES[4] ? 2 : 1,
    last: L.batchHash(batchOf(witness).header),
    certificates: { count: 1, root: L.certificateSetRoot([L.voteId(vote)]) },
    state: toHex(sha256(utf8("state after epoch 3"))),
    evidence: [],
    at: `2027-01-05T00:00:0${String(WITNESSES.indexOf(witness))}.000Z`,
});
const reveals = WITNESSES.map(reveal);
const revealAt = (at: number): L.Reveal => must(reveals[at], `reveal ${String(at)}`);
const { at: _clock, ...clocklessReveal } = revealAt(0);
const commits = reveals.map((r): L.Commit => ({ v: 1, kind: "commit", ledger, epoch: 3, witness: r.witness, digest: L.hashOf(r) }));
const weightOf = (witness: string): number => must(set.members.find((member) => member.witness === witness), witness).weight;
const closedAt = L.weightedMedian(reveals.map((r) => ({ at: r.at, weight: weightOf(r.witness) })));
const value: L.CloseValue = {
    v: 1,
    kind: "close",
    ledger,
    epoch: 3,
    previous: toHex(sha256(utf8("close 2"))),
    reveals: reveals.slice(0, 5).map((r) => ({ witness: r.witness, digest: L.hashOf(r) })),
    state: toHex(sha256(utf8("state after epoch 3"))),
    closedAt: must(L.weightedMedian(reveals.slice(0, 5).map((r) => ({ at: r.at, weight: 1 }))), "closedAt"),
};
const proposer = must(L.proposerOf(ledger, set, 0), "proposer");
const proposal = { v: 1 as const, kind: "proposal" as const, ledger, epoch: 3, round: 0, proposer, value, validRound: -1 };
const prevote = { v: 1 as const, kind: "prevote" as const, ledger, epoch: 3, round: 0, witness: witnessAt(0), value: L.closeValueId(value) };
const precommitNil = { v: 1 as const, kind: "precommit" as const, ledger, epoch: 3, round: 0, witness: witnessAt(6), value: null };
const closeCert: L.CloseCertificate = {
    value,
    round: 0,
    precommits: WITNESSES.slice(0, 5).map((witness) => ({ witness, sig: witnessSign(witness, "ledger.close", { v: 1, kind: "precommit", ledger, epoch: 3, round: 0, witness, value: L.closeValueId(value) }) })),
};

// ---- evidence
const otherVote: L.Vote = { ...vote, entry: toHex(sha256(utf8("the other entry"))) };
const alphaBatch = batchOf(witnessAt(0)).header;
const golfBatch = batchOf(witnessAt(6)).header;
const golfOther: L.BatchHeader = { v: 1, kind: "batch", ledger, epoch: 3, witness: witnessAt(6), number: 1, count: 1, root: L.batchRoot([otherVote]), previous: L.batchHash(golfBatch) };
const alphaOther: L.BatchHeader = { ...alphaBatch, number: 1, root: L.batchRoot([otherVote]), previous: L.batchHash(alphaBatch) };
const doubleVote = {
    kind: "double-vote",
    ledger,
    witness: witnessAt(0),
    first: { vote, signature: sigPart(witnessAt(0), vote) },
    second: { vote: otherVote, signature: { witness: witnessAt(0), batch: alphaOther, sig: witnessSign(witnessAt(0), "ledger.batch", alphaOther), index: 0, proof: [] } },
};
const hiddenBatch = {
    kind: "hidden-batch",
    ledger,
    witness: witnessAt(6),
    reveal: { statement: revealAt(6), sig: witnessSign(witnessAt(6), "ledger.close", revealAt(6)) },
    batch: { header: golfOther, sig: witnessSign(witnessAt(6), "ledger.batch", golfOther) },
};
const prevoteOther = { ...prevote, value: toHex(sha256(utf8("another close"))) };
const doubleClose = {
    kind: "double-close",
    ledger,
    witness: witnessAt(0),
    first: { statement: prevote, sig: witnessSign(witnessAt(0), "ledger.close", prevote) },
    second: { statement: prevoteOther, sig: witnessSign(witnessAt(0), "ledger.close", prevoteOther) },
};

// ---- state
const leaves = new Map<string, L.Leaf>([
    [L.leafKeys.account(personAccount), { kind: "account", height: 5, head: keyEntryId, balance: 9_990_000, held: 0, pending: [], blocked: false, persons: [{ ns: "person", era: 0, tag: records.attestation.tag }] }],
    [L.leafKeys.registry(witnessAt(0)), { kind: "burn-score", subject: "registry", total: "1000000", window: [{ epoch: 3, amount: "1000000" }], score: "1000000" }],
    [L.leafKeys.content(work), { kind: "burn-score", subject: "content", total: "1000000", window: [{ epoch: 3, amount: "1000000" }], score: "1000000" }],
    [
        L.leafKeys.tag(0, "person", records.attestation.tag),
        { kind: "tag", holders: [{ account: personAccount, attestation: `inp://verify.example/40/${toHex(sha256(utf8("att")))}`, verifier: "inp://verify.example", assurance: "substantial", notBefore: 0, notAfter: 730 }], counting: personAccount },
    ],
    [L.leafKeys.supply(), { kind: "supply", issued: "1010000000", decayed: "10000", destroyed: "1000000", supply: "1008990000", persons: 1 }],
    // The registry's pinned checkpoint key, set by its AuthorizeAction at height 1.
    [L.leafKeys.checkpointKey(regAccount), { kind: "checkpoint-key", key: registryKey, height: 1 }],
]);
const root = L.stateRoot(leaves);
const proofs = [L.proveState(leaves, L.leafKeys.account(personAccount)), L.proveState(leaves, L.leafKeys.supply()), L.proveState(leaves, L.leafKeys.checkpointKey(regAccount)), L.proveState(leaves, L.leafKeys.account(payee))];

// ---- write
const write = <T>(name: string, data: T): void => {
    writeFileSync(new URL(`${name}.json`, OUT), `${JSON.stringify(data, null, 2)}\n`);
};
write("records", {
    about: "Consensus-tier record profiles: each valid one parses under its schema, each invalid one is refused.",
    valid: Object.entries(records).map(([name, record]) => ({ name, value: record })),
    invalid: recordsInvalid,
});
const big = (n: number): L.HsigSig => ({ hsig: L.toBase64Url(new Uint8Array(n)) });
const firstSignature = must(certificate.signatures[0], "a signature");
const firstReveal = must(value.reveals[0], "a reveal");
write("wire", {
    about: "Wire shapes: witness doors, certificates, close statements, evidence, genesis, state proofs. `signed: true` vectors carry real deterministic hsig/1 signatures from the seeds in crypto.json.",
    valid: [
        { name: "genesis", schema: "GenesisSchema", value: genesis },
        { name: "genesisLogAllocation", schema: "GenesisSchema", value: genesisLogAllocation },
        { name: "vote", schema: "VoteSchema", value: vote },
        { name: "logVote", schema: "VoteSchema", value: logVote },
        { name: "batch", schema: "BatchHeaderSchema", value: batchOf(witnessAt(4)).header },
        { name: "certificate", schema: "CertificateSchema", value: certificate },
        { name: "compactCertificate", schema: "CompactCertificateSchema", value: { vote, signatures: certificate.signatures.map((part) => ({ witness: part.witness, batch: L.batchHash(part.batch), index: part.index, proof: part.proof })) } },
        { name: "keyChainEntry", schema: "KeyChainEntrySchema", value: keyEntry },
        { name: "logEntryProof", schema: "LogEntryProofSchema", value: logProof },
        { name: "logEntryProofRotation", schema: "LogEntryProofSchema", value: rotationProof },
        { name: "logEntryProofForged", schema: "LogEntryProofSchema", value: forgedProof },
        { name: "certifyRequest", schema: "CertifyRequestSchema", value: { v: 1, ledger, epoch: 3, entry: { kind: "key", key: keyEntry }, chain: [] } },
        { name: "certifyRequestLog", schema: "CertifyRequestSchema", value: { v: 1, ledger, epoch: 3, entry: { kind: "log", log: logProof }, chain: [] } },
        { name: "certifyResponse", schema: "CertifyResponseSchema", value: { ok: true, vote, signature: sigPart(witnessAt(0), vote) } },
        { name: "certifyRefusal", schema: "CertifyResponseSchema", value: { ok: false, reason: "uncovered" } },
        { name: "certifyRefusalUnregistered", schema: "CertifyResponseSchema", value: { ok: false, reason: "unregistered" } },
        { name: "lodge", schema: "LodgeRequestSchema", value: { v: 1, ledger, links: [{ certificate, entry: { kind: "key", key: keyEntry } }] } },
        { name: "commit", schema: "CloseStatementSchema", value: commits[0] },
        { name: "reveal", schema: "CloseStatementSchema", value: reveals[4] },
        { name: "proposal", schema: "CloseStatementSchema", value: proposal },
        { name: "prevote", schema: "CloseStatementSchema", value: prevote },
        { name: "precommitNil", schema: "CloseStatementSchema", value: precommitNil },
        { name: "closeCertificate", schema: "CloseCertificateSchema", value: closeCert },
        { name: "doubleVote", schema: "EvidenceSchema", value: doubleVote },
        { name: "hiddenBatch", schema: "EvidenceSchema", value: hiddenBatch },
        { name: "doubleClose", schema: "EvidenceSchema", value: doubleClose },
        { name: "stateProof", schema: "StateProofSchema", value: proofs[0] },
        { name: "lightProof", schema: "LightProofSchema", value: { close: { ...closeCert, value: { ...value, state: root } }, proofs } },
    ],
    invalid: [
        { schema: "GenesisSchema", why: "three witnesses, below the floor of seven", value: { ...genesis, witnesses: genesis.witnesses.slice(0, 3) } },
        { schema: "GenesisSchema", why: "a founder named by a log account", value: { ...genesis, founders: [{ account: "inp://founder.example", key: founderKey }] } },
        { schema: "GenesisSchema", why: "an allocation to a log account without its checkpoint key", value: { ...genesis, allocations: [...genesis.allocations, { account: regAccount, amount: 5_000_000 }] } },
        { schema: "GenesisSchema", why: "a checkpoint key on a personhood account's allocation", value: { ...genesis, allocations: [{ account: founder, amount: 1_000_000_000, checkpointKey: founderKey }] } },
        { schema: "VoteSchema", why: "height 0", value: { ...vote, height: 0 } },
        { schema: "VoteSchema", why: "an account that is neither kind", value: { ...vote, account: "did:web:example.com" } },
        { schema: "VoteSchema", why: "a log vote whose anchor names no checkpoint key", value: { ...logVote, anchor: { seq: 2, size: 3, root: toHex(logRoot) } } },
        { schema: "BatchHeaderSchema", why: "an empty batch", value: { ...alphaBatch, count: 0 } },
        { schema: "CompactCertificateSchema", why: "a batch named by something other than its hash", value: { vote, signatures: [{ witness: WITNESSES[0], batch: "batch-0", index: 0, proof: [] }] } },
        { schema: "CertificateSchema", why: "signers out of order", value: { ...certificate, signatures: certificate.signatures.toReversed() } },
        { schema: "CertificateSchema", why: "an Ed25519-only signature", value: { ...certificate, signatures: [{ ...firstSignature, sig: big(64) }] } },
        { schema: "CertificateSchema", why: "an ML-DSA-only signature", value: { ...certificate, signatures: [{ ...firstSignature, sig: big(4627) }] } },
        { schema: "KeyChainEntrySchema", why: "a record of a profile it may not hold (free text)", value: { ...keyEntry, record: { ...records.burn, name: "My burn" } } },
        { schema: "CertifyResponseSchema", why: "a refusal with an unknown reason", value: { ok: false, reason: "because" } },
        { schema: "CloseStatementSchema", why: "a reveal without a clock", value: clocklessReveal },
        { schema: "CloseStatementSchema", why: "a proposal with validRound -2", value: { ...proposal, validRound: -2 } },
        { schema: "CloseCertificateSchema", why: "a close value listing a witness twice", value: { ...closeCert, value: { ...value, reveals: [firstReveal, firstReveal] } } },
        { schema: "EvidenceSchema", why: "a double vote at two heights", value: { ...doubleVote, second: { ...doubleVote.second, vote: { ...otherVote, height: 6 } } } },
        { schema: "EvidenceSchema", why: "a double close of two different slots", value: { ...doubleClose, second: { ...doubleClose.second, statement: { ...prevoteOther, round: 1 } } } },
        { schema: "StateProofSchema", why: "a bitmap that is not 32 bytes", value: { ...proofs[0], bitmap: "00" } },
    ],
});
const certificateWeight = certificate.signatures.reduce((sum, part) => sum + weightOf(part.witness), 0);
const capRows = [
    {
        capBps: 1000,
        candidates: [
            { witness: "inp://a.example", operator: operators[0], raw: "100" },
            { witness: "inp://b.example", operator: operators[1], raw: "1" },
            { witness: "inp://c.example", operator: operators[2], raw: "1" },
        ],
    },
    { capBps: 1000, candidates: Array.from({ length: 12 }, (_, at) => ({ witness: `inp://w${String(at).padStart(2, "0")}.example`, operator: operators[at % 7], raw: String((at + 1) * 1000) })) },
    {
        capBps: 3000,
        candidates: [
            { witness: "inp://a.example", operator: operators[0], raw: "5" },
            { witness: "inp://b.example", operator: operators[0], raw: "3" },
            { witness: "inp://c.example", operator: operators[1], raw: "1" },
            { witness: "inp://d.example", operator: operators[2], raw: "1" },
            { witness: "inp://e.example", operator: operators[3], raw: "1" },
        ],
    },
];
const balanceRow = (balance: number, income: number) => {
    const result = L.closeBalance(balance, income, L.DEFAULT_PARAMS);
    return { balance, income, k: 1000, result: { balance: result.balance, decayed: String(result.decayed), issued: String(result.issued), destroyed: String(result.destroyed) } };
};
write("crypto", {
    about: "Derived values every implementation must reproduce byte for byte. Seeds: hsig/1 seed of name N is SHA-256('intentic-ledger/1 vector N ed25519') ‖ SHA-256('intentic-ledger/1 vector N ml-dsa-87'); signatures are hsig/1 with deterministic ML-DSA-87.",
    keys: [...keys.keys()].map((name) => ({ name, account: L.personhoodAccountOf(pub(name)) })),
    operatorKey: pub("operator-0"),
    ledgerId: ledger,
    voteLeaf: toHex(L.voteLeaf(vote)),
    voteId: L.voteId(vote),
    batchRoots: WITNESSES.map((witness) => ({ witness, root: batchOf(witness).header.root })),
    keyChainEntryId: keyEntryId,
    logEntryId,
    logRoot: toHex(logRoot),
    // The registry's checkpoint keys: registered (pinned), and the one its rotation names; a log vote's anchor names the
    // key that signed its checkpoint by keyDigest. The checkpoint message is what that key signs, under s2s/2:ext.
    checkpointKeys: { registered: registryKey, rotated: rotatedKey, registeredDigest: L.keyDigest(registryKey), rotatedDigest: L.keyDigest(rotatedKey) },
    checkpointMessage: toBase64(L.checkpointMessage(logProof.checkpoint.body)),
    certificate: { weight: certificateWeight, quorum: L.quorumOf(L.totalOf(set)) },
    weakCertificate,
    set: { epoch: set.epoch, members: set.members.map((member) => ({ witness: member.witness, weight: member.weight, keyName: member.witness })) },
    closeValueId: L.closeValueId(value),
    certificateSetRoot: { voteIds: [L.voteId(vote), L.voteId(logVote)], root: L.certificateSetRoot([L.voteId(logVote), L.voteId(vote)]) },
    closedAtAllSeven: closedAt,
    proposerRound0: proposer,
    proposerRound1: L.proposerOf(ledger, set, 1),
    targetRkeys: { attestation: targetRkey(`0/person/${records.attestation.tag}`), authorize: targetRkey(ledger) },
    state: { root, leaves: [...leaves].map(([key, leaf]) => ({ key, value: leaf })), proofs },
    emptyRoot: L.stateRoot(new Map()),
    closeBalance: [balanceRow(0, 10_000_000), balanceRow(10_000_000_000, 10_000_000), balanceRow(999, 0), balanceRow(Number.MAX_SAFE_INTEGER, 10_000_000)],
    capWeights: capRows.map((row) => ({ ...row, weights: L.capWeights(row.candidates.map((candidate) => ({ witness: candidate.witness, operator: must(candidate.operator, "operator"), raw: BigInt(candidate.raw) })), row.capBps) })),
    quorum: [7, 10, 21, 10_000].map((total) => ({ total, quorum: L.quorumOf(total) })),
});
console.log(`ledger ${ledger}, state root ${root}: vectors written`);
