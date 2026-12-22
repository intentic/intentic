import type { GroupSamples } from "./context.ts";

// On the phone held with a request waiting (fixture/phones/phoneRules.ts). The save goes last, since it
// takes away the rules the others name, and at the revision the close and the open before it leave: each moves it on by one from 7.
export const phoneRulesSamples: GroupSamples<`phoneRules`> = () => ({
    list: undefined,
    get: { id: `galaxy-s24` },
    signals: { id: `galaxy-s24` },
    recovery: { id: `galaxy-s24` },
    answer: { id: `galaxy-s24`, ask: `a1`, answer: `give` },
    endTime: { id: `galaxy-s24`, exception: `x1` },
    time: { id: `galaxy-s24`, rule: `videos`, minutes: 15 },
    close: { id: `galaxy-s24`, apps: { only: [`com.instagram.android`] }, after: 5, minutes: 30 },
    open: { id: `galaxy-s24`, closure: `c1` },
    save: {
        id: `galaxy-s24`,
        revision: 9,
        managed: false,
        rules: [],
        report: { usage: false, apps: false },
        agent: { minutesPerDay: 0, tighten: false },
    },
});
