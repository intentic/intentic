import "@intentic/testing/dom";
import { GUARDRAILS_DEFAULT, itemKey, resolveGuardrail } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import { GUARDRAIL_USE_CASES, guardrailRulesOf } from "@intentic/sandbox-contract/schemas/guardrails";
import { FOLLOW, GUARDRAIL_GROUPS, itemRuleHint, judgeOff, ruleChoices, useCaseCard, useCaseTitle } from "./guardrailWords";

// The guardrails in the reader's words: a closed picker must say what happens and what it follows, every use case must
// be listed once and worded. What answers otherwise than the posture is exceptions.test.ts's.

it(`offers no answer a use case does not take`, () => {
    expect(ruleChoices(guardrailRulesOf(`sandbox.commands`), { rule: `ask`, from: `Secure`, hint: `` }).map((choice) => choice.value)).toEqual([FOLLOW, `allow`, `ask`]);
});

it(`lists every use case in exactly one group, each with a title and a card in words`, () => {
    const listed = GUARDRAIL_GROUPS.flatMap((group) => group.useCases);

    expect([...listed].sort()).toEqual([...GUARDRAIL_USE_CASES].sort());
    for (const useCase of GUARDRAIL_USE_CASES) {
        expect(useCaseTitle(useCase)).not.toContain(`sandbox.guardrails`);
        expect(JSON.stringify(useCaseCard(useCase))).not.toContain(`sandbox.guardrails`);
    }
});

it(`reads the judge as off while flagged commands are allowed, and never off before the guardrails are read`, () => {
    expect(judgeOff(true, `allow`)).toBe(true);
    expect(judgeOff(true, `ask`)).toBe(false);
    expect(judgeOff(false, undefined)).toBe(false);
});

// What one item's Allow promises on its picker is what the gate does with it after outside content: a computer's covers
// its deletes, a secret's or a service's does not.
describe(`itemRuleHint`, () => {
    const after = { tainted: true, risky: true };

    it.each([
        [`devices.commands`, `rog`],
        [`devices.admin`, `rog`],
        [`secrets.newHost`, `GITHUB_TOKEN`],
        [`outward.actions`, `slack.post`],
    ] as const)(`says of %s what its Allow lets through`, (useCase, item) => {
        const document = { ...GUARDRAILS_DEFAULT, items: { [itemKey(useCase, item)]: `allow` as const } };
        const runs = resolveGuardrail(document, useCase, { item, ...after }).rule === `allow`;
        expect(itemRuleHint(useCase, `allow`).includes(`even to delete after reading outside content`)).toBe(runs);
    });

    it(`words a computer's other answers as everywhere else`, () => {
        expect(itemRuleHint(`devices.commands`, `ask`)).toBe(itemRuleHint(`secrets.newHost`, `ask`));
    });
});
