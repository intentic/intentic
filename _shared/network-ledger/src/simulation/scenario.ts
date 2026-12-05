import { quorumOf, WEIGHT_TOTAL } from "../amounts.js";
import { type HsigPublicKey, personhoodAccountOf } from "../codec.js";
import { genesisState } from "../ledger.js";
import type { Genesis, Params } from "../params.js";
import { ByzantineHost, HONEST, type Misbehaviour } from "./byzantine.js";
import { type HostEnv, SharedByEpoch } from "./host-base.js";
import { describeGoverned, drawGoverned, type GovernedCast, governedIds, governedLogAccounts, governedOwners } from "./governance.js";
import { Random, SimCrypto, simLedger, type SimLedger, SimLog, T0 } from "./kit.js";
import type { Msg } from "./messages.js";
import { Observer, type Outage } from "./observer.js";
import { AuthorNode, type DoubleSpend, OwnerNode } from "./owner.js";
import { WitnessHost } from "./witness-host.js";
import { type Crash, type Faults, type Partition, World } from "./world.js";

/* ONE SIMULATED RUN FROM ONE SEED: the seed draws the witnesses (7 or 10, equal weights, as a genesis has them), which of them are Byzantine
   and how (fewer than a third of the weight unless asked), the owners and which double-spends (and, beside them, a log
   author whose genesis allocation pins its checkpoint key, and which may rotate it), the network's faults
   until GST (drops, delays, reordering spikes, partitions), crash windows, clock skews and, if asked, an outage of a
   third or more of the weight, or the founders, verifiers, persons and registries of a governed run (governance.ts). It runs until every honest witness has decided the target close or time is up, and
   the observer checks the properties. Everything comes from the seed: a failing seed replays exactly. */

const SIM_PARAMS: Partial<Params> = {
    commitMs: 2000,
    revealMs: 1000,
    proposeMs: 1500,
    prevoteMs: 1000,
    precommitMs: 1000,
    roundStepMs: 500,
    batchMaxMs: 20,
    batchMaxVotes: 64,
    clockToleranceMs: 3000,
};

// A governed run's laws pass and take effect within it: a ballot lasts one epoch, a law takes effect two after it passes.
const GOVERNED_PARAMS: Partial<Params> = { ...SIM_PARAMS, votingEpochs: 1, activationDelayEpochs: 2 };

const EPOCH_MS = 3_600_000;
const SKEW_MAX = 1000;
const GOSSIP_MS = 1500;
const MAX_EVENTS = 3_000_000;

export interface ScenarioOptions {
    readonly witnesses?: number;
    readonly byzantine?: number;
    readonly misbehaviour?: Misbehaviour;
    readonly doubleSpend?: DoubleSpend;
    readonly outage?: boolean;
    // Closes to decide: epochs 0 … closes − 1.
    readonly closes?: number;
    readonly calm?: boolean;
    readonly maxEvents?: number;
    // Founders, verifiers, persons and registries filing personhood, laws, ballots and registrations (governance.ts).
    readonly governance?: boolean;
}

export interface Report {
    readonly seed: number;
    readonly violations: readonly string[];
    readonly lastClosed: number;
    readonly events: number;
    readonly certificates: number;
    readonly byzantine: readonly string[];
    readonly observer: Observer;
    readonly hosts: readonly WitnessHost[];
    readonly ledger: string;
    readonly genesis: Genesis;
    readonly verify: HostEnv["verify"];
    readonly summary: string;
}

interface CachedLedger {
    readonly crypto: SimCrypto;
    readonly sim: SimLedger;
}
const ledgers = new Map<string, CachedLedger>();
const ledgerFor = (witnesses: number, owners: number, governed: boolean): CachedLedger => {
    const key = `${String(witnesses)}:${String(owners)}${governed ? ":governed" : ""}`;
    let known = ledgers.get(key);
    if (known === undefined) {
        const crypto = new SimCrypto();
        known = { crypto, sim: governed ? simLedger(crypto, witnesses, owners, GOVERNED_PARAMS, { governed: { founders: 2 } }) : simLedger(crypto, witnesses, owners, SIM_PARAMS, { authors: 1 }) };
        ledgers.set(key, known);
    }
    return known;
};

// The most witnesses of n equal shares whose weight stays below a third.
const faultyCount = (witnesses: number): number => {
    const share = WEIGHT_TOTAL / witnesses;
    let count = 0;
    while ((count + 1) * share < WEIGHT_TOTAL - quorumOf(WEIGHT_TOTAL) + 1) {
        count += 1;
    }
    return count;
};

// Enough witnesses of n equal shares down that the rest are not a quorum.
const outageCount = (witnesses: number): number => {
    const share = WEIGHT_TOTAL / witnesses;
    let up = witnesses;
    while (up * share >= quorumOf(WEIGHT_TOTAL)) {
        up -= 1;
    }
    return witnesses - up;
};

