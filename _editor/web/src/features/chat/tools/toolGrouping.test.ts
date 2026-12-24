import type { TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import { groupConsecutiveTools } from "./toolGrouping";

// Each call as `name target`, and the runs as how many of what stand together.
const runs = (...calls: string[]): string[] =>
    groupConsecutiveTools(
        calls.map((call, index): TranscriptTool => {
            const [name = ``, target] = call.split(` `);
            return { id: `t${index}`, name, target, category: `edit`, status: `completed` };
        }),
    ).map((entry) => (`kind` in entry ? `${entry.name} ${entry.target} ×${entry.tools.length}` : entry.id));

it.each([
    [`three of the same call as one, and nothing less`, [`Edit a`, `Edit a`, `Edit a`, `Read x`, `Edit b`, `Edit b`], [`Edit a ×3`, `t3`, `t4`, `t5`]],
    [`only calls in a row, on one target`, [`Edit a`, `Edit a`, `Edit b`, `Edit a`], [`t0`, `t1`, `t2`, `t3`]],
    [`calls with no target`, [`Bash`, `Bash`, `Bash`, `Bash`], [`Bash undefined ×4`]],
    [`subagents, whichever door each came through`, [`Agent`, `mcp__subagents__spawn`, `Task`, `Read`], [`Agent undefined ×3`, `t3`]],
])(`groups %s`, (_what, calls, expected) => {
    expect(runs(...calls)).toEqual(expected);
});
