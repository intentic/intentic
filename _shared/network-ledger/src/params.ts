import { z } from "zod";
import { CountSchema, EpochSchema, Hex32Schema, HsigPublicKeySchema, LEDGER_PROTOCOL, LogAccountSchema, MicroSchema, PersonhoodAccountSchema } from "./codec.js";

/* WHAT LEGISLATION SETS: every number the rules use, with its default (the README's table says why each), its bounds (a
   law outside them is invalid, so no vote can set a value the safety argument does not cover), and the lists only
   Legislation changes: verifiers, eras of personhood tags, and the ledger-core version. The genesis document fixes the
   first of each. */

const int = (min: number, max: number) => z.number().int().min(min).max(max);

export const ParamsSchema = z.strictObject({
    epochMs: int(3_600_000, 7 * 86_400_000).describe("How long an epoch is scheduled to last."),
    witnessesMin: int(7, 64).describe("Fewer eligible candidates than this keeps the previous set."),
    witnessesMax: int(7, 64).describe("At most this many witnesses in a set."),
    operatorCapBps: int(100, 10_000).describe("No operator above this share of the weight, in basis points (raised to 1/N when N witnesses cannot fit under it)."),
    burnWindowEpochs: int(1, 3650).describe("How many closed epochs of burns count toward a registry's burn score."),
    incomePerEpoch: int(0, 1_000_000_000_000).describe("uFAIRS issued to each counting person at every close."),
    equilibriumEpochs: int(2, 1_000_000).describe("k in the decay: a close keeps floor(b * (k - 1) / k)."),
    freeEntriesPerEpoch: int(0, 1000).describe("Entries a counting person, a founder, a listed verifier or an active candidate writes per epoch without a fee."),
    entryFee: int(0, 1_000_000_000_000).describe("uFAIRS destroyed for each entry past the free quota."),
    minBurn: int(1, 1_000_000_000_000).describe("The smallest burn, uFAIRS."),
    transfers: z.boolean().describe("Whether MoneyTransfer is accepted: off at genesis (spend-only FairShares)."),
    votingEpochs: int(1, 365).describe("How many epochs a proposal takes ballots."),
    activationDelayEpochs: int(2, 365).describe("Epochs between a law passing and taking effect."),
    turnoutBps: int(0, 10_000).describe("Ballots needed, as a share of counting persons, for a public vote to count."),
    supermajorityBps: int(5001, 10_000).describe("Share of yes among yes and no an upgrade needs."),
    jailEpochs: int(1, 3650).describe("Epochs a witness convicted by evidence cannot be selected."),
    scoreMax: int(1, 1_000_000),
    scoreExact: int(0, 1_000_000).describe("Added for a reveal that matches the close."),
    scoreMissingCap: int(0, 1_000_000).describe("Most taken for a reveal that missed inputs, one per missing input."),
    scoreAbsent: int(0, 1_000_000).describe("Taken for no reveal in the close."),
    scoreWrong: int(0, 1_000_000).describe("Taken for a reveal its own inputs do not support."),
    batchMaxMs: int(10, 60_000).describe("Longest a witness holds a vote before signing its batch."),
    batchMaxVotes: int(1, 1_048_576).describe("Most votes in one batch."),
    commitMs: int(1000, 3_600_000),
    revealMs: int(1000, 3_600_000),
    proposeMs: int(1000, 3_600_000),
    prevoteMs: int(1000, 3_600_000),
    precommitMs: int(1000, 3_600_000),
    roundStepMs: int(0, 3_600_000).describe("Added to the propose, prevote and precommit timeouts for each round past the first."),
    clockToleranceMs: int(0, 3_600_000).describe("How early before the epoch's end a reveal may be dated."),
});
export type Params = z.infer<typeof ParamsSchema>;

export const DEFAULT_PARAMS: Params = {
    epochMs: 86_400_000,
    witnessesMin: 7,
    witnessesMax: 21,
    operatorCapBps: 1000,
    burnWindowEpochs: 28,
    incomePerEpoch: 10_000_000,
    equilibriumEpochs: 1000,
    freeEntriesPerEpoch: 16,
    entryFee: 100_000,
    minBurn: 1,
    transfers: false,
    votingEpochs: 14,
    activationDelayEpochs: 7,
    turnoutBps: 500,
    supermajorityBps: 6667,
    jailEpochs: 28,
    scoreMax: 1000,
    scoreExact: 10,
    scoreMissingCap: 10,
    scoreAbsent: 20,
    scoreWrong: 1000,
    batchMaxMs: 500,
    batchMaxVotes: 4096,
    commitMs: 60_000,
    revealMs: 60_000,
    proposeMs: 30_000,
    prevoteMs: 10_000,
    precommitMs: 10_000,
    roundStepMs: 5000,
    clockToleranceMs: 60_000,
};

// A law may change any subset of the parameters, and the result must still hold witnessesMin <= witnessesMax.
export const ParamsChangeSchema = ParamsSchema.partial().refine((change) => Object.keys(change).length > 0, { message: "a parameter law changes at least one parameter" });
export const paramsAfter = (params: Params, change: { readonly [K in keyof Params]?: Params[K] | undefined }): Params | undefined => {
    const next = ParamsSchema.safeParse({ ...params, ...change });
    return next.success && next.data.witnessesMin <= next.data.witnessesMax ? next.data : undefined;
};

