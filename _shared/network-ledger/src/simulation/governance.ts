import { sha256 } from "@noble/hashes/sha2.js";
import { canonicalBytes, formatRef, fromHex, toHex, utf8 } from "@intentic/network-protocol";
import { niOf } from "../codec.js";
import type { EntryProof } from "../entries.js";
import type { LedgerState } from "../ledger.js";
import { type ConsensusRecord, ConsensusRecordSchema } from "../records.js";
import { OPERATOR_DOMAIN, operatorConsent } from "../signing.js";
import type { Refusal } from "../witness.js";
import { amount, type BuiltEntry, type Random, type RecordBase, recordBase, SIM_ERA, type SimCrypto, type SimKey, SimLog } from "./kit.js";
import type { Latest } from "./observer.js";
import { type OwnerEnv, OwnerNode } from "./owner.js";

/* THE GOVERNED RUNS' OWNERS (README, Simulation): from a genesis with founders and no verifier or era, the founders list
   two verifiers and an era by founder laws (epoch 0, in force from epoch 2), the verifiers register their checkpoint keys
   and attest persons, a founder and operators (epoch 2), one verifier rotates its key (epoch 3), some persons twice under one tag with the same assurance (contested), which a stronger
   re-attestation or a revocation may resolve (epoch 3); persons propose (epoch 3) and vote (epoch 4), a founder hands
   over (epoch 1, in force from 3) or the persons vote a handover in, and registries, funded (epoch 1), register their
   checkpoint keys (epoch 2) and offer to witness with their operators' consent (epoch 3). Each owner writes a script of steps, one entry in flight at a time, retrying what was
   not certified in the next epoch unless the step says it is no longer worth it. With `votingEpochs` 1 and
   `activationDelayEpochs` 2 a short run (four closes) reaches founder laws in force, persons, contested tags,
   registrations, a key rotation and the handover, and a long one (six) ballots and laws passed by vote taking effect. */

export interface Step {
    readonly epoch: number;
    readonly build: (owner: ScriptedOwner) => ConsensusRecord | undefined;
    // A name to find what it wrote by (a revocation names the attestation it withdraws).
    readonly name?: string;
    // Whether, not certified when its epoch ends, it is still worth asking for in the next. Left out, it always is.
    readonly alive?: (latest: Latest, record: ConsensusRecord) => boolean;
    // The refusal honest witnesses must answer it with; the run counts how often they did.
    readonly expect?: Refusal;
}

const never = (): boolean => false;
const recordOf = (proof: EntryProof): ConsensusRecord | undefined => (proof.kind === "key" ? proof.key.record : ConsensusRecordSchema.safeParse(proof.log.entry.record).data);

// An owner that writes a script of steps, each in its epoch, at a moment drawn in the first half of what is left of it.
export class ScriptedOwner extends OwnerNode {
    private readonly queue: Step[] = [];
    private planned = -1;
    private ready = 0;
    private readonly stepOf = new WeakMap<EntryProof, Step>();
    private readonly stepById = new Map<string, Step>();
    private readonly written = new Map<string, BuiltEntry>();
    private readonly refused = new Set<string>();

    public constructor(
        id: string,
        signer: SimKey | SimLog,
        env: OwnerEnv,
        private readonly steps: readonly Step[],
    ) {
        super(id, signer, env, "none", 0);
    }

    // What every record of this owner starts with: on its head, paying `fee`.
    public base(fee = 0): RecordBase {
        return recordBase(this.env.ledger, this.head().id, fee);
    }

    public get following(): number {
        return this.epoch;
    }

    public latest(): Latest {
        return this.env.observer.latest();
    }

    public wrote(name: string): BuiltEntry | undefined {
        return this.written.get(name);
    }

    protected override plan(latest: Latest): void {
        for (let epoch = this.planned + 1; epoch <= latest.epoch; epoch++) {
            for (const step of this.steps.filter((candidate) => candidate.epoch === epoch)) {
                this.queue.push(step);
                const window = Math.max(2000, (latest.epochEnd - this.world.now) / 2);
                this.world.at(this.world.now + this.world.random.between(1000, window), () => {
                    this.ready += 1;
                    this.wake();
                });
            }
        }
        this.planned = Math.max(this.planned, latest.epoch);
    }

