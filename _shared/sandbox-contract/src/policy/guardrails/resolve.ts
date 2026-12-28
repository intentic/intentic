import {
    GUARDRAIL_RULES,
    GUARDRAIL_USE_CASES,
    type GuardrailDecision,
    type GuardrailEffective,
    type GuardrailPosture,
    type GuardrailRule,
    type Guardrails,
    GuardrailsSchema,
    type GuardrailUseCase,
    guardrailAllows,
    guardrailItemKey,
    guardrailRulesOf,
} from "../../schemas/guardrails.js";

// How a guardrail answer is resolved, pure, so the daemon's gates, its routes and the
// editor cannot disagree on it. Strongest first, after the floor every gate keeps for itself (the hard rule, steps only a
// person can do, a credential gated to a named approver, organisation pins), which no answer here reaches:
//   1. the owner's answer for the item (`items["<useCase>:<item>"]`),
//   2. the owner's answer for the use case (`useCases[useCase]`),
//   3. the posture's default (POSTURE_DEFAULTS),
// then a payment above the owner's cap is queued, then in a turn that took in outside content the risky calls (a secret off its host list, an outward action, a
// delete on an owner's computer, a change to this sandbox that lasts past the turn) answer no looser than `outside.risky`,
// except a delete on a computer the owner set to allow by itself (itemCoversOutside).

// What each use case answers under each posture when the owner set nothing for it.
export const POSTURE_DEFAULTS = {
    comfort: {
        "sandbox.commands": "allow",
        "sandbox.installs": "allow",
        "devices.commands": "allow",
        "devices.admin": "allow",
        "secrets.newHost": "allow",
        "connectors.requests": "allow",
        "agents.spawnAfterOutside": "allow",
        "outward.actions": "allow",
        "outside.strangers": "allow",
        "outside.risky": "queue",
        "agents.questions": "allow",
        "sandbox.restart": "allow",
        "agents.nightQuestions": "allow",
        "capabilities.proposals": "allow",
        "capabilities.extensions": "allow",
        "capabilities.deviceDefaults": "allow",
        payments: "allow",
        "work.starts": "allow",
        // Not waited on either: the request stays a card for the owner while the turn goes on.
        "contacts.accept": "ask",
        "sandbox.manage": "allow",
    },
    secure: {
        "sandbox.commands": "ask",
        "sandbox.installs": "ask",
        "devices.commands": "ask",
        "devices.admin": "ask",
        "secrets.newHost": "ask",
        "connectors.requests": "ask",
        "agents.spawnAfterOutside": "ask",
        "outward.actions": "queue",
        "outside.strangers": "ask",
        "outside.risky": "ask",
        "agents.questions": "ask",
        "sandbox.restart": "ask",
        "agents.nightQuestions": "queue",
        "capabilities.proposals": "ask",
        "capabilities.extensions": "ask",
        "capabilities.deviceDefaults": "ask",
        payments: "ask",
        // The owner wired each of these up themselves, so neither posture holds it.
        "work.starts": "allow",
        "contacts.accept": "ask",
        "sandbox.manage": "ask",
    },
} as const satisfies { readonly [P in GuardrailPosture]: { readonly [U in GuardrailUseCase]: GuardrailRule } };

// A missing document: Comfort, no overrides, the default cap.
export const GUARDRAILS_DEFAULT: Guardrails = GuardrailsSchema.parse({});

/** A rule's place from loosest (0) to strictest. */
export const ruleRank = (rule: GuardrailRule): number => GUARDRAIL_RULES.indexOf(rule);

/** The stricter of two rules; the first on a tie. */
export const stricter = (a: GuardrailRule, b: GuardrailRule): GuardrailRule => (ruleRank(b) > ruleRank(a) ? b : a);

export const itemKey = guardrailItemKey;

/** The rule a posture gives a use case the owner set nothing for. */
export const postureDefault = (posture: GuardrailPosture, useCase: GuardrailUseCase): GuardrailRule => POSTURE_DEFAULTS[posture][useCase];

// An answer the use case or the item does not take (a document assembled by hand, a whole use case asking where one of
// its items cannot wait): the loosest it does take that is at least as strict, else its strictest. Never looser.
const clamp = (useCase: GuardrailUseCase, rule: GuardrailRule, item?: string): GuardrailRule => {
    if (guardrailAllows(useCase, rule, item)) {
        return rule;
    }
    const rules = guardrailRulesOf(useCase, item);
    return rules.find((allowed) => ruleRank(allowed) >= ruleRank(rule)) ?? rules.at(-1) ?? rule;
};

