import { parseRef, SCHEMA_ORG } from "@intentic/network-protocol";
import { z } from "zod";
import {
    AccountRefSchema,
    CONSENSUS_TIER,
    CountSchema,
    EpochSchema,
    Hex32Schema,
    HsigPublicKeySchema,
    HsigSigSchema,
    LedgerIdSchema,
    LogAccountRefSchema,
    MicroSchema,
    PersonhoodAccountRefSchema,
} from "./codec.js";
import type { LEGISLATION_TYPES} from "./params.js";
import { AssuranceSchema, ChangesSchemas, NamespaceSchema } from "./params.js";

/* THE CONSENSUS-TIER RECORDS: schema.org JSON-LD like every network record, but each profile is STRICT. A field the
   profile does not name is refused, so no record can carry free text, a name or any content: only amounts, enums,
   epochs, hashes, references and keys (GDPR and the DSA: a registry can stop serving content, the ledger cannot erase).
   A profile grows only by an upgrade law (README, Governance).

   Every record carries the tier marker, the ledger it is for, the entry before it in its account's chain (absent for
   the first), and the fee it pays past the free quota. Which account kind may write which type:
   - a personhood account (key chain): MoneyTransfer, BurnAction, VoteAction, Legislation;
   - a log account (its intentic-network/2 log): AuthorizeAction, MoneyTransfer, BurnAction, PersonhoodAttestation,
     PersonhoodRevocation, RegisterAction. */

export const CURRENCY = "uFAIRS";
export const AmountSchema = z.strictObject({ "@type": z.literal("MonetaryAmount"), currency: z.literal(CURRENCY), value: MicroSchema });

const ledgerFields = {
    "@context": z.literal(SCHEMA_ORG),
    additionalType: z.literal(CONSENSUS_TIER),
    ledger: LedgerIdSchema,
    previous: Hex32Schema.optional().describe("The entry id before this one in the account's chain; absent for its first."),
    fee: MicroSchema.optional().describe("uFAIRS destroyed with this entry; at least the fee its place past the free quota requires."),
};

const isEntryRef = (uri: string): boolean => parseRef(uri)?.kind === "entry";
const EntryRefSchema = z.strictObject({ "@id": z.string().max(2048).refine(isEntryRef, { message: "an entry: inp://<address>/<seq>/<leaf>" }) });
const BlobRefSchema = z.strictObject({ "@id": z.string().regex(/^ni:\/\/\/sha-256;[A-Za-z0-9_-]{43}$/u, "a hash: ni:///sha-256;…") });

// Shares from one account to another. Accepted only while the `transfers` parameter is on (off at genesis).
export const MoneyTransferSchema = z.strictObject({
    ...ledgerFields,
    "@type": z.literal("MoneyTransfer"),
    recipient: AccountRefSchema,
    amount: AmountSchema,
});

// Shares destroyed to give a work reach: the amount leaves the supply, and the same amount is added to the burn score of
// the registry named and of the work. Neither score can be spent or moved. Our own type: schema.org has no action that
// destroys money, and a MoneyTransfer to the registry would make the shares transferable, which they must not be.
export const BurnActionSchema = z.strictObject({
    ...ledgerFields,
    "@type": z.literal("BurnAction"),
    object: EntryRefSchema.describe("The work given reach: an entry, by position and leaf."),
    registry: LogAccountRefSchema.describe("The registry credited with the burn score."),
    amount: AmountSchema,
});

// A ballot on a proposal, cast by a personhood account: public, and bound to no domain or identity key.
export const VoteActionSchema = z.strictObject({
    ...ledgerFields,
    "@type": z.literal("VoteAction"),
    object: BlobRefSchema.describe("The proposal: ni:///sha-256; and its entry id."),
    actionOption: z.enum(["yes", "no", "abstain"]),
});

// A proposed law. The words are a blob (`document`); the record holds only what the rules read.
const legislation = <T extends (typeof LEGISLATION_TYPES)[number]>(type: T) =>
    z.strictObject({
        ...ledgerFields,
        "@type": z.literal("Legislation"),
        legislationType: z.literal(type),
        changes: ChangesSchemas[type],
        document: BlobRefSchema.describe("The law's text, a blob any node may serve or stop serving."),
    });
export const LegislationSchema = z.discriminatedUnion("legislationType", [
    legislation("parameters"),
    legislation("verifiers"),
    legislation("eras"),
    legislation("upgrade"),
    legislation("handover"),
]);