    protected override fresh(): BuiltEntry[] | undefined {
        while (this.ready > 0) {
            const step = this.queue.shift();
            if (step === undefined) {
                return undefined;
            }
            this.ready -= 1;
            const record = step.build(this);
            if (record !== undefined) {
                const built = this.sign(record);
                this.stepOf.set(built.proof, step);
                this.stepById.set(built.id, step);
                if (step.name !== undefined) {
                    this.written.set(step.name, built);
                }
                return [built];
            }
        }
        return undefined;
    }

    protected override stillWanted(proof: EntryProof): boolean {
        const step = this.stepOf.get(proof);
        const record = recordOf(proof);
        return step?.alive === undefined || record === undefined || step.alive(this.latest(), record);
    }

    protected override noteRefusal(entry: string, reason: Refusal): void {
        if (this.stepById.get(entry)?.expect === reason && !this.refused.has(entry)) {
            this.refused.add(entry);
            this.env.observer.governance.refusedAsExpected += 1;
        }
    }
}

export type Outcome = "contested" | "upgrade" | "revoke" | "duplicate-wins";
const OUTCOMES: readonly Outcome[] = ["contested", "upgrade", "revoke", "duplicate-wins"];

// What a governed seed draws.
export interface GovernedCast {
    // Closes to decide: four, or six for a long run (ballots, laws passed by vote taking effect).
    readonly closes: number;
    readonly handover: "founder" | "vote" | "none";
    readonly persons: number;
    // Persons attested a second time under their tag, to another key, by the other verifier.
    readonly duplicates: readonly { readonly person: number; readonly outcome: Outcome }[];
    readonly registries: number;
    readonly raisesIncome: boolean;
    readonly publicLaw: "income" | "remove-verifier" | "handover";
    // Long runs: the last person's attestation lapses after epoch 4; a verifier withdraws one in epoch 4; a registry withdraws.
    readonly lapses: boolean;
    readonly revokesLate: boolean;
    readonly withdraws: boolean;
}

export const drawGoverned = (random: Random): GovernedCast => {
    const long = random.chance(0.3);
    const persons = 3 + random.int(3);
    const targets = Array.from({ length: persons }, (_, at) => at).toSorted(() => random.next() - 0.5);
    const duplicates = targets.slice(0, random.pick([0, 1, 1, 2])).map((person) => ({ person, outcome: random.pick(OUTCOMES) }));
    const handover = long ? random.pick(["founder", "vote"] as const) : random.chance(0.85) ? "founder" : "none";
    return {
        closes: long ? 6 : 4,
        handover,
        persons,
        duplicates,
        registries: 1 + random.int(3),
        raisesIncome: random.chance(0.5),
        publicLaw: handover === "vote" ? "handover" : random.pick(["income", "remove-verifier"] as const),
        lapses: long && random.chance(0.4),
        revokesLate: long && random.chance(0.4),
        withdraws: long && random.chance(0.4),
    };
};

export const describeGoverned = (cast: GovernedCast): string =>
    `governed: ${String(cast.closes)} closes, handover ${cast.handover}, ${String(cast.persons)} persons, duplicates ${JSON.stringify(cast.duplicates)}, ${String(cast.registries)} registries, public law ${cast.publicLaw}${cast.raisesIncome ? ", income raised" : ""}${cast.lapses ? ", a lapse" : ""}${cast.revokesLate ? ", a late revocation" : ""}${cast.withdraws ? ", a withdrawal" : ""}`;

// The log accounts of a governed run: its verifiers and registries.
export const governedLogAccounts = (cast: GovernedCast): string[] => [...VERIFIERS, ...Array.from({ length: cast.registries }, (_, at) => `inp://r${String(at)}.sim`)];