// The keys an item is looked up under, most specific first: an outward action `<provider>.<type>` falls back to the
// owner's answer for every action of its provider, `<provider>.*`.
const itemKeys = (useCase: GuardrailUseCase, item: string): readonly string[] => {
    const dot = item.indexOf(".");
    const provider = item.slice(0, dot);
    return useCase === "outward.actions" && dot > 0 && !item.endsWith(".*")
        ? [itemKey(useCase, item), itemKey(useCase, `${provider}.*`)]
        : [itemKey(useCase, item)];
};

/** A use case's answer from the owner's document alone: item, then use case, then posture. */
export const documentRule = (document: Guardrails, useCase: GuardrailUseCase, item?: string): GuardrailDecision => {
    for (const key of item === undefined ? [] : itemKeys(useCase, item)) {
        const rule = document.items[key];
        if (rule !== undefined) {
            return { rule: clamp(useCase, rule, item), source: "item" };
        }
    }
    const rule = document.useCases[useCase];
    return rule === undefined
        ? { rule: clamp(useCase, postureDefault(document.posture, useCase), item), source: "posture" }
        : { rule: clamp(useCase, rule, item), source: "useCase" };
};

// Atomic units (millionths of a dollar) of an amount the schema accepts; undefined for anything else.
const usdMicros = (amount: string): bigint | undefined => {
    const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(amount);
    return match === null ? undefined : BigInt(match[1] ?? "0") * 1_000_000n + BigInt((match[2] ?? "").padEnd(6, "0"));
};

/** Whether a payment goes over the owner's cap; an amount that cannot be read is over it. */
export const overPaymentCap = (document: Pick<Guardrails, "paymentCapUsd">, amountUsd: string | undefined): boolean => {
    const amount = amountUsd === undefined ? undefined : usdMicros(amountUsd);
    const cap = usdMicros(document.paymentCapUsd);
    return amount === undefined || cap === undefined || amount > cap;
};

export interface GuardrailQuery {
    // Which item of the use case, for one set per item (schemas/guardrails.ts GUARDRAIL_ITEM_KINDS).
    readonly item?: string | undefined;
    // Only an answer set for exactly `item` counts, and it is allowed without one: for a call the use case does not cover
    // by itself (one that only reads, or that no declaration names).
    readonly exact?: boolean | undefined;
    // The turn has taken in outside content (the daemon's guard/turn-taint.ts).
    readonly tainted?: boolean | undefined;
    // This call is one of the risky ones: a secret off its host list or where its destination cannot be read, an outward
    // action, a delete on an owner's computer, a change to this sandbox that lasts past the turn. Weighed only with `tainted`.
    readonly risky?: boolean | undefined;
    // For `payments`: the amount, as a decimal string. An allowed payment above the owner's cap, or with no amount, is
    // queued.
    readonly amountUsd?: string | undefined;
}

// 2026-12-27: a test PC set to allow, its destructive switch on, still queued every cleanup after a web search, and only
// loosening `outside.risky` for every computer, secret and post stopped it. Only the answer for that one computer counts:
// one for all of them, or the posture's, says nothing of a computer in particular. A secret's or a service's own answer
// does not reach this far, since what it lets out cannot be bounded to one machine.
const OUTSIDE_COVERED_BY_ITEM: ReadonlySet<GuardrailUseCase> = new Set<GuardrailUseCase>(["devices.commands", "devices.admin"]);

/** Whether an item of this use case set to allow also covers its risky calls in a turn that took in outside content. */
export const itemCoversOutside = (useCase: GuardrailUseCase): boolean => OUTSIDE_COVERED_BY_ITEM.has(useCase);

/** The rule a gate applies, and where it came from. */
export const resolveGuardrail = (document: Guardrails, useCase: GuardrailUseCase, query: GuardrailQuery = {}): GuardrailDecision => {
    if (query.exact === true) {
        const own = query.item === undefined ? undefined : document.items[itemKey(useCase, query.item)];
        return { rule: own === undefined ? "allow" : clamp(useCase, own, query.item), source: "item" };
    }
    let decision = documentRule(document, useCase, query.item);
    if (useCase === "payments" && decision.rule === "allow" && overPaymentCap(document, query.amountUsd)) {
        decision = { rule: "queue", source: "cap" };
    }
    const covered = decision.source === "item" && decision.rule === "allow" && itemCoversOutside(useCase);
    if (query.tainted === true && query.risky === true && useCase !== "outside.risky" && !covered) {
        const outside = documentRule(document, "outside.risky").rule;
        if (ruleRank(outside) > ruleRank(decision.rule)) {
            decision = { rule: outside, source: "outside" };
        }
    }
    return decision;
};

/** What every use case answers now as a whole, in the table's order: the routes' and the editor's list. */
export const effectiveGuardrails = (document: Guardrails): readonly GuardrailEffective[] =>
    GUARDRAIL_USE_CASES.map((useCase) => ({ useCase, ...documentRule(document, useCase) }));
