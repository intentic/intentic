import { documentRule, ruleRank, stricter } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import type { AdmissionRule } from "@intentic/sandbox-contract/schemas/command-admission";
import { type GuardrailRule, type Guardrails, type GuardrailUseCase, guardrailRulesOf, parseGuardrailItemKey } from "@intentic/sandbox-contract/schemas/guardrails";

/* THE PUBLIC-OFFICE PRESET'S ITEMS OVER THE OWNER'S GUARDRAILS (preset.ts, docs/architecture/guardrails.md). An item pins a
 * whole use case, so it reads the loosest answer the use case gives anywhere (its own, or the posture's, or any item set
 * for it) and writes a floor under all of them: a pinned "hold every visitor" has to hold a visitor whatever the owner
 * set for one item. All pure. */

const itemsOf = (document: Guardrails, useCase: GuardrailUseCase): readonly (readonly [string, GuardrailRule])[] =>
    Object.entries(document.items).filter(([key]) => parseGuardrailItemKey(key)?.useCase === useCase);

/** The loosest answer a use case gives: its own (or the posture's), or any item set for it. */
export const loosestAnswer = (document: Guardrails, useCase: GuardrailUseCase): GuardrailRule =>
    itemsOf(document, useCase).reduce<GuardrailRule>(
        (loosest, [, rule]) => (ruleRank(rule) < ruleRank(loosest) ? rule : loosest),
        documentRule(document, useCase).rule,
    );

/** The document with a use case answering no looser than `floor` anywhere, `floor` being a rule the use case takes. */
export const tightenUseCase = (document: Guardrails, useCase: GuardrailUseCase, floor: GuardrailRule): Guardrails => {
    const own = documentRule(document, useCase).rule;
    const raised = itemsOf(document, useCase).filter(([, rule]) => ruleRank(rule) < ruleRank(floor));
    return {
        ...document,
        useCases: ruleRank(own) < ruleRank(floor) ? { ...document.useCases, [useCase]: floor } : document.useCases,
        items: { ...document.items, ...Object.fromEntries(raised.map(([key, rule]) => [key, stricter(rule, floor)])) },
    };
};

// A guardrail answer in the admission policy's words, the preset's vocabulary for what holds work: a queue and an ask
// both hold it for a person.
const ADMISSION_OF = { allow: "allow", queue: "hold", ask: "hold", never: "deny" } as const satisfies Record<GuardrailRule, AdmissionRule>;
export const admissionOf = (rule: GuardrailRule): AdmissionRule => ADMISSION_OF[rule];

/** An admission word as a rule the use case takes: hold is ask, deny is never, each the nearest stricter one it takes. */
export const ruleOfAdmission = (useCase: GuardrailUseCase, value: AdmissionRule): GuardrailRule => {
    const wanted: GuardrailRule = value === "allow" ? "allow" : value === "hold" ? "ask" : "never";
    const rules = guardrailRulesOf(useCase);
    return rules.find((rule) => ruleRank(rule) >= ruleRank(wanted)) ?? rules.at(-1) ?? wanted;
};