// The actors' ids, in the order governedOwners makes them.
export const governedIds = (cast: GovernedCast): string[] => [
    "founder-0",
    "founder-1",
    "verifier-0",
    "verifier-1",
    ...Array.from({ length: cast.persons }, (_, at) => `person-${String(at)}`),
    ...cast.duplicates.map((_, at) => `duplicate-${String(at)}`),
    ...Array.from({ length: cast.registries }, (_, at) => `registry-${String(at)}`),
];

type Legislation = Extract<ConsensusRecord, { "@type": "Legislation" }>;
type Proposed = Legislation extends infer L ? (L extends Legislation ? Pick<L, "legislationType" | "changes"> : never) : never;

const law = (owner: ScriptedOwner, proposed: Proposed): ConsensusRecord => ({
    ...owner.base(0),
    "@type": "Legislation",
    ...proposed,
    document: { "@id": niOf(sha256(canonicalBytes({ law: proposed }))) },
});

const BURNT = "inp://w0.sim";
const burn = (owner: ScriptedOwner, fee: number, value: number): ConsensusRecord => ({
    ...owner.base(fee),
    "@type": "BurnAction",
    object: { "@id": `${BURNT}/3/${toHex(sha256(utf8(`work ${owner.id} ${String(owner.following)}`)))}` },
    registry: { "@id": BURNT },
    amount: amount(value),
});

const openProposals = (state: LedgerState, epoch: number): string[] =>
    [...state]
        .filter(([, leaf]) => leaf.kind === "proposal" && leaf.status === "open" && leaf.opens <= epoch && epoch <= leaf.closes)
        .map(([key]) => key.slice("proposal:".length))
        .toSorted();

const proposalOfBallot = (record: ConsensusRecord): string => (record["@type"] === "VoteAction" ? toHex(Buffer.from(record.object["@id"].slice("ni:///sha-256;".length), "base64url")) : "");

// A ballot on the nth proposal open in the epoch, if there is one; dropped once the proposal closes.
const ballot = (epoch: number, nth: number, option: "yes" | "no" | "abstain"): Step => ({
    epoch,
    build: (owner) => {
        const id = openProposals(owner.latest().state, owner.following)[nth];
        const digest = id === undefined ? undefined : fromHex(id);
        return digest === undefined ? undefined : { ...owner.base(0), "@type": "VoteAction", object: { "@id": niOf(digest) }, actionOption: option };
    },
    alive: (latest, record) => openProposals(latest.state, latest.epoch).includes(proposalOfBallot(record)),
});

interface Parties {
    readonly crypto: SimCrypto;
    readonly ledger: string;
    readonly random: Random;
    readonly entryFee: number;
    readonly founders: readonly SimKey[];
}

const VERIFIERS = ["inp://v0.sim", "inp://v1.sim"] as const;
const tagOf = (name: string): string => toHex(sha256(utf8(`tag ${name}`)));

