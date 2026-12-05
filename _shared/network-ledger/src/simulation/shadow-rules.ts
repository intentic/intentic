import { sha256 } from "@noble/hashes/sha2.js";
import { canonicalBytes, toHex } from "@intentic/network-protocol";
import type { RulesLeaf } from "../ledger.js";
import { type Params, ParamsSchema } from "../params.js";
import type { ConsensusRecord } from "../records.js";

/* THE README'S PERSONHOOD AND GOVERNANCE RULES, spelled out again for the observer (shadow.ts): who a tag counts for,
   who counts in a namespace at an epoch, what a law changes, whether a rules leaf holds a law, whether a tally passes.
   Written from the README, not imported from the ledger, so the simulation checks the ledger's functions against an
   account that does not share their mistakes. */

export type Assurance = "low" | "substantial" | "high";
const RANK = { low: 1, substantial: 2, high: 3 } as const satisfies Readonly<Record<Assurance, number>>;
export const rankOf = (assurance: Assurance): number => RANK[assurance];
const ERA_COMMITTEE_MIN = 3;
const HOLDER_KEY_BYTES = 2624;

export interface Line {
    readonly account: string;
    readonly attestation: string;
    readonly verifier: string;
    readonly assurance: Assurance;
    readonly notBefore: number;
    readonly notAfter: number;
}

export interface Tag {
    readonly era: number;
    readonly ns: string;
    readonly tag: string;
    lines: Line[];
}

export type Changes = RulesLeaf["upcoming"][number]["changes"];
export type LawType = RulesLeaf["upcoming"][number]["legislationType"];

export interface Law {
    readonly law: string;
    readonly type: LawType;
    readonly changes: Changes;
    readonly activates: number;
}

export interface Rules {
    readonly params: Params;
    readonly verifiers: RulesLeaf["verifiers"];
    readonly eras: RulesLeaf["eras"];
    readonly core: RulesLeaf["core"];
    readonly founders: readonly string[];
    readonly upcoming: readonly Law[];
}

export type Option = "yes" | "no" | "abstain";
export interface Proposal {
    readonly proposer: string;
    readonly type: LawType;
    readonly changes: Changes;
    readonly opens: number;
    readonly closes: number;
    readonly ballots: Map<string, Option>;
    electorate: number;
    status: "open" | "passed" | "failed";
}

export interface Candidate {
    readonly key: string;
    readonly operator: string;
    readonly active: boolean;
}

// The model's view at one moment: the tags, the rules in force, the proposals and the candidates.
export interface View {
    readonly tags: ReadonlyMap<string, Tag>;
    readonly rules: Rules;
    readonly proposals: ReadonlyMap<string, Proposal>;
    readonly candidates: ReadonlyMap<string, Candidate>;
}

export const same = <T>(a: T, b: T): boolean => toHex(canonicalBytes(a)) === toHex(canonicalBytes(b));
export const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;
export const debitOf = (record: ConsensusRecord): number => ("amount" in record ? record.amount.value : 0) + (record.fee ?? 0);
export const tagKeyOf = (tag: { readonly era: number; readonly ns: string; readonly tag: string }): string => `${String(tag.era)}/${tag.ns}/${tag.tag}`;

// The 32 bytes, hex, an ni:///sha-256; name holds.
export const hexOfNi = (uri: string): string | undefined => {
    const match = /^ni:\/\/\/sha-256;([A-Za-z0-9_-]{43})$/u.exec(uri);
    const bytes = match?.[1] === undefined ? undefined : Buffer.from(match[1], "base64url");
    return bytes?.length === 32 ? bytes.toString("hex") : undefined;
};

// A personhood account is ph: and the SHA-256 of its key's raw bytes.
export const holderOf = (key: { readonly hsig: string }): string | undefined => {
    const bytes = Buffer.from(key.hsig, "base64url");
    return bytes.length === HOLDER_KEY_BYTES ? `ph:${toHex(sha256(bytes))}` : undefined;
};

// Which holder a tag counts for: the only account, or the one whose best assurance is strictly above every other's.
export const countingOf = (lines: readonly Line[]): string | null => {
    const best = new Map<string, number>();
    for (const line of lines) {
        best.set(line.account, Math.max(best.get(line.account) ?? 0, RANK[line.assurance]));
    }
    const top = Math.max(0, ...best.values());
    const at = [...best].filter(([, rank]) => rank === top);
    return at.length === 1 ? (at[0]?.[0] ?? null) : null;
};

// Two or more accounts tied at the top: the tag counts for neither.
export const contestedOf = (lines: readonly Line[]): boolean => countingOf(lines) === null && new Set(lines.map((line) => line.account)).size > 1;

// Whether an account counts in a namespace at epoch t (README, Personhood, "Counting at epoch t in a state X").
// The tags an account counts by in a namespace at t: each one counting for it, in a live era, with a line of its own that
// is in date and from a verifier listed for the namespace.
const countingTags = (tags: ReadonlyMap<string, Tag>, rules: Rules, account: string, ns: string, t: number): string[] => {
    const listed = (line: Line): boolean => rules.verifiers.some((verifier) => verifier.account === line.verifier && verifier.ns.includes(ns));
    const out: string[] = [];
    for (const [key, tag] of tags) {
        const era = tag.ns === ns && countingOf(tag.lines) === account ? rules.eras.find((candidate) => candidate.era === tag.era) : undefined;
        const live = era !== undefined && era.fromEpoch <= t && t <= era.toEpoch && era.committee.length >= ERA_COMMITTEE_MIN;
        if (live && tag.lines.some((line) => line.account === account && line.notBefore <= t && t <= line.notAfter && listed(line))) {
            out.push(key);
        }
    }
    return out;
};

