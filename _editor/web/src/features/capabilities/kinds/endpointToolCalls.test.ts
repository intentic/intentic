// What the endpoint card's tool-calling rows say for each state the daemon's checks can be in.
import type { ToolCallCheck } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { testsUnderWay, toolCallRows } from "./endpointToolCalls";

const rowsOf = (...ids: string[]): Model[] => ids.map((id) => ({ id, label: id }));

it(`reads each model's verdict, its reason, and what is under way, failures first`, () => {
    const checks: ToolCallCheck[] = [
        { model: `qwen3:32b`, verdict: `verified`, testedAt: 1 },
        { model: `gemma3:4b`, verdict: `failed`, reason: `answered in text without calling the tool: It is sunny.`, testedAt: 1 },
        { model: `llama3.2`, testing: `now` },
        { model: `phi4`, testing: `queued`, verdict: `verified`, testedAt: 1 },
        { model: `mistral`, reason: `HTTP 503: Loading model` },
    ];
    const rows = toolCallRows(rowsOf(`qwen3:32b`, `gemma3:4b`, `llama3.2`, `phi4`, `mistral`, `smollm`), checks);
    expect(rows.map((row) => [row.id, row.state, row.reason, row.tested])).toEqual([
        [`gemma3:4b`, `failed`, `answered in text without calling the tool: It is sunny.`, true],
        [`qwen3:32b`, `verified`, undefined, true],
        [`llama3.2`, `testing`, undefined, false],
        [`phi4`, `queued`, undefined, true],
        [`mistral`, `untested`, `HTTP 503: Loading model`, false],
        [`smollm`, `untested`, undefined, false],
    ]);
});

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
