import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { headlineOf, standingMatches, standingOf } from "./standing";

// A conversation's own watches and its running loop are automations of that conversation: listed by what they wait for,
// under the conversation's name, and gone once the conversation is archived.

const agent = (id: string, fields: Partial<AgentSummary>): AgentSummary => ({ id, title: `Title ${id}`, ...fields }) as AgentSummary;

test(`a running loop and each armed watch become one entry, loops first and watches by their nearest deadline`, () => {
    const listed = standingOf([
        agent(`a`, { watches: [{ id: `w1`, note: `CI run 4821`, intervalSeconds: 60, deadlineAt: 900 }] }),
        agent(`b`, {
            loop: { state: `running`, iteration: 2, maxIterations: 6, goal: `suite passes` },
            watches: [{ id: `w2`, note: `deploy is live`, intervalSeconds: 300, deadlineAt: 100 }],
        }),
    ]);
    expect(listed.map((each) => each.key)).toEqual([`loop:b`, `watch:b:w2`, `watch:a:w1`]);
    expect(listed.map(headlineOf)).toEqual([`suite passes`, `deploy is live`, `CI run 4821`]);
    expect(listed[1]?.axes).toEqual({ when: `condition`, runs: `conversation`, lasts: `until-fires`, endsAt: 100 });
    expect(listed[0]?.axes.when).toBe(`until-done`);
});

test(`a loop that ended and an archived conversation's watch are not listed`, () => {
    expect(
        standingOf([
            agent(`a`, { loop: { state: `done`, iteration: 3, maxIterations: 6, goal: `g` } }),
            agent(`b`, { archivedAt: 1, watches: [{ id: `w`, note: `n`, intervalSeconds: 60, deadlineAt: 1 }] }),
        ]),
    ).toEqual([]);
});

test(`the filter reads the words and the conversation's name`, () => {
    const [watch] = standingOf([agent(`a`, { watches: [{ id: `w`, note: `CI run 4821`, intervalSeconds: 60, deadlineAt: 1 }] })]);
    expect(watch !== undefined && standingMatches(watch, `4821`)).toBe(true);
    expect(watch !== undefined && standingMatches(watch, `title a`)).toBe(true);
    expect(watch !== undefined && standingMatches(watch, `deploy`)).toBe(false);
});
