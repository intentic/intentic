import type { GroupSamples } from "./context.ts";

// On the phone held with a request waiting (fixture/phones/phoneRules.ts). The save goes last, at the revision the phone starts on:
// it takes away the rules the others name.
export const phoneRulesSamples: GroupSamples<`phoneRules`> = () => ({
    list: undefined,
    get: { id: `galaxy-s24` },
    signals: { id: `galaxy-s24` },
    recovery: { id: `galaxy-s24` },
    answer: { id: `galaxy-s24`, ask: `a1`, answer: `give` },
    endTime: { id: `galaxy-s24`, exception: `x1` },
    time: { id: `galaxy-s24`, rule: `videos`, minutes: 15 },
    save: {
        id: `galaxy-s24`,
        revision: 7,
        managed: false,
        rules: [],
        report: { usage: false, apps: false },
        agent: { minutesPerDay: 0, tighten: false },
    },
});
