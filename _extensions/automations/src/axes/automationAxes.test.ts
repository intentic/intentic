import type { Automation } from "@intentic/sandbox-contract/schemas/automations";
import { automationAxes, conditionWatchAxes, LOOP_AXES } from "./automationAxes";

// Every kind of work that starts by itself reads on the same three axes; these are the readings the Automations view
// and the seed skill rely on.

const automation = (fields: Partial<Automation>): Automation => ({
    id: `a`,
    trigger: { kind: `schedule`, cron: `0 9 * * *` },
    prompt: `p`,
    enabled: true,
    ...fields,
});

test(`a plain schedule runs a new agent on its clock, for as long as it is on`, () => {
    expect(automationAxes(automation({}))).toEqual({ when: `schedule`, runs: `agent`, lasts: `forever` });
});

test(`a one-time wake lasts once`, () => {
    expect(automationAxes(automation({ trigger: { kind: `once`, at: 1 } })).lasts).toBe(`once`);
});

test(`a check on a clock acts when the check passes; on an arrival it only narrows it`, () => {
    const watch = automation({ source: { kind: `url`, url: `https://example.com` }, until: `first-fire`, target: { kind: `notify` }, expiresAt: 5 });
    expect(automationAxes(watch)).toEqual({ when: `condition`, runs: `notify`, lasts: `until-fires`, endsAt: 5 });
    expect(automationAxes(automation({ guard: `test -s queue` })).when).toBe(`condition`);
    expect(automationAxes(automation({ trigger: { kind: `listener`, provider: `slack` }, guard: `true` })).when).toBe(`arrival`);
});

test(`webhooks and workspace moments are events; a conversation target carries that conversation on`, () => {
    expect(automationAxes(automation({ trigger: { kind: `event` } })).when).toBe(`event`);
    expect(automationAxes(automation({ trigger: { kind: `workspace`, event: `agent.landed` } })).when).toBe(`event`);
    expect(automationAxes(automation({ target: { kind: `conversation`, conversationId: `c` } })).runs).toBe(`conversation`);
});

test(`a condition watch and a loop are automations of their own conversation`, () => {
    expect(conditionWatchAxes({ deadlineAt: 9 })).toEqual({ when: `condition`, runs: `conversation`, lasts: `until-fires`, endsAt: 9 });
    expect(LOOP_AXES).toEqual({ when: `until-done`, runs: `conversation`, lasts: `until-fires` });
});
