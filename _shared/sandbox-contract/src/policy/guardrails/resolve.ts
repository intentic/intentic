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

// How a guardrail answer is resolved (docs/architecture/guardrails.md), pure, so the daemon's gates, its routes and the
// editor cannot disagree on it. Strongest first, after the floor every gate keeps for itself (the hard rule, steps only a
// person can do, a credential gated to a named approver, organisation pins), which no answer here reaches:
//   1. the owner's answer for the item (`items["<useCase>:<item>"]`),
//   2. the owner's answer for the use case (`useCases[useCase]`),
//   3. the posture's default (POSTURE_DEFAULTS),
// then a payment above the owner's cap is queued, then a legacy rule read from the agent-writable workspace may only
// tighten, then in a turn that took in outside content the risky three (a secret off its host list, an outward action, a
// delete on an owner's computer) answer no looser than `outside.risky`.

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

// An override the use case does not take, as a document assembled by hand rather than parsed could hold one: the
// loosest rule it does take that is at least as strict, else its strictest. Never looser than what was written.
const clamp = (useCase: GuardrailUseCase, rule: GuardrailRule): GuardrailRule => {
    if (guardrailAllows(useCase, rule)) {
        return rule;
    }
    const rules = guardrailRulesOf(useCase);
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
            return { rule: clamp(useCase, rule), source: "item" };
        }
    }
    const rule = document.useCases[useCase];
    return rule === undefined ? { rule: postureDefault(document.posture, useCase), source: "posture" } : { rule: clamp(useCase, rule), source: "useCase" };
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
    // A rule the gate read from the agent-writable workspace (settings.json `actionRules` per-provider keys, `admission`
    // for the owner's own sources): it may make the answer stricter, never looser.
    readonly legacy?: GuardrailRule | undefined;
    // The turn has taken in outside content (the daemon's guard/turn-taint.ts).
    readonly tainted?: boolean | undefined;
    // This call is one of the risky three: a secret off its host list or where its destination cannot be read, an
    // outward action, a delete on an owner's computer. Weighed only with `tainted`.
    readonly risky?: boolean | undefined;
    // For `payments`: the amount, as a decimal string. An allowed payment above the owner's cap, or with no amount, is
    // queued.
    readonly amountUsd?: string | undefined;
}

/** The rule a gate applies, and where it came from. */
export const resolveGuardrail = (document: Guardrails, useCase: GuardrailUseCase, query: GuardrailQuery = {}): GuardrailDecision => {
    let decision = documentRule(document, useCase, query.item);
    if (useCase === "payments" && decision.rule === "allow" && overPaymentCap(document, query.amountUsd)) {
        decision = { rule: "queue", source: "cap" };
    }
    if (query.legacy !== undefined && ruleRank(query.legacy) > ruleRank(decision.rule)) {
        decision = { rule: query.legacy, source: "legacy" };
    }
    if (query.tainted === true && query.risky === true && useCase !== "outside.risky") {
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
