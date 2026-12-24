// The posture's exceptions, one list: the owner's guardrails (a whole use case, one item), then each conversation that
// answers whether it goes ahead without asking on its own. Nothing that follows the posture is listed.
import { GuardrailsSchema } from "@intentic/sandbox-contract/schemas/guardrails";
import { clearing, exceptionKey, guardrailExceptions } from "./exceptions";

it(`lists nothing for a sandbox that follows its posture everywhere`, () => {
    expect(guardrailExceptions(GuardrailsSchema.parse({}), [])).toEqual([]);
    expect(guardrailExceptions(undefined, [])).toEqual([]);
});

it(`lists the owner's own answers first, then the conversations'`, () => {
    const document = GuardrailsSchema.parse({
        useCases: { payments: `never` },
        items: { "secrets.newHost:GITHUB_TOKEN": `ask`, "work.starts:schedule": `never` },
    });
    const exceptions = guardrailExceptions(document, [{ id: `c1`, title: `Fix the upload retry`, proceed: false }]);

    expect(exceptions).toEqual([
        { kind: `useCase`, useCase: `payments`, rule: `never` },
        { kind: `item`, useCase: `secrets.newHost`, item: `GITHUB_TOKEN`, rule: `ask` },
        { kind: `item`, useCase: `work.starts`, item: `schedule`, rule: `never` },
        { kind: `conversation`, id: `c1`, title: `Fix the upload retry`, proceed: false },
    ]);
    expect(new Set(exceptions.map(exceptionKey)).size).toBe(exceptions.length);
});

it(`clears the one answer an exception is, and nothing beside it`, () => {
    expect(clearing({ kind: `useCase`, useCase: `payments`, rule: `never` })).toEqual({ kind: `useCase`, useCase: `payments`, rule: undefined });
    expect(clearing({ kind: `item`, useCase: `secrets.newHost`, item: `GITHUB_TOKEN`, rule: `ask` })).toEqual({
        kind: `item`,
        useCase: `secrets.newHost`,
        item: `GITHUB_TOKEN`,
        rule: undefined,
    });
});
