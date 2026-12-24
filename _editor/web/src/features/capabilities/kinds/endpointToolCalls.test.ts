// What the endpoint card's tool-calling rows say for each state the daemon's checks can be in.

import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { testsUnderWay, toolCallRows } from "./endpointToolCalls";

it(`takes the catalog row's own verdict where the checks have not caught up, and leaves helper-only rows untested`, () => {
    const models: Model[] = [
        { id: `weak`, label: `Weak`, toolCalls: `failed` },
        { id: `tiny`, label: `Tiny`, helperOnly: `no-tool-calls` },
    ];
    expect(toolCallRows(models, []).map((row) => [row.id, row.state, row.tested])).toEqual([
        [`weak`, `failed`, true],
        [`tiny`, `helper`, false],
    ]);
});

it(`polls only while a test is running or queued`, () => {
    expect(testsUnderWay(undefined)).toBe(false);
    expect(testsUnderWay([{ model: `a`, verdict: `verified`, testedAt: 1 }])).toBe(false);
    expect(testsUnderWay([{ model: `a`, testing: `queued` }])).toBe(true);
});
