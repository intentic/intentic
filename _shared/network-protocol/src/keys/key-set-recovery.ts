import { RecoveryFingerprintSchema, type RecoveryKey, RecoveryKeySchema, s2sRecoveryFingerprint } from "../author-id.js";
import { drop, type Held, isOp, type Of, type Reading, signedCopy, use } from "./key-set-read.js";
import type { NamedRecovery } from "./key-set-state.js";
import { type InceptionBody, KEY_PATH_MAX, type KeyStatement } from "./key-statement.js";

/* THE RECOVERY KEY'S OWN LINE. The inception names the first recovery key, by its public key or only by its s2s/2
   fingerprint. Every statement a recovery key signs carries that key, as its s2s vouch inside a handover does, and the
   fingerprint is the hash of the key: so a statement is checked against the fingerprint with nothing else in hand.
   Each recovery key counts its own statements, 1, 2, 3…. Its line ends at the lowest count at which it signed a
   `recovery` statement: whatever it signed above that count is void, and of the handovers it vouched for only those
   that statement keeps still count. When that statement stands, the key it names is the next recovery key; when it does
   not (the count was signed twice, or the key is one the author had before), the author has no recovery key from there
   on, since nothing can say which of two successors was meant. Nothing in the device keys' tree can touch any of this,
   so it is read first. */

type ByRecovery = (Of<"add"> | Of<"remove"> | Of<"recovery"> | Of<"annul">) & { readonly statement: { readonly recoveryKey: RecoveryKey } };
const isByRecovery = (held: Held): held is ByRecovery => !isOp(held, "inception") && !isOp(held, "handover") && held.statement.signer === "recovery" && held.statement.recoveryKey !== undefined;

// A statement the recovery key signed that stands, with the ids of the statements that make its signing key known.
export interface BySigned<Op extends "add" | "remove"> {
    readonly held: Of<Op>;
    readonly copy: KeyStatement;
    readonly proof: readonly string[];
}

// A recovery key this author has had, by its fingerprint, and the `recovery` statements that led from the one the
// inception names to it.
export interface RecoveryGeneration {
    readonly fingerprint: string;
    readonly proof: readonly string[];
}

export interface RecoveryRead {
    // The author's last recovery key, if the inception named one: the one in force, unless its line ended.
    readonly named?: NamedRecovery | undefined;
    readonly keys: ReadonlyMap<string, RecoveryGeneration>;
    readonly adds: readonly BySigned<"add">[];
    readonly removes: readonly BySigned<"remove">[];
    readonly annulled: ReadonlySet<string>;
    // For each recovery key whose line ended, by fingerprint: the handovers it vouched for that still count.
    readonly vouches: ReadonlyMap<string, ReadonlySet<string>>;
    // Whether a recovery key signed two statements at one count.
    readonly flagged: boolean;
    // The highest count the last recovery key has used.
    readonly count: number;
}

const namedAt = (inception: InceptionBody): NamedRecovery | undefined => {
    const key = RecoveryKeySchema.safeParse(inception.recovery);
    if (key.success) {
        return { fingerprint: s2sRecoveryFingerprint(key.data), hsigRoot: key.data.hsigRoot };
    }
    const fingerprint = RecoveryFingerprintSchema.safeParse(inception.recovery);
    return fingerprint.success ? { fingerprint: fingerprint.data } : undefined;
};

interface Verified {
    readonly held: ByRecovery;
    readonly copy: KeyStatement;
}

interface Collected {
    readonly adds: BySigned<"add">[];
    readonly removes: BySigned<"remove">[];
    readonly annulled: Set<string>;
    readonly keys: Map<string, RecoveryGeneration>;
    readonly vouches: Map<string, ReadonlySet<string>>;
    // The recovery public keys seen, by fingerprint.
    readonly shown: Map<string, string>;
    flagged: boolean;
    count: number;
}

// What one of a recovery key's statements does once it stands.
const keep = (reading: Reading, collected: Collected, generation: RecoveryGeneration, { held, copy }: Verified): void => {
    if (isOp(held, "add")) {
        collected.adds.push({ held, copy, proof: generation.proof });
    } else if (isOp(held, "remove")) {
        collected.removes.push({ held, copy, proof: generation.proof });
    } else {
        use(reading, held, copy);
        for (const id of isOp(held, "annul") ? held.statement.statements : []) {
            collected.annulled.add(id);
        }
    }
};