// A verifier's word that a fresh personhood key belongs to one person, unique within a namespace for an era: `tag` is a
// threshold-OPRF output over the namespace and the person's canonical id, keyed per era by a committee Legislation names
// apart from the verifiers. Nothing else about the person is here, ever.
export const PersonhoodAttestationSchema = z.strictObject({
    ...ledgerFields,
    "@type": z.literal("PersonhoodAttestation"),
    era: CountSchema,
    ns: NamespaceSchema,
    tag: Hex32Schema,
    holder: HsigPublicKeySchema.describe("The personhood key: never the s2s identity key, never beside anything bound to a domain."),
    verifier: LogAccountRefSchema.describe("The verifier, the account whose log holds the record."),
    method: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/u).describe("How the verifier checked: a token, e.g. in-person, eid, document."),
    assurance: AssuranceSchema,
    notBefore: EpochSchema,
    notAfter: EpochSchema,
});

export const REVOCATION_REASONS = ["key-lost", "fraud", "duplicate", "holder-request", "verifier-error", "superseded"] as const;
// A verifier withdrawing one of its own attestations, with a reason code (never words).
export const PersonhoodRevocationSchema = z.strictObject({
    ...ledgerFields,
    "@type": z.literal("PersonhoodRevocation"),
    attestation: EntryRefSchema.describe("The attestation withdrawn, an entry of the same log."),
    reason: z.enum(REVOCATION_REASONS),
});

// A registry offering to witness, with its operator's consent: the operator is a personhood key attested in the
// `operator` namespace, which is unlinkable to the same person's `person` tag. Put again to change the key or withdraw.
export const RegisterActionSchema = z.strictObject({
    ...ledgerFields,
    "@type": z.literal("RegisterAction"),
    agent: PersonhoodAccountRefSchema.describe("The operator."),
    witnessKey: HsigPublicKeySchema.describe("The hsig/1 key the witness signs batches and close statements with: its identity key's."),
    actionStatus: z.enum(["ActiveActionStatus", "CompletedActionStatus"]).describe("Active offers to witness; Completed withdraws."),
    operatorSig: HsigSigSchema.describe("The operator's hsig/1 signature over its consent (README, Witness candidacy)."),
});

/* A log account naming the hsig/1 key its log's checkpoints are signed with from this entry on (README, Checkpoint keys).
   Its first is the account's registration: no other entry of a log account is certified before the close applies one,
   and its checkpoint must verify under the key it names. A later one is a rotation, vouched for by the key it replaces:
   its checkpoint must verify under the key in force where it sits in the chain, which the next entry's then may not. */
export const AuthorizeActionSchema = z.strictObject({
    ...ledgerFields,
    "@type": z.literal("AuthorizeAction"),
    checkpointKey: HsigPublicKeySchema.describe("The hsig/1 key the account's log checkpoints are signed with from this entry on: its sandbox identity key's."),
});

export const PERSONHOOD_TYPES = ["MoneyTransfer", "BurnAction", "VoteAction", "Legislation"] as const;
export const LOG_TYPES = ["AuthorizeAction", "MoneyTransfer", "BurnAction", "PersonhoodAttestation", "PersonhoodRevocation", "RegisterAction"] as const;
export const CONSENSUS_TYPES = ["MoneyTransfer", "BurnAction", "VoteAction", "Legislation", "PersonhoodAttestation", "PersonhoodRevocation", "RegisterAction", "AuthorizeAction"] as const;
export type ConsensusType = (typeof CONSENSUS_TYPES)[number];

export const ConsensusRecordSchema = z.union([
    MoneyTransferSchema,
    BurnActionSchema,
    VoteActionSchema,
    LegislationSchema,
    PersonhoodAttestationSchema,
    PersonhoodRevocationSchema,
    RegisterActionSchema,
    AuthorizeActionSchema,
]);
export type ConsensusRecord = z.infer<typeof ConsensusRecordSchema>;

// Whether a network record claims the consensus tier (its marker), whatever else it holds: network-protocol's test.
export { isConsensusTier } from "@intentic/network-protocol";

// The record's amount and fee as one debit, in uFAIRS.
export const debitOf = (record: ConsensusRecord): number => {
    const amount = "amount" in record ? record.amount.value : 0;
    return amount + (record.fee ?? 0);
};

// The record key a log account writes each type at: write-once time ids for burns and transfers, keys derived from what
// the record is about for the rest (so a verifier attests a tag once, revokes an attestation once, and registers once,
// updating that one key, as a checkpoint key is authorized at one key and rotated there). Values are rkeys;
// network-protocol's targetRkey makes the derived ones.
export const LOG_KEY_RULES = {
    AuthorizeAction: "target:<ledger id>",
    MoneyTransfer: "time",
    BurnAction: "time",
    PersonhoodAttestation: "target:<era>/<ns>/<tag>",
    PersonhoodRevocation: "target:<attestation uri>",
    RegisterAction: "target:<ledger id>",
} as const satisfies Readonly<Record<(typeof LOG_TYPES)[number], string>>;