// The steps of every actor of a governed run, by actor id.
const scripts = (cast: GovernedCast, parties: Parties, keys: Keys): Map<string, Step[]> => {
    const { random, entryFee } = parties;
    const long = cast.closes > 4;
    const founderHandover = cast.handover === "founder";
    const out = new Map<string, Step[]>();
    out.set("founder-0", [
        { epoch: 0, build: (owner) => law(owner, { legislationType: "verifiers", changes: { add: [{ account: VERIFIERS[0], ns: ["person", "operator"], capPerEpoch: 64, maxAssurance: "high" }, { account: VERIFIERS[1], ns: ["person"], capPerEpoch: 64, maxAssurance: "high" }], remove: [] } }) },
        { epoch: 0, build: (owner) => law(owner, { legislationType: "eras", changes: { add: [{ era: 1, ...SIM_ERA, committee: [...SIM_ERA.committee] }] } }) },
        ...(cast.raisesIncome ? [{ epoch: 0, build: (owner: ScriptedOwner) => law(owner, { legislationType: "parameters", changes: { params: { incomePerEpoch: 12_000_000 } } }) }] : []),
        ...keys.registries.map((registry) => ({ epoch: 1, build: (owner: ScriptedOwner): ConsensusRecord => ({ ...owner.base(0), "@type": "MoneyTransfer", recipient: { "@id": registry.log.account }, amount: amount(1_000_000) }) })),
        ...(founderHandover ? [{ epoch: 1, build: (owner: ScriptedOwner) => law(owner, { legislationType: "handover", changes: {} }) }] : []),
        // Still a founder in epoch 2 (the handover takes effect at 3): free. After it, the fee, and a free one refused.
        { epoch: 2, build: (owner) => burn(owner, 0, 10_000) },
        ...(founderHandover ? [{ epoch: 3, build: (owner: ScriptedOwner) => burn(owner, entryFee, 10_000) }, { epoch: 3, build: (owner: ScriptedOwner) => burn(owner, 0, 10_000), expect: "fee" as const, alive: never }] : [{ epoch: 3, build: (owner: ScriptedOwner) => burn(owner, 0, 10_000) }]),
        ...(long ? [{ epoch: 4, build: (owner: ScriptedOwner) => burn(owner, founderHandover ? entryFee : 0, 10_000) }] : []),
    ]);
    // A founder's law in epoch 2 passes as it is applied; in epoch 3, after a founder's handover, it is a proposal (this
    // founder counts as a person by then).
    out.set("founder-1", [
        { epoch: 2, build: (owner) => law(owner, { legislationType: "parameters", changes: { params: { jailEpochs: 21 } } }) },
        { epoch: 3, build: (owner) => law(owner, { legislationType: "parameters", changes: { params: { burnWindowEpochs: 20 } } }), alive: never },
        ...(long ? [ballot(4, 0, "yes"), ballot(4, 1, random.chance(0.7) ? "yes" : "no")] : []),
    ]);
    for (const index of [0, 1]) {
        out.set(`verifier-${String(index)}`, verifierSteps(cast, parties, keys, index));
    }
    const targets = new Set(cast.duplicates.map((duplicate) => duplicate.person));
    const proposer = Array.from({ length: cast.persons }, (_, at) => at).find((at) => !targets.has(at)) ?? 0;
    for (let person = 0; person < cast.persons; person++) {
        out.set(`person-${String(person)}`, personSteps(cast, parties, person === proposer, targets.has(person)));
    }
    for (const [at] of cast.duplicates.entries()) {
        // A contested holder counts for nothing: its law is refused.
        out.set(`duplicate-${String(at)}`, [{ epoch: 3, build: (owner) => law(owner, { legislationType: "parameters", changes: { params: { jailEpochs: 22 } } }), expect: "not-counting", alive: never }]);
    }
    for (const [at, registry] of keys.registries.entries()) {
        const register = (status: "ActiveActionStatus" | "CompletedActionStatus") => (owner: ScriptedOwner): ConsensusRecord => ({
            ...owner.base(entryFee),
            "@type": "RegisterAction",
            agent: { "@id": registry.operatorAccount },
            witnessKey: registry.witnessKey,
            actionStatus: status,
            operatorSig: parties.crypto.signForRecord(registry.operator.secret, OPERATOR_DOMAIN, canonicalBytes(operatorConsent(parties.ledger, registry.log.account, registry.witnessKey))),
        });
        out.set(`registry-${String(at)}`, [{ epoch: 2, build: authorize(registry.log, entryFee) }, { epoch: 3, build: register("ActiveActionStatus") }, ...(cast.withdraws && at === 0 ? [{ epoch: 4, build: register("CompletedActionStatus") }] : [])]);
    }
    return out;
};