export const countsIn = (tags: ReadonlyMap<string, Tag>, rules: Rules, account: string, ns: string, t: number): boolean => countingTags(tags, rules, account, ns, t).length > 0;

export const countsAsPerson = (view: Pick<View, "tags" | "rules">, account: string, t: number): boolean => account.startsWith("ph:") && countsIn(view.tags, view.rules, account, "person", t);

// Whose a ballot is (README, Governance, "Ballots"): the person tag its account counts by, `tag:<era>/person/<tag>`, the
// smallest if several, so a later ballot under the same tag replaces it whichever account casts it.
export const voterOf = (view: Pick<View, "tags" | "rules">, account: string, t: number): string =>
    countingTags(view.tags, view.rules, account, "person", t)
        .map((key) => `tag:${key}`)
        .toSorted(byText)[0] ?? account;

// The personhood accounts counting in `person` at t: the supply's `persons`, an electorate, who draws income.
export const personsAt = (tags: ReadonlyMap<string, Tag>, rules: Rules, t: number): Set<string> => {
    const out = new Set<string>();
    for (const tag of tags.values()) {
        for (const line of tag.lines) {
            if (countsAsPerson({ tags, rules }, line.account, t)) {
                out.add(line.account);
            }
        }
    }
    return out;
};

export interface Tally {
    readonly yes: number;
    readonly no: number;
    readonly abstain: number;
}
export const tallyOf = (proposal: Proposal): Tally => {
    const votes = { yes: 0, no: 0, abstain: 0 };
    for (const option of proposal.ballots.values()) {
        votes[option] += 1;
    }
    return votes;
};

// Whether a proposal passes at the close of its last voting epoch (README, Governance, "Passing").
export const passes = (proposal: Proposal, params: Params): boolean => {
    const votes = tallyOf(proposal);
    const turnout = BigInt(votes.yes + votes.no + votes.abstain) >= ceilDiv(BigInt(proposal.electorate) * BigInt(params.turnoutBps), 10_000n);
    const special = proposal.type === "upgrade" || proposal.type === "handover";
    const supermajority = BigInt(votes.yes) >= ceilDiv(BigInt(votes.yes + votes.no) * BigInt(params.supermajorityBps), 10_000n);
    return turnout && votes.yes > votes.no && (!special || supermajority);
};

// When a law passed at the close of e takes effect: activationDelayEpochs later, an upgrade at its own epoch if later.
export const activationOf = (type: LawType, changes: Changes, epoch: number, params: Params): number => {
    const delayed = epoch + params.activationDelayEpochs;
    return type === "upgrade" && "activatesEpoch" in changes ? Math.max(delayed, changes.activatesEpoch) : delayed;
};

// The rules after one law takes effect (README, Governance: the kinds and what each changes).
export const applyLaw = (rules: Rules, law: Law): Rules => {
    const { changes } = law;
    switch (law.type) {
        case "parameters": {
            const merged = "params" in changes ? ParamsSchema.safeParse({ ...rules.params, ...changes.params }) : undefined;
            return merged?.success === true && merged.data.witnessesMin <= merged.data.witnessesMax ? { ...rules, params: merged.data } : rules;
        }
        case "verifiers": {
            if (!("remove" in changes)) {
                return rules;
            }
            const gone = new Set([...changes.remove, ...changes.add.map((verifier) => verifier.account)]);
            return { ...rules, verifiers: [...rules.verifiers.filter((verifier) => !gone.has(verifier.account)), ...changes.add] };
        }
        case "eras":
            return "add" in changes && !("remove" in changes) ? { ...rules, eras: withEras(rules.eras, changes.add) } : rules;
        case "upgrade":
            return "core" in changes ? { ...rules, core: changes.core } : rules;
        case "handover":
            return { ...rules, founders: [] };
    }
};

// Eras added, leaving out one that reuses a number or overlaps an era held.
const withEras = (held: Rules["eras"], added: Rules["eras"]): Rules["eras"] => {
    const eras = [...held];
    for (const era of added) {
        if (!eras.some((known) => known.era === era.era || (era.fromEpoch <= known.toEpoch && known.fromEpoch <= era.toEpoch))) {
            eras.push(era);
        }
    }
    return eras;
};

// Whether a rules leaf reflects a law: applying the law to it changes nothing it is about.
export const holds = (rules: RulesLeaf, law: Law): boolean => {
    const { changes } = law;
    switch (law.type) {
        case "parameters":
            return "params" in changes && same({ ...rules.params, ...changes.params }, rules.params);
        case "verifiers":
            return (
                "remove" in changes &&
                changes.add.every((verifier) => rules.verifiers.some((known) => same(known, verifier))) &&
                changes.remove.every((account) => !rules.verifiers.some((known) => known.account === account))
            );
        case "eras":
            return "add" in changes && !("remove" in changes) && changes.add.every((era) => rules.eras.some((known) => same(known, era)));
        case "upgrade":
            return "core" in changes && same(rules.core, changes.core);
        case "handover":
            return rules.founders.length === 0;
    }
};