const drawMisbehaviour = (random: Random): Misbehaviour => ({
    votesAnything: random.chance(0.6),
    equivocatesClose: random.chance(0.5),
    withholds: random.chance(0.25),
    wrongState: random.chance(0.3),
    hidesBatch: random.chance(0.3),
    forgesLogs: random.chance(0.5),
});

// A moment near an epoch boundary before GST, where faults hurt most.
const nearBoundary = (random: Random, gst: number): number => {
    const boundary = T0 + EPOCH_MS * (1 + random.int(2));
    const at = boundary + random.between(-30_000, 30_000);
    return random.chance(0.5) && at < gst ? at : random.between(T0, Math.max(T0 + 1, gst));
};

const drawFaults = (random: Random, parties: readonly string[], witnesses: readonly string[], calm: boolean): Faults => {
    const gst = calm ? T0 : T0 + random.between(0.2, 1.6) * EPOCH_MS;
    const partitions: Partition[] = [];
    for (let count = calm ? 0 : random.int(3); count > 0; count--) {
        const from = nearBoundary(random, gst);
        const groups: [string[], string[]] = [[], []];
        for (const party of parties) {
            groups[random.int(2)]?.push(party);
        }
        partitions.push({ from, to: from + random.between(1000, 60_000), groups });
    }
    const crashes: Crash[] = [];
    for (let count = calm ? 0 : random.int(3); count > 0; count--) {
        const from = nearBoundary(random, gst + EPOCH_MS);
        crashes.push({ party: random.pick(witnesses), from, to: from + random.between(1000, 120_000) });
    }
    const delayMin = random.between(1, 30);
    return {
        gst,
        dropRate: calm ? 0 : random.between(0, 0.25),
        delayMin,
        delayMax: delayMin + random.between(10, 500),
        spikeRate: calm ? 0 : random.between(0, 0.1),
        spikeMax: random.between(1000, 15_000),
        partitions,
        crashes,
        calmMax: 50,
    };
};

interface Cast {
    readonly n: number;
    readonly owners: number;
    readonly byzantine: string[];
    readonly misbehaviour: Map<string, Misbehaviour>;
    readonly spenders: Map<string, DoubleSpend>;
}

const drawCast = (random: Random, options: ScenarioOptions): Cast => {
    const n = options.witnesses ?? random.pick([7, 7, 10]);
    const owners = 3 + random.int(3);
    const ids = Array.from({ length: n }, (_, at) => `inp://w${String(at)}.sim`);
    const count = options.byzantine ?? random.int(faultyCount(n) + 1);
    const byzantine: string[] = [];
    while (byzantine.length < count) {
        const pick = random.pick(ids);
        if (!byzantine.includes(pick)) {
            byzantine.push(pick);
        }
    }
    const misbehaviour = new Map(byzantine.map((id) => [id, options.misbehaviour ?? drawMisbehaviour(random)] as const));
    const spenders = new Map<string, DoubleSpend>();
    if (options.doubleSpend !== undefined) {
        spenders.set("owner-0", options.doubleSpend);
    } else if (random.chance(0.5)) {
        spenders.set(`owner-${String(random.int(owners))}`, random.chance(0.5) ? "race" : "split");
    }
    return { n, owners, byzantine: byzantine.toSorted(), misbehaviour, spenders };
};

const accountOfKey = (key: HsigPublicKey): string => personhoodAccountOf(key) ?? "";

interface Planned {
    readonly crashes: Crash[];
    readonly outage: Outage;
}

const outageOf = (random: Random, cast: Cast, ids: readonly string[]): Planned => {
    const down = outageCount(cast.n);
    const honest = ids.filter((id) => !cast.byzantine.includes(id));
    const chosen = [...honest, ...cast.byzantine].slice(0, down);
    const from = T0 + EPOCH_MS - random.between(0, 20_000);
    const to = from + random.between(60_000, 600_000);
    return { crashes: chosen.map((party) => ({ party, from, to })), outage: { from, to } };
};