const personSteps = (cast: GovernedCast, parties: Parties, proposes: boolean, duplicated: boolean): Step[] => {
    const { random } = parties;
    const steps: Step[] = [];
    if (proposes) {
        const proposed: Proposed =
            cast.publicLaw === "handover"
                ? { legislationType: "handover", changes: {} }
                : cast.publicLaw === "remove-verifier"
                  ? { legislationType: "verifiers", changes: { add: [], remove: [VERIFIERS[1]] } }
                  : { legislationType: "parameters", changes: { params: { incomePerEpoch: 9_000_000 } } };
        steps.push({ epoch: 3, build: (owner) => law(owner, proposed) });
    } else if (duplicated) {
        steps.push({ epoch: 3, build: (owner) => law(owner, { legislationType: "parameters", changes: { params: { jailEpochs: 23 } } }), expect: "not-counting", alive: never });
    } else if (random.chance(0.5)) {
        steps.push({ epoch: 3, build: (owner) => burn(owner, 0, 5_000) });
    }
    if (cast.closes > 4) {
        const option = (): "yes" | "no" | "abstain" => {
            const draw = random.next();
            return draw < 0.8 ? "yes" : draw < 0.9 ? "no" : "abstain";
        };
        // Now and then a person changes its mind: a later ballot replaces the earlier one.
        steps.push(...(random.chance(0.2) ? [ballot(4, 0, "no")] : []), ballot(4, 0, option()), ballot(4, 1, option()));
        steps.push(...(random.chance(0.5) ? [{ epoch: 5, build: (owner: ScriptedOwner) => burn(owner, 0, 5_000) }] : []));
    }
    return steps;
};

// A log account's AuthorizeAction: its log's key now (a registration, signed by that key), or the next one (a rotation,
// signed by the key in force; the log signs with the new key from the next entry).
const authorize = (log: SimLog, fee: number, rotate = false) => (owner: ScriptedOwner): ConsensusRecord => ({
    ...owner.base(fee),
    "@type": "AuthorizeAction",
    checkpointKey: (rotate ? log.nextKey() : log.key).key,
});

const attest = (holder: SimKey, ns: string, tag: string, assurance: "substantial" | "high", notAfter = 730) => (owner: ScriptedOwner): ConsensusRecord => ({
    ...owner.base(0),
    "@type": "PersonhoodAttestation",
    era: 1,
    ns,
    tag,
    holder: holder.key,
    verifier: { "@id": owner.account },
    method: assurance === "high" ? "in-person" : "document",
    assurance,
    notBefore: 2,
    notAfter,
});

const revoke = (name: string, reason: "duplicate" | "holder-request") => (owner: ScriptedOwner): ConsensusRecord | undefined => {
    const written = owner.wrote(name);
    if (written?.proof.kind !== "log") {
        return undefined;
    }
    const attestation = formatRef({ kind: "entry", address: written.proof.log.account.slice("inp://".length), seq: written.proof.log.entry.seq, leaf: written.id });
    return { ...owner.base(0), "@type": "PersonhoodRevocation", attestation: { "@id": attestation }, reason };
};

// The nth of a list the cast sized: always there.
const nth = <T>(items: readonly T[], at: number): T => {
    const item = items[at];
    if (item === undefined) {
        throw new Error(`no item ${String(at)}`);
    }
    return item;
};

// Each verifier registers its key first (free once listed); person p is attested by verifier p mod 2, its duplicate by the
// other; verifier 0 also attests founder 1 and operators; verifier 1 rotates its key before its epoch-3 steps.
const verifierSteps = (cast: GovernedCast, parties: Parties, keys: Keys, index: number): Step[] => {
    const ours = (person: number): boolean => person % 2 === index;
    const log = nth(keys.verifiers, index);
    const steps: Step[] = [{ epoch: 2, build: authorize(log, 0) }];
    for (let person = 0; person < cast.persons; person++) {
        const lapse = cast.lapses && person === cast.persons - 1 ? 4 : 730;
        if (ours(person)) {
            steps.push({ epoch: 2, name: `person-${String(person)}`, build: attest(nth(keys.persons, person), "person", tagOf(`person-${String(person)}`), "substantial", lapse) });
        }
    }
    for (const [at, { person }] of cast.duplicates.entries()) {
        if (!ours(person)) {
            steps.push({ epoch: 2, name: `duplicate-${String(at)}`, build: attest(nth(keys.duplicates, at), "person", tagOf(`person-${String(person)}`), "substantial") });
        }
    }
    if (index === 0) {
        steps.push({ epoch: 2, build: attest(nth(parties.founders, 1), "person", tagOf("founder-1"), "substantial") });
        steps.push(...keys.registries.map((registry, at) => ({ epoch: 2, build: attest(registry.operator, "operator", tagOf(`operator-${String(at)}`), "substantial") })));
    }
    return [...steps, ...(index === 1 ? [{ epoch: 3, build: authorize(log, 0, true) }] : []), ...resolutions(cast, keys, ours, index)];
};

