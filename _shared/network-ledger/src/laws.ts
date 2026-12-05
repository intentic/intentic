import { byText, type Run } from "./close-run.js";
import type { RulesLeaf } from "./ledger.js";
import { paramsAfter } from "./params.js";

/* GOVERNANCE AT THE CLOSE (README, Governance and step 7): tallying the proposals whose voting ended, and the laws that
   take effect at the next epoch entering the rules leaf. */

export type UpcomingLaw = RulesLeaf["upcoming"][number];

const VERIFIERS_MAX = 256;
const ERAS_MAX = 64;

type Changes = UpcomingLaw["changes"];

const withVerifiers = (rules: RulesLeaf, changes: Changes): RulesLeaf => {
    if (!("remove" in changes)) {
        return rules;
    }
    const removed = new Set([...changes.remove, ...changes.add.map((verifier) => verifier.account)]);
    const verifiers = [...rules.verifiers.filter((verifier) => !removed.has(verifier.account)), ...changes.add];
    return verifiers.length > VERIFIERS_MAX ? rules : { ...rules, verifiers };
};

const withEras = (rules: RulesLeaf, changes: Changes): RulesLeaf => {
    if (!("add" in changes) || "remove" in changes) {
        return rules;
    }
    const eras = [...rules.eras];
    for (const era of changes.add) {
        const clash = eras.some((held) => held.era === era.era || (era.fromEpoch <= held.toEpoch && held.fromEpoch <= era.toEpoch));
        if (!clash) {
            eras.push(era);
        }
    }
    return eras.length > ERAS_MAX ? rules : { ...rules, eras };
};

// The rules after one law takes effect. A law whose result breaks the rules' bounds (a parameter result with
// witnessesMin above witnessesMax, more verifiers or eras than the leaf holds) is not applied; an era overlapping one
// the rules hold, or reusing its number, is left out.
export const applyLaw = (rules: RulesLeaf, law: UpcomingLaw): RulesLeaf => {
    const { changes } = law;
    switch (law.legislationType) {
        case "parameters": {
            const params = "params" in changes ? paramsAfter(rules.params, changes.params) : undefined;
            return params === undefined ? rules : { ...rules, params };
        }
        case "verifiers":
            return withVerifiers(rules, changes);
        case "eras":
            return withEras(rules, changes);
        case "upgrade":
            return "core" in changes ? { ...rules, core: changes.core } : rules;
        case "handover":
            return { ...rules, founders: [] };
    }
};

const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

// When a law passed at this close takes effect: activationDelayEpochs later, an upgrade at its own epoch if later.
export const activationOf = (run: Run, law: UpcomingLaw["changes"], type: UpcomingLaw["legislationType"]): number => {
    const delayed = run.ctx.epoch + run.rules.params.activationDelayEpochs;
    return type === "upgrade" && "activatesEpoch" in law ? Math.max(delayed, law.activatesEpoch) : delayed;
};

// Step 7: tally the proposals whose voting ended at e; the laws passed at this close (founders' among them) join the
// waiting list by entry id; those taking effect at e + 1 enter the rules, in the list's order.
export const passLaws = (run: Run, passedByFounders: readonly UpcomingLaw[]): void => {
    const e = run.ctx.epoch;
    const params = run.rules.params;
    const passed = [...passedByFounders];
    for (const [key, leaf] of run.state) {
        if (leaf.kind !== "proposal" || leaf.status !== "open" || leaf.closes !== e) {
            continue;
        }
        const cast = BigInt(leaf.yes + leaf.no + leaf.abstain);
        const turnout = cast >= ceilDiv(BigInt(leaf.electorate) * BigInt(params.turnoutBps), 10_000n);
        const special = leaf.legislationType === "upgrade" || leaf.legislationType === "handover";
        const supermajority = BigInt(leaf.yes) >= ceilDiv(BigInt(leaf.yes + leaf.no) * BigInt(params.supermajorityBps), 10_000n);
        const ok = turnout && leaf.yes > leaf.no && (!special || supermajority);
        run.state.set(key, { ...leaf, status: ok ? "passed" : "failed" });
        if (ok) {
            const law = key.slice("proposal:".length);
            passed.push({ activatesEpoch: activationOf(run, leaf.changes, leaf.legislationType), law, legislationType: leaf.legislationType, changes: leaf.changes });
        }
    }
    const upcoming = [...run.rules.upcoming, ...passed.toSorted((a, b) => byText(a.law, b.law))];
    let rules: RulesLeaf = { ...run.rules, upcoming: upcoming.filter((law) => law.activatesEpoch > e + 1) };
    for (const law of upcoming.filter((candidate) => candidate.activatesEpoch <= e + 1)) {
        rules = applyLaw(rules, law);
    }
    run.state.set("rules", rules);
};