// A personhood namespace: what a tag is unique within. `person` (issuance, ballots, the free quota, proposals) and
// `operator` (running a witness) mean something to the ledger; Legislation may list others for verifiers to attest.
export const NamespaceSchema = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/u);
export const PERSON_NS = "person";
export const OPERATOR_NS = "operator";
export const ASSURANCE = ["low", "substantial", "high"] as const;
export const AssuranceSchema = z.enum(ASSURANCE);
export const assuranceRank = (level: (typeof ASSURANCE)[number]): number => ASSURANCE.indexOf(level) + 1;

// A verifier, as Legislation lists it: which namespaces it attests, how many attestations of its count per epoch, and
// the strongest assurance it may claim.
export const VerifierSchema = z.strictObject({
    account: LogAccountSchema,
    ns: z.array(NamespaceSchema).min(1).max(8),
    capPerEpoch: int(1, 1_000_000),
    maxAssurance: AssuranceSchema,
});
export type Verifier = z.infer<typeof VerifierSchema>;

// An era of personhood tags: the epochs its tags count in (at most two years of default epochs, never overlapping
// another era, so no person counts twice), and the threshold-OPRF committee that keys it, by account only: the
// committee's public keys never go on the ledger. Tags count only while the committee has at least three operators.
export const ERA_MAX_EPOCHS = 731;
export const ERA_COMMITTEE_MIN = 3;
export const EraSchema = z
    .strictObject({
        era: CountSchema,
        fromEpoch: EpochSchema,
        toEpoch: EpochSchema,
        committee: z.array(LogAccountSchema).min(1).max(32),
        threshold: int(1, 32),
    })
    .refine((era) => era.toEpoch >= era.fromEpoch && era.toEpoch - era.fromEpoch < ERA_MAX_EPOCHS, { message: "an era spans at most 731 epochs" })
    .refine((era) => era.threshold <= era.committee.length && new Set(era.committee).size === era.committee.length, {
        message: "an era's threshold is at most its committee, whose members are distinct",
    });
export type Era = z.infer<typeof EraSchema>;

// The ledger-core version that runs the rules: a release of this package, by version and the SHA-256 of its tarball.
export const CoreSchema = z.strictObject({ version: z.string().regex(/^\d+\.\d+\.\d+$/u), sha256: Hex32Schema });

const BlobRefSchema = z.strictObject({ "@id": z.string().regex(/^ni:\/\/\/sha-256;[A-Za-z0-9_-]{43}$/u, "a blob: ni:///sha-256;…") });

/* THE GENESIS DOCUMENT. Its canonical JSON's hash names the ledger (codec.ts ledgerIdOf), so it is never signed: every
   node pins the name. It holds the founders (personhood keys, with the special rights the handover law removes), the
   first witnesses (the sets of epochs 0 and 1, equal weights), verifiers, eras, parameters, any opening balances (one
   to a log account pins its checkpoint key, README Checkpoint keys), and the founding text as a blob. */
export const GenesisSchema = z
    .strictObject({
    v: z.literal(1),
    kind: z.literal("genesis"),
    protocol: z.literal(LEDGER_PROTOCOL),
    startsAt: z.iso.datetime({ precision: 3 }).describe("When epoch 0 begins, to the millisecond."),
    core: CoreSchema,
    params: ParamsSchema,
    founders: z.array(z.strictObject({ account: PersonhoodAccountSchema, key: HsigPublicKeySchema })).min(1).max(16),
    witnesses: z
        .array(z.strictObject({ witness: LogAccountSchema, key: HsigPublicKeySchema, operator: PersonhoodAccountSchema }))
        .min(7)
        .max(64),
    verifiers: z.array(VerifierSchema).max(64),
    eras: z.array(EraSchema).max(16),
    allocations: z
        .array(
            z.union([
                z.strictObject({ account: PersonhoodAccountSchema, amount: MicroSchema }),
                z.strictObject({ account: LogAccountSchema, amount: MicroSchema, checkpointKey: HsigPublicKeySchema.describe("The key the log's checkpoints are signed with: its registration.") }),
            ]),
        )
        .max(64),
    document: BlobRefSchema.describe("The founding text, a blob: never on the ledger itself."),
    })
    .refine((genesis) => genesis.witnesses.length >= genesis.params.witnessesMin && genesis.witnesses.length <= genesis.params.witnessesMax, {
        message: "the genesis set has between witnessesMin and witnessesMax witnesses",
    })
    .refine((genesis) => new Set(genesis.witnesses.map((entry) => entry.witness)).size === genesis.witnesses.length && new Set(genesis.founders.map((entry) => entry.account)).size === genesis.founders.length, {
        message: "genesis names each witness and each founder once",
    })
    // Two allocations to one account would add up past BALANCE_MAX, a balance no leaf can hold.
    .refine((genesis) => new Set(genesis.allocations.map((entry) => entry.account)).size === genesis.allocations.length, {
        message: "genesis allocates to each account once",
    });
export type Genesis = z.infer<typeof GenesisSchema>;

// What each kind of law changes. One kind per law, so each passes by its own rule.
export const LEGISLATION_TYPES = ["parameters", "verifiers", "eras", "upgrade", "handover"] as const;
export const ChangesSchemas = {
    parameters: z.strictObject({ params: ParamsChangeSchema }),
    verifiers: z
        .strictObject({ add: z.array(VerifierSchema).max(16), remove: z.array(LogAccountSchema).max(16) })
        .refine((change) => change.add.length + change.remove.length > 0, { message: "a verifier law adds or removes one" }),
    eras: z.strictObject({ add: z.array(EraSchema).min(1).max(4) }),
    upgrade: z.strictObject({ core: CoreSchema, activatesEpoch: EpochSchema }),
    handover: z.strictObject({}),
} as const;
