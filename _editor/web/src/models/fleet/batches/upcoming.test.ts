import type { AutomationSummary } from "@intentic/sandbox-contract/schemas/automations";
import { findingDraft, itemDraft, scheduledRuns } from "./upcoming";

// Work nobody has started, as the drafts Up next lists: what each says, and which booked runs are an agent's.

// SAFETY: the fields the rule reads, over an automation whose others it never looks at.
const automation = (id: string, over: Partial<AutomationSummary> = {}): AutomationSummary => ({ id, enabled: true, prompt: `Do ${id}.`, nextRun: 100, ...over }) as AutomationSummary;

it(`draws an item with what its agent is given, and a finding with where it stands`, () => {
    expect(itemDraft({ id: `a`, title: `Try the codec`, group: `Talks`, url: `https://example.com/a`, detail: `Half the size.` })).toEqual({
        id: `a`,
        title: `Try the codec`,
        from: `Talks`,
        words: { text: `Half the size.`, markdown: false },
        url: `https://example.com/a`,
    });
    expect(itemDraft({ id: `b`, title: `Bare` }).words).toBeUndefined();
    expect(findingDraft({ id: `f`, title: `Refund twice`, since: 1, source: `inbox`, left: false })).toEqual({ id: `f`, title: `Refund twice`, url: undefined });
});

it(`lists the runs booked for an agent, the soonest first, and says which look first`, () => {
    const runs = scheduledRuns([
        automation(`later`, { nextRun: 300 }),
        automation(`off`, { enabled: false }),
        automation(`never-booked`, { nextRun: undefined }),
        automation(`tells`, { target: { kind: `notify` } as AutomationSummary[`target`] }),
        automation(`always`, { nextRun: 200, guard: `true` }),
        automation(`guarded`, { nextRun: 100, guard: `test -f x`, note: `When x is there` }),
    ]);
    expect(runs.map(({ id, at, checks }) => [id, at, checks])).toEqual([
        [`guarded`, 100, true],
        [`always`, 200, false],
        [`later`, 300, false],
    ]);
    expect(runs[0]).toMatchObject({ title: `guarded`, from: `When x is there`, words: { text: `Do guarded.`, markdown: true } });
});
