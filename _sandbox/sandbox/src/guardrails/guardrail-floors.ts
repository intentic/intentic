import { documentRule, itemKey, ruleRank, stricter } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import type { AdmissionRule } from "@intentic/sandbox-contract/schemas/command-admission";
import { type GuardrailRule, type Guardrails, type GuardrailUseCase, guardrailRulesOf, parseGuardrailItemKey } from "@intentic/sandbox-contract/schemas/guardrails";

/* A FLOOR UNDER THE OWNER'S GUARDRAILS: what the public-office preset and an organisation's pins write (compliance/preset.ts),
 * and what settings.json used to hold back (guardrails-from-settings-step.ts). One on a whole use case holds every item of
 * it too, whatever the owner set for one: a pinned "hold every visitor" has to hold a visitor. All pure. */

const itemsOf = (document: Guardrails, useCase: GuardrailUseCase): readonly (readonly [key: string, rule: GuardrailRule, item: string])[] =>
    Object.entries(document.items).flatMap(([key, rule]) => {
        const parsed = parseGuardrailItemKey(key);
        return parsed?.useCase === useCase ? [[key, rule, parsed.item] as const] : [];
    });

// Those of them looser than `floor`, raised to it.
const raised = (items: ReturnType<typeof itemsOf>, floor: GuardrailRule): Guardrails["items"] =>
    Object.fromEntries(items.map(([key, rule]) => [key, stricter(rule, floor)]));

/** The loosest answer a use case gives: its own (or the posture's), or any item set for it. */
export const loosestAnswer = (document: Guardrails, useCase: GuardrailUseCase): GuardrailRule =>
    itemsOf(document, useCase).reduce<GuardrailRule>(
        (loosest, [, rule]) => (ruleRank(rule) < ruleRank(loosest) ? rule : loosest),
        documentRule(document, useCase).rule,
    );

/** The document with a use case answering no looser than `floor` anywhere, `floor` being a rule the use case takes. */
export const tightenUseCase = (document: Guardrails, useCase: GuardrailUseCase, floor: GuardrailRule): Guardrails => ({
    ...document,
    useCases: ruleRank(documentRule(document, useCase).rule) < ruleRank(floor) ? { ...document.useCases, [useCase]: floor } : document.useCases,
    items: { ...document.items, ...raised(itemsOf(document, useCase), floor) },
});

/** The document with one item answering no looser than `floor`, a service's (`slack.*`) with every action of it set apart. */
export const tightenItem = (document: Guardrails, useCase: GuardrailUseCase, item: string, floor: GuardrailRule): Guardrails => ({
    ...document,
    items: {
        ...document.items,
        ...raised(item.endsWith(".*") ? itemsOf(document, useCase).filter(([, , one]) => one.startsWith(item.slice(0, -1))) : [], floor),
        [itemKey(useCase, item)]: stricter(documentRule(document, useCase, item).rule, floor),
    },
});

// A guardrail answer in the words the preset proposes in: a queue and an ask both hold for a person.
const ADMISSION_OF = { allow: "allow", queue: "hold", ask: "hold", never: "deny" } as const satisfies Record<GuardrailRule, AdmissionRule>;
export const admissionOf = (rule: GuardrailRule): AdmissionRule => ADMISSION_OF[rule];

const RULE_OF = { allow: "allow", hold: "queue", deny: "never" } as const satisfies Record<AdmissionRule, GuardrailRule>;
/** Such a word as a rule the use case, or one item of it, takes: a hold queues, or asks where nothing can wait in a queue. */
export const ruleOfAdmission = (useCase: GuardrailUseCase, value: AdmissionRule, item?: string): GuardrailRule => {
    const rules = guardrailRulesOf(useCase, item);
    return rules.find((rule) => ruleRank(rule) >= ruleRank(RULE_OF[value])) ?? rules.at(-1) ?? RULE_OF[value];
};
