import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import type { TranscriptSubagent } from "@intentic/sandbox-contract/events/transcript";
import { subagentView } from "./subagentCard";

const spawned: TranscriptSubagent = { id: `sub-x`, kind: `spawned`, description: `Port the parser`, status: `running`, toolUses: 3 };
const roster = (over: Partial<SubagentSession>) => (id: string): SubagentSession | undefined =>
    id === `sub-x` ? { id, kind: `spawned`, conversationId: `c1`, status: `running`, startedAt: 1, activityAt: 2, ...over } : undefined;

it(`names an in-process subagent by its card and a spawned one by its own conversation`, () => {
    expect(subagentView(`call-1`, { kind: `subagent`, status: `running` }, undefined, true)?.id).toBe(`call-1`);
    expect(subagentView(`call-9`, spawned, undefined, true)?.id).toBe(`sub-x`);
    expect(subagentView(`t1`, undefined, undefined, true)).toBeUndefined();
});

// A spawned subagent works on after the turn that started it; the roster is how its card keeps up.
it(`brings the turn's record up to date from the roster, keeping what the roster does not say`, () => {
    expect(subagentView(`call-9`, spawned, roster({ status: `completed`, summary: `Ported.`, toolUses: 12 }), false)).toEqual({
        id: `sub-x`,
        subagent: { ...spawned, status: `completed`, summary: `Ported.`, toolUses: 12 },
        working: false,
    });
});

it(`calls it working only on the word of its live turn or the roster, never of a record frozen at its turn's end`, () => {
    expect(subagentView(`call-9`, spawned, undefined, true)?.working).toBe(true);
    expect(subagentView(`call-9`, spawned, roster({ status: `blocked` }), false)?.working).toBe(true);
    expect(subagentView(`call-9`, spawned, () => undefined, false)?.working).toBe(false);
});