// Epoch 3: a duplicate resolved by a stronger re-attestation of either holder, or by revoking the duplicate; epoch 4,
// in some long runs, a person's attestation withdrawn at its request.
const resolutions = (cast: GovernedCast, keys: Keys, ours: (person: number) => boolean, index: number): Step[] => {
    const steps: Step[] = [];
    for (const [at, { person, outcome }] of cast.duplicates.entries()) {
        const tag = tagOf(`person-${String(person)}`);
        if (outcome === "upgrade" && ours(person)) {
            steps.push({ epoch: 3, build: attest(nth(keys.persons, person), "person", tag, "high") });
        } else if (outcome === "revoke" && !ours(person)) {
            steps.push({ epoch: 3, build: revoke(`duplicate-${String(at)}`, "duplicate") });
        } else if (outcome === "duplicate-wins" && !ours(person)) {
            steps.push({ epoch: 3, build: attest(nth(keys.duplicates, at), "person", tag, "high") });
        }
    }
    const withdrawn = Array.from({ length: cast.persons }, (_, at) => at).find((person) => ours(person) && !cast.duplicates.some((duplicate) => duplicate.person === person));
    if (cast.revokesLate && index === 0 && withdrawn !== undefined) {
        steps.push({ epoch: 4, build: revoke(`person-${String(withdrawn)}`, "holder-request") });
    }
    return steps;
};

interface Keys {
    readonly verifiers: readonly SimLog[];
    readonly persons: readonly SimKey[];
    readonly duplicates: readonly SimKey[];
    readonly registries: readonly { readonly log: SimLog; readonly operator: SimKey; readonly operatorAccount: string; readonly witnessKey: SimKey["key"] }[];
}

// The scripted owners of a governed run, in governedIds' order.
export const governedOwners = (cast: GovernedCast, parties: Parties, env: OwnerEnv, accountOf: (key: SimKey) => string): ScriptedOwner[] => {
    const { crypto } = parties;
    const keys: Keys = {
        verifiers: VERIFIERS.map((account) => new SimLog(crypto, account.slice("inp://".length))),
        persons: Array.from({ length: cast.persons }, (_, at) => crypto.keyOf(`person-${String(at)}`)),
        duplicates: cast.duplicates.map((_, at) => crypto.keyOf(`duplicate-${String(at)}`)),
        registries: Array.from({ length: cast.registries }, (_, at) => {
            const operator = crypto.keyOf(`registry-operator-${String(at)}`);
            return { log: new SimLog(crypto, `r${String(at)}.sim`), operator, operatorAccount: accountOf(operator), witnessKey: crypto.keyOf(`registry-witness-${String(at)}`).key };
        }),
    };
    const steps = scripts(cast, parties, keys);
    const signers = new Map<string, SimKey | SimLog>([
        ["founder-0", parties.founders[0] ?? crypto.keyOf("founder-0")],
        ["founder-1", parties.founders[1] ?? crypto.keyOf("founder-1")],
        ...keys.verifiers.map((log, at) => [`verifier-${String(at)}`, log] as const),
        ...keys.persons.map((key, at) => [`person-${String(at)}`, key] as const),
        ...keys.duplicates.map((key, at) => [`duplicate-${String(at)}`, key] as const),
        ...keys.registries.map((registry, at) => [`registry-${String(at)}`, registry.log] as const),
    ]);
    return governedIds(cast).map((id) => new ScriptedOwner(id, signers.get(id) ?? crypto.keyOf(id), env, steps.get(id) ?? []));
};
