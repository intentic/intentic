import type { TranscriptRow } from "@intentic/sandbox-contract/events/transcript";
import { lastWords } from "./lastWords";

// The scratch pad's header: the last words someone said, past the rows that carry none (a tool call, an empty ask, a notice).
it.each<[string, unknown[], ReturnType<typeof lastWords>]>([
    [`the reader's`, [{ role: `assistant`, text: `first` }, { role: `user`, text: `second` }], { who: `you`, text: `second` }],
    [
        `the agent's, before rows with no words`,
        [{ role: `assistant`, text: `the reply` }, { role: `assistant`, text: ``, permission: { requestId: `p`, toolName: `Bash`, status: `pending` } }, { role: `system`, text: `a notice` }],
        { who: `agent`, text: `the reply` },
    ],
    [`a plan's`, [{ role: `assistant`, text: ``, plan: { text: `1. Add the **route**` } }], { who: `agent`, text: `Add the route` }],
    [`nobody's`, [], undefined],
])(`takes the newest words: %s`, (_name, rows, expected) => {
    // SAFETY: each fixture names only the fields lastWords reads (role, text, and a card's).
    expect(lastWords(rows as TranscriptRow[])).toEqual(expected);
});
