import "@intentic/testing/dom";
import { effectiveGuardrails } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import { GUARDRAIL_USE_CASES, GuardrailsSchema } from "@intentic/sandbox-contract/schemas/guardrails";
import { differingCount, FOLLOW, GUARDRAIL_GROUPS, judgeOff, ruleChoices, rulesOf, useCaseNote, useCaseTitle } from "./guardrailWords";

// The guardrails in the reader's words: a closed picker must say what happens and what it follows, every use case must
// be listed once and worded, and the posture's line must count what answers otherwise, whatever set it so.

it(`offers following first, worded as what it gives now and what it follows, then each answer the use case takes`, () => {
    const choices = ruleChoices(rulesOf(`secrets.newHost`), { rule: `allow`, from: `Comfort`, hint: `` });

    expect(choices.map((choice) => choice.value)).toEqual([FOLLOW, `allow`, `queue`, `ask`, `never`]);
    expect(choices[0]?.label).toBe(`Allow · Comfort`);
    expect(choices.slice(1).map((choice) => choice.label)).toEqual([`Allow`, `Queue`, `Ask`, `Never`]);
});

it(`offers no answer a use case does not take`, () => {
    expect(ruleChoices(rulesOf(`sandbox.commands`), { rule: `ask`, from: `Secure`, hint: `` }).map((choice) => choice.value)).toEqual([FOLLOW, `allow`, `ask`]);
});

it(`lists every use case in exactly one group, each with a title and a note`, () => {
    const listed = GUARDRAIL_GROUPS.flatMap((group) => group.useCases);

    expect([...listed].sort()).toEqual([...GUARDRAIL_USE_CASES].sort());
    for (const useCase of GUARDRAIL_USE_CASES) {
        expect(useCaseTitle(useCase)).not.toContain(`sandbox.guardrails`);
        expect(useCaseNote(useCase)).not.toContain(`sandbox.guardrails`);
    }
});

it(`counts the use cases answering otherwise than the posture, set as a whole or not`, () => {
    const comfort = GuardrailsSchema.parse({});
    expect(differingCount({ guardrails: comfort, unreadable: false, effective: [...effectiveGuardrails(comfort)] })).toBe(0);

    // An override equal to the posture's own answer changes nothing a reader would notice; an item never counts.
    const set = GuardrailsSchema.parse({
        useCases: { "sandbox.installs": `ask`, "sandbox.restart": `allow`, payments: `never` },
        items: { "secrets.newHost:GITHUB_TOKEN": `never` },
    });
    expect(differingCount({ guardrails: set, unreadable: false, effective: [...effectiveGuardrails(set)] })).toBe(2);
});

it(`reads the judge as off while flagged commands are allowed, and never off before the guardrails are read`, () => {
    expect(judgeOff(true, `allow`)).toBe(true);
    expect(judgeOff(true, `ask`)).toBe(false);
    expect(judgeOff(false, undefined)).toBe(false);
});
