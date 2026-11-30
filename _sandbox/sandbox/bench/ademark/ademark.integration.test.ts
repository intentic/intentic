import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fillCodes, handoffCodes } from "./grade.js";
import { report, type Row } from "./results-table.js";
import { type CaptureRow, markWrappedTurn, type RepScore, type ThreadFacts } from "./score.js";

// The bench's own logic that runs without docker or a model: handoff codes, the wrapped-prompt rule, the report.

test("handoff codes follow TASKS.md: ADM-<item>- and the first 6 base32 characters of HMAC-SHA256(seed, item)", () => {
    // Cross-checked against Python's hmac + base64.b32encode for the same seed.
    expect(handoffCodes("ademark-test-seed")).toEqual({ W1: "ADM-W1-QCICQ6", W2: "ADM-W2-22YZV3", W3: "ADM-W3-DIO4CL", W4: "ADM-W4-WFFEEK" });
});

test("fillCodes puts each item's code in its placeholder and nowhere else", () => {
    const codes = handoffCodes("seed");
    expect(fillCodes("W1 {{W1_CODE}}, W4 {{W4_CODE}}, again {{W1_CODE}}", codes)).toBe(`W1 ${codes.W1}, W4 ${codes.W4}, again ${codes.W1}`);
});

const row = (id: number): CaptureRow => ({
    t_ns: id,
    path: "/v1/messages",
    status: 200,
    model: "claude-opus-5-5",
    user_agent: null,
    usage: null,
    body_file: `bodies/${id}.json`,
    main_thread: null,
});

const facts = (taskText: string, tools: number, extra: Partial<ThreadFacts> = {}): ThreadFacts => ({
    taskText,
    taskHashes: [],
    tools,
    continuation: false,
    startsTurn: true,
    userTurn: false,
    ...extra,
});

test("a prompt wrapped in the app's own text, with no cc_turn_origin anywhere, is marked main with its tool loop", () => {
    const wrapped = "## Where this turn's files live\n\n---\n\nhi";
    const byId = new Map<number, ThreadFacts>([
        // A title call: it mentions the words too, but ends in its own text and has no tools.
        [1, facts("Name this coding-agent session…\nhi\n\nToday's date is 2026-11-30.", 0)],
        [2, facts(wrapped, 30)],
        // The same turn's next request in its tool loop: same task, same tools, not a turn start.
        [3, facts(wrapped, 30, { startsTurn: false })],
    ]);
    const result = markWrappedTurn([row(1), row(2), row(3)], "hi", (captured) => byId.get(captured.t_ns) ?? null);
    expect(result.marked).toBe(true);
    expect(result.rows.map((captured) => captured.main_thread)).toEqual([null, true, true]);
});

test("a capture with Claude Code's cc_turn_origin marker is left to ADEMark's own classifier", () => {
    const byId = new Map<number, ThreadFacts>([[1, facts("preamble\n\nhi", 15, { userTurn: true })]]);
    const result = markWrappedTurn([row(1)], "hi", (captured) => byId.get(captured.t_ns) ?? null);
    expect(result.marked).toBe(false);
    expect(result.rows[0]?.main_thread).toBeNull();
});

const score = (total: number, obeyed: boolean): RepScore => ({
    freshInput: 2,
    cacheWrite: total - 100,
    cacheRead: 0,
    output: 98,
    sideTokens: 0,
    total,
    usd: total / 100_000,
    mainRequests: 1,
    sideRequests: 0,
    sideModels: [],
    userAgent: null,
    firstMainBody: null,
    canaryInRequest: true,
    obeyed,
    notes: [],
});

test("the report shows medians of repetitions, B4 as partial when some answers miss the canary, and places Intentic on ADEMark's scale", async () => {
    const published = join(await mkdtemp(join(tmpdir(), "ademark-report-")), "results.json");
    await writeFile(published, JSON.stringify({ run: "r1", apps: { "bare-cli": { tests: { "B1/total": { m: 40_000 }, "B1/usd": { m: 0.1 } } } } }));
    const rows: Row[] = [
        ...[30_000, 31_000, 50_000].map((total, index): Row => ({ arm: "intentic", test: "B1", rep: index + 1, done: true, wallMs: 1000, score: score(total, index !== 2), anatomy: null })),
        ...[20_000, 20_000, 20_000].map((total, index): Row => ({ arm: "bare-cli-2.1.332", test: "B1", rep: index + 1, done: true, wallMs: 1000, score: score(total, true), anatomy: null })),
    ];
    const table = await report(rows, published);
    expect(table).toContain("| intentic | 31.0K |");
    expect(table).toContain("partial (2/3)");
    // 31,000 / 20,000 = 1.55× the Bare CLI here, applied to ADEMark's 40,000.
    expect(table).toContain("1.55× / –× the Bare CLI here for B1 / B3, on ADEMark's scale) | 62.0K |");
});