export const runScenario = async (seed: number, options: ScenarioOptions = {}): Promise<Report> => {
    const random = new Random(seed);
    const cast = drawCast(random, options);
    const governed: GovernedCast | undefined = options.governance === true ? drawGoverned(random) : undefined;
    const { crypto, sim } = ledgerFor(cast.n, cast.owners, governed !== undefined);
    const ids = sim.witnesses.map((witness) => witness.id);
    const authorIds = sim.authors.map((_, at) => `author-${String(at)}`);
    const ownerIds = [...sim.owners.map((_, at) => `owner-${String(at)}`), ...authorIds, ...(governed === undefined ? [] : governedIds(governed))];
    let faults = drawFaults(random, [...ids, ...ownerIds], ids, options.calm ?? random.chance(0.1));
    const outages: Outage[] = [];
    if (options.outage === true) {
        const outage = outageOf(random, cast, ids);
        faults = { ...faults, crashes: [...faults.crashes.filter((crash) => crash.to < outage.outage.from || crash.from > outage.outage.to), ...outage.crashes] };
        outages.push(outage.outage);
    }
    const world = new World<Msg>(random, faults, T0);
    const S = genesisState(sim.genesis);
    const observer = new Observer(sim.genesis, S, new Set(cast.byzantine), sim.ledger, (domain, message, key, sig) => crypto.verifySync(domain, message, key, sig));
    // The stand-in's check is one SHA-256, as cheap as a cache lookup would be: no cachingVerifier here.
    const verify = crypto.verify;
    // Every log account a forger may pick: the authors and the verifier the genesis registered, the governed run's verifiers
    // and registries before and after they register, and the witnesses, which never do.
    const logAccounts = [...sim.authors, ...(governed === undefined ? [sim.verifier] : governedLogAccounts(governed)), ...ids];
    const env: HostEnv = {
        world,
        crypto,
        ledger: sim.ledger,
        verify,
        verifiers: { verify, checkpoint: crypto.checkpoint },
        observer,
        witnesses: ids,
        shared: new SharedByEpoch(),
        independent: random.pick(ids.filter((id) => !cast.byzantine.includes(id))),
        gossipMs: GOSSIP_MS,
        logAccounts,
    };
    const ctx = { ledger: sim.ledger, epoch: 0, epochEnd: T0 + EPOCH_MS };
    const hosts = sim.witnesses.map((witness) => {
        const skew = random.between(-SKEW_MAX, SKEW_MAX);
        const misbehaviour = cast.misbehaviour.get(witness.id);
        if (misbehaviour === undefined) {
            return new WitnessHost(witness.id, witness.key, env, skew, S, ctx);
        }
        const host = new ByzantineHost(witness.id, witness.key, env, skew, S, ctx);
        host.misbehaviour = misbehaviour;
        return host;
    });
    const closes = options.closes ?? governed?.closes ?? 3;
    const ownerEnv = { world, crypto, ledger: sim.ledger, verify, observer, accounts: [...sim.owners.map((key) => accountOfKey(key.key)), ...sim.authors], registries: ids, lastEntryEpoch: closes - 1, colluders: cast.byzantine };
    // A split double spend is planned away from the boundary, where it would only meet witnesses that have stopped.
    const owners = sim.owners.map((key, at) => {
        const spend = cast.spenders.get(`owner-${String(at)}`) ?? "none";
        return new OwnerNode(`owner-${String(at)}`, key, ownerEnv, spend, spend === "split" ? 0 : 0.3);
    });
    owners.push(...sim.authors.map((account, at) => new AuthorNode(authorIds[at] ?? account, new SimLog(crypto, account.slice("inp://".length)), ownerEnv)));
    if (governed !== undefined) {
        const parties = { crypto, ledger: sim.ledger, random, entryFee: sim.genesis.params.entryFee, founders: sim.founders };
        owners.push(...governedOwners(governed, parties, ownerEnv, (key) => accountOfKey(key.key)));
    }
    for (const actor of [...hosts, ...owners]) {
        world.add(actor);
    }
    for (const host of hosts) {
        host.start();
    }
    for (const owner of owners) {
        owner.start();
    }
    const honest = hosts.filter((host) => !cast.byzantine.includes(host.id));
    const target = closes - 1;
    const events = await world.run(T0 + (closes + 2) * EPOCH_MS, () => honest.every((host) => host.closeOf(target) !== undefined), options.maxEvents ?? MAX_EVENTS);
    const violations = observer.finish(target, true, outages, faults.delayMax + faults.spikeMax + 1000);
    const misbehaving = cast.byzantine.map((id) => `${id}:${Object.entries(cast.misbehaviour.get(id) ?? HONEST).filter(([, on]) => on).map(([name]) => name).join("+")}`);
    const summary = `seed ${String(seed)}${governed === undefined ? "" : ` (${describeGoverned(governed)})`}: ${String(cast.n)} witnesses, byzantine [${misbehaving.join(", ")}], ${String(cast.owners)} owners, spenders ${JSON.stringify([...cast.spenders])}, gst +${String(Math.round((faults.gst - T0) / 1000))}s, drop ${faults.dropRate.toFixed(2)}, ${String(faults.partitions.length)} partitions, ${String(faults.crashes.length)} crashes; ${String(events)} events, ${String(world.delivered)} delivered, ${String(world.dropped)} dropped, last close ${String(observer.lastClosed())}, ${String(observer.assembled.length)} certificates`;
    return { seed, violations, lastClosed: observer.lastClosed(), events, certificates: observer.assembled.length, byzantine: cast.byzantine, observer, hosts, ledger: sim.ledger, genesis: sim.genesis, verify, summary };
};

