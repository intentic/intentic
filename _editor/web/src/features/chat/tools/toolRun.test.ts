import type { TranscriptTool } from "@intentic/sandbox-contract/events/transcript";
import { summarizeRun } from "./toolRun";

const tool = (category: TranscriptTool["category"], over: Partial<TranscriptTool> = {}): TranscriptTool => ({ id: `t`, name: `Tool`, category, status: `completed`, ...over });

it(`breaks a run into kinds by what each call did, whatever its category says, what changed things first`, () => {
    const run = summarizeRun([
        tool(`read`),
        tool(`read`),
        tool(`search`),
        tool(`execute`, { status: `failed` }),
        // A shell call that carried a diff changed a file; a browser tool is the web.
        tool(`execute`, { content: [{ type: `diff`, path: `a.ts`, newText: `x` }] }),
        tool(`other`, { name: `Browser take screenshot` }),
        tool(`fetch`, { status: `in_progress` }),
        // One subagent each, however much it did, whether a page carries its calls or counts them.
        tool(`other`, { name: `Agent`, children: [tool(`edit`), tool(`edit`)] }),
        tool(`other`, { name: `Whatever`, nested: 4 }),
    ]);
    expect(run).toEqual({
        count: 9,
        kinds: [
            { kind: `subagents`, count: 2 },
            { kind: `edits`, count: 1 },
            { kind: `commands`, count: 1 },
            { kind: `web`, count: 2 },
            { kind: `searches`, count: 1 },
            { kind: `reads`, count: 2 },
        ],
        failed: 1,
        running: true,
    });
    expect(summarizeRun([])).toBeUndefined();
});