// The statements one recovery key signed, with the counts it signed twice left out and said, and the count its line
// ends at: the lowest at which it named a successor, whether or not that statement stands.
const laneOf = (reading: Reading, collected: Collected, generation: RecoveryGeneration, signed: readonly ByRecovery[]) => {
    const mine: Verified[] = [];
    const rest: ByRecovery[] = [];
    for (const held of signed) {
        const { hsigRoot } = held.statement.recoveryKey;
        if (s2sRecoveryFingerprint({ hsigRoot }) !== generation.fingerprint) {
            rest.push(held);
            continue;
        }
        const copy = signedCopy(reading, held, "hsig-root/1", hsigRoot);
        if (copy === undefined) {
            drop(reading, held, "invalid", "its signature does not verify");
        } else {
            mine.push({ held, copy });
        }
    }
    collected.count = mine.reduce((highest, each) => Math.max(highest, each.held.statement.n), 0);
    const counts = Map.groupBy(mine, (each) => each.held.statement.n);
    const lane = mine.filter((each) => (counts.get(each.held.statement.n)?.length ?? 0) === 1).toSorted((left, right) => left.held.statement.n - right.held.statement.n);
    for (const { held } of mine.filter((each) => !lane.includes(each))) {
        collected.flagged = true;
        drop(reading, held, "void", `the recovery key signed two statements at count ${held.statement.n}`);
    }
    const ends = mine.reduce((lowest, each) => (isOp(each.held, "recovery") ? Math.min(lowest, each.held.statement.n) : lowest), Number.POSITIVE_INFINITY);
    return { lane, rest, ends };
};

// One recovery key's statements: those up to the end of its line stand, and the key it hands over to is returned.
interface GenerationRead {
    readonly rest: ByRecovery[];
    readonly next?: RecoveryGeneration | undefined;
}
const readGeneration = (reading: Reading, collected: Collected, generation: RecoveryGeneration, signed: readonly ByRecovery[]): GenerationRead => {
    const { lane, rest, ends } = laneOf(reading, collected, generation, signed);
    let next: RecoveryGeneration | undefined;
    let keeps: readonly string[] = [];
    for (const each of lane) {
        const fingerprint = isOp(each.held, "recovery") ? s2sRecoveryFingerprint(each.held.statement.recovery) : undefined;
        if (each.held.statement.n > ends) {
            drop(reading, each.held, "void", "the recovery key signed it after it named its successor");
        } else if (fingerprint !== undefined && collected.keys.has(fingerprint)) {
            drop(reading, each.held, "void", "it names a recovery key this author has had before");
        } else {
            keep(reading, collected, generation, each);
            if (isOp(each.held, "recovery") && fingerprint !== undefined) {
                next = { fingerprint, proof: [...generation.proof, each.held.id] };
                keeps = each.held.statement.keeps ?? [];
                collected.shown.set(fingerprint, each.held.statement.recovery.hsigRoot);
            }
        }
    }
    if (ends !== Number.POSITIVE_INFINITY) {
        collected.vouches.set(generation.fingerprint, new Set(keeps));
    }
    return { rest, next };
};

// The recovery public keys a set carries, by fingerprint: the one its inception names in full, and those carried by
// the statements a recovery key signed and by its s2s vouches. A fingerprint is the hash of its key, so carrying is
// showing.
const shownKeys = (named: NamedRecovery | undefined, held: readonly Held[]): Map<string, string> => {
    const shown = new Map<string, string>();
    for (const each of held) {
        const key = isByRecovery(each) ? each.statement.recoveryKey : isOp(each, "handover") && each.statement.vouch.by === "recovery" ? each.statement.vouch.keys : undefined;
        if (key !== undefined) {
            shown.set(s2sRecoveryFingerprint(key), key.hsigRoot);
        }
    }
    if (named?.hsigRoot !== undefined) {
        shown.set(named.fingerprint, named.hsigRoot);
    }
    return shown;
};

// The recovery keys this author has had, what they signed that stands, and what they annulled.
export const readRecovery = (reading: Reading, inception: InceptionBody, held: readonly Held[]): RecoveryRead => {
    const named = namedAt(inception);
    const collected: Collected = { adds: [], removes: [], annulled: new Set(), keys: new Map(), vouches: new Map(), shown: shownKeys(named, held), flagged: false, count: 0 };
    let signed = held.filter(isByRecovery);
    let generation: RecoveryGeneration | undefined = named === undefined ? undefined : { fingerprint: named.fingerprint, proof: [] };
    let last = generation;
    while (generation !== undefined && collected.keys.size < KEY_PATH_MAX) {
        collected.keys.set(generation.fingerprint, generation);
        last = generation;
        const read = readGeneration(reading, collected, generation, signed);
        signed = read.rest;
        generation = read.next;
    }
    for (const each of signed) {
        if (named === undefined) {
            drop(reading, each, "invalid", "it is signed by a recovery key, and this author's inception names none");
        } else {
            drop(reading, each, "pending", "it is signed by a recovery key this set does not know for this author");
        }
    }
    return { named: last === undefined ? undefined : { fingerprint: last.fingerprint, hsigRoot: collected.shown.get(last.fingerprint) }, ...collected };
};
