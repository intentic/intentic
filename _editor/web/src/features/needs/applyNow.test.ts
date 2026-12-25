import type { Need } from "@intentic/sandbox-contract/schemas/needs";
import { applyNow } from "./applyNow";

type Status = Need[`status`];
const refused = new Error(`not working yet`);

// `known` is this editor's copy, `fresh` the daemon's on a re-read; a refusal of a need already closed is no failure.
test.each<{ known: Status | undefined; fresh?: Status | Error; lenient?: boolean; sent: number; fails: boolean }>([
    { known: `open`, sent: 1, fails: true },
    { known: `open`, fresh: `open`, sent: 1, fails: true },
    { known: `open`, fresh: new Error(`offline`), sent: 1, fails: true },
    { known: `open`, fresh: `met`, sent: 1, fails: false },
    { known: `open`, lenient: true, sent: 1, fails: false },
    { known: undefined, sent: 1, fails: true },
    { known: `met`, sent: 0, fails: false },
    { known: `declined`, sent: 0, fails: false },
])(`a refused apply: %o`, async ({ known, fresh, lenient, sent, fails }) => {
    let applied = 0;
    const press = applyNow(
        {
            current: () => (known === undefined ? undefined : { status: known }),
            apply: async () => {
                applied += 1;
                throw refused;
            },
            fresh: async () => {
                if (fresh instanceof Error) {
                    throw fresh;
                }
                return fresh === undefined ? undefined : { status: fresh };
            },
        },
        lenient,
    );
    expect(await press.catch((caught: unknown) => caught)).toBe(fails ? refused : undefined);
    expect(applied).toBe(sent);
});
