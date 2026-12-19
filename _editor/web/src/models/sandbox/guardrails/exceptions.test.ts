// The posture's exceptions, one list whoever set them: the owner's guardrails (a whole use case, one item), then each
// conversation that answers whether it goes ahead without asking on its own, then what the
// workspace's settings hold back further (an action, work of the owner's own setup, a question at night saved for
// morning where the guardrails would go with the pick). Nothing that follows the posture is listed.
import { GuardrailsSchema } from "@intentic/sandbox-contract/schemas/guardrails";
import { SandboxSettingsSchema } from "@intentic/sandbox-contract/schemas/settings";
import { exceptionKey, exceptionRemoval, guardrailExceptions } from "./exceptions";

const settings = SandboxSettingsSchema.parse({});

it(`lists nothing for a sandbox that follows its posture everywhere`, () => {
    expect(guardrailExceptions({ document: GuardrailsSchema.parse({}), settings, nightRule: `allow` })).toEqual([]);
    expect(guardrailExceptions({ document: undefined, settings: undefined, nightRule: undefined })).toEqual([]);
});

it(`lists the owner's own answers first, then the settings' holds`, () => {
    const document = GuardrailsSchema.parse({ useCases: { payments: `never` }, items: { "secrets.newHost:GITHUB_TOKEN": `ask` } });
    const held = {
        ...settings,
        actionRules: { "slack.*": `hold`, "discord.message.send": `allow` },
        admission: { ...settings.admission, schedule: `deny` },
        nightHours: { ...settings.nightHours, questions: `defer` },
    } as const;
    const conversations = [{ id: `c1`, title: `Fix the upload retry`, proceed: false }];
    const exceptions = guardrailExceptions({ document, settings: held, nightRule: `allow`, conversations });

    expect(exceptions).toEqual([
        { kind: `useCase`, useCase: `payments`, rule: `never` },
        { kind: `item`, useCase: `secrets.newHost`, item: `GITHUB_TOKEN`, rule: `ask` },
        { kind: `conversation`, id: `c1`, title: `Fix the upload retry`, proceed: false },
        { kind: `action`, key: `slack.*`, rule: `hold` },
        { kind: `admission`, key: `schedule`, rule: `deny` },
        { kind: `nightQuestions` },
    ]);
    expect(new Set(exceptions.map(exceptionKey)).size).toBe(exceptions.length);
});

// Secure already saves a question for morning, and a sandbox older than that use case reads the stored value alone.
it(`counts a stored "save for morning" only where the guardrails would go with the pick`, () => {
    const deferred = { ...settings, nightHours: { ...settings.nightHours, questions: `defer` } } as const;
    expect(guardrailExceptions({ document: undefined, settings: deferred, nightRule: `queue` })).toEqual([]);
    expect(guardrailExceptions({ document: undefined, settings: deferred, nightRule: undefined })).toEqual([]);
});

// Taking one back returns that answer to the posture: the owner's own clear in the guardrails, a settings hold allows again.
it(`takes each exception back where it was set, touching nothing else`, () => {
    const held = {
        ...settings,
        actionRules: { "slack.*": `hold`, "discord.message.send": `deny` },
        admission: { ...settings.admission, schedule: `deny` },
        nightHours: { ...settings.nightHours, questions: `defer` },
    } as const;

    expect(exceptionRemoval({ kind: `useCase`, useCase: `payments`, rule: `never` }, held)).toEqual({
        to: `guardrails`,
        write: { kind: `useCase`, useCase: `payments`, rule: undefined },
    });
    expect(exceptionRemoval({ kind: `item`, useCase: `secrets.newHost`, item: `GITHUB_TOKEN`, rule: `ask` }, undefined)).toEqual({
        to: `guardrails`,
        write: { kind: `item`, useCase: `secrets.newHost`, item: `GITHUB_TOKEN`, rule: undefined },
    });
    expect(exceptionRemoval({ kind: `conversation`, id: `c1`, title: `Fix it`, proceed: true }, held)).toEqual({ to: `conversation`, id: `c1` });
    expect(exceptionRemoval({ kind: `action`, key: `slack.*`, rule: `hold` }, held)).toEqual({
        to: `settings`,
        patch: { actionRules: { "discord.message.send": `deny` } },
    });
    expect(exceptionRemoval({ kind: `admission`, key: `schedule`, rule: `deny` }, held)).toEqual({
        to: `settings`,
        patch: { admission: { ...held.admission, schedule: `allow` } },
    });
    expect(exceptionRemoval({ kind: `nightQuestions` }, held)).toEqual({
        to: `settings`,
        patch: { nightHours: { ...held.nightHours, questions: `decide` } },
    });
    expect(exceptionRemoval({ kind: `nightQuestions` }, undefined)).toBeUndefined();
});
