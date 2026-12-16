import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Trial } from "./harbor-report.js";
import { report } from "./harbor-report.js";

// Receipts laid out as Harbor and FreeHand's adapter leave them: <job>/<trial>/result.json, and the runtime's session
// folder downloaded into <trial>/agent/harness/ (log/journal.jsonl, .state/meta.json, transcript.json).

let jobs: string;

const trial = async (job: string, name: string, result: Record<string, unknown>, journal?: readonly Record<string, unknown>[]): Promise<void> => {
    const dir = join(jobs, job, name);
    await mkdir(join(dir, "agent", "harness", "log"), { recursive: true });
    await writeFile(join(dir, "result.json"), JSON.stringify(result));
    if (journal !== undefined) {
        // As the runtime writes it: json.dumps, one record a line.
        await writeFile(join(dir, "agent", "harness", "log", "journal.jsonl"), journal.map((record) => `${JSON.stringify(record).replaceAll('":', '": ').replaceAll(',"', ', "')}\n`).join(""));
    }
};

// What the arm leaves in agent_result: FreeHand's meta.json spread into metadata (cost_usd at its flat prices), the
// tokens Harbor's way (input counts cache reads and writes), and the cost at list price.
const freehandResult = (task: string, extra: Record<string, unknown>, metadata: Record<string, unknown> = {}) => ({
    task_name: `terminal-bench/${task}`,
    agent_execution: { started_at: "2026-12-07T10:00:00Z", finished_at: "2026-12-07T10:04:00Z" },
    agent_result: {
        cost_usd: 2.02,
        n_input_tokens: 1_000_000,
        n_cache_tokens: 600_000,
        n_output_tokens: 10_000,
        metadata: { harness: "freehand", version: "0.1.3", status: "done", cost_usd: 4.2, cache_write_tokens: 100_000, transcript_edits: 1, agent_wall_ms: 90_000, ...metadata },
    },
    ...extra,
});

beforeAll(async () => {
    jobs = await mkdtemp(join(tmpdir(), "harbor-report-"));
    await trial("p-freehand", "hello-world__a", freehandResult("hello-world", { verifier_result: { rewards: { reward: 1 } } }), [
        { ts: 1, turn: 1, kind: "model_call", input_tokens: 10 },
        { ts: 2, turn: 2, kind: "transcript_edit", when: "before the call", items_before: 12, items_after: 5 },
        // A command that merely names the record's kind: its text is a field's, escaped, and is not an edit.
        { ts: 3, turn: 2, kind: "tool_call", tool: "bash", args: JSON.stringify({ command: `grep '"kind": "transcript_edit"' log/journal.jsonl` }) },
        { ts: 4, turn: 3, kind: "transcript_edit", when: "between turns", items_before: 9, items_after: 7 },
    ]);
    // Stopped at the limit with its session not collected: the edits come from meta.json, and the cost holds.
    await trial(
        "p-freehand",
        "chess-mate__b",
        freehandResult("chess-mate", { verifier_result: { rewards: { reward: 0.5 } }, exception_info: { exception_type: "AgentTimeoutError" } }, { stopped_at_limit: true, transcript_edits: 3 }),
    );
    await trial("p-freehand", "fix-git__c", freehandResult("fix-git", { verifier_result: { rewards: { reward: 0 } } }, { transcript_edits: 0 }), [
        { ts: 1, turn: 1, kind: "refusal", details: { category: "cyber" }, discarded_blocks: 1 },
    ]);
    await trial("p-intentic", "hello-world__d", {
        task_name: "terminal-bench/hello-world",
        verifier_result: { rewards: { reward: 1 } },
        agent_result: { cost_usd: 1, n_input_tokens: 100, n_cache_tokens: 0, n_output_tokens: 10, metadata: { compactions: 0, bridge_calls: 5, conversations: 1, fell_back_to: [] } },
    });
});

describe("report on two runs of one arm", () => {
    it("reads arm@prefix as that run alone, beside the arm across the prefixes", async () => {
        const intentic = (task: string, reward: number, cost: number) => ({
            task_name: `terminal-bench/${task}`,
            verifier_result: { rewards: { reward } },
            agent_result: { cost_usd: cost, n_input_tokens: 100, n_cache_tokens: 0, n_output_tokens: 10, metadata: { compactions: 0, bridge_calls: 1, conversations: 1 } },
        });
        await trial("q-full-intentic", "fix-git__a", intentic("fix-git", 1, 2));
        await trial("q-lean-intentic", "fix-git__b", intentic("fix-git", 0, 1));
        // A task run again in a batch of its own reads as the same run.
        await trial("q-lean-retry-intentic", "qemu-startup__c", intentic("qemu-startup", 1, 0.5));
        const table = (await report(jobs, ["p"], ["intentic", "intentic@q-full", "intentic@q-lean+q-lean-retry"])).split("\n");
        expect(table[0]).toBe("| task | intentic | intentic@q-full | intentic@q-lean+q-lean-retry |");
        expect(table).toContain("| fix-git |  | pass $2.00 | fail $1.00 |");
        expect(table).toContain("| qemu-startup |  |  | pass $0.50 |");
        expect(table).toContain("| **solved (reward ≥ 0.95)** | 1/1 | 1/1 | 1/2 |");
        const trials: Trial[] = JSON.parse(await readFile(join(jobs, "p-report.json"), "utf8"));
        expect(trials.filter((one) => one.task === "fix-git").map((one) => one.arm)).toEqual(["intentic@q-full", "intentic@q-lean+q-lean-retry"]);
    });
});

describe("report on Harbor's own Claude Code", () => {
    it("files a run the CLI woke again at its last result, the session's running total", async () => {
        // As crack-7z-hash's run left it (2026-12-15): Harbor took the first of three results, $0.40 of $0.79.
        await trial("r-claude-code", "crack-7z-hash__a", {
            task_name: "terminal-bench/crack-7z-hash",
            verifier_result: { rewards: { reward: 1 } },
            agent_result: { cost_usd: 0.4, n_input_tokens: 100, n_cache_tokens: 0, n_output_tokens: 10, metadata: null },
        });
        const stream = [
            { type: "system", subtype: "init" },
            { type: "result", subtype: "success", total_cost_usd: 0.4 },
            { type: "assistant", message: { content: [{ type: "text", text: 'a "result" with total_cost_usd: 9 in prose' }] } },
            { type: "result", subtype: "success", total_cost_usd: 0.61 },
            { type: "result", subtype: "success", total_cost_usd: 0.79 },
        ];
        await writeFile(join(jobs, "r-claude-code", "crack-7z-hash__a", "agent", "claude-code.txt"), stream.map((event) => `${JSON.stringify(event)}\n`).join(""));
        await trial("r-claude-code", "fix-git__b", {
            task_name: "terminal-bench/fix-git",
            verifier_result: { rewards: { reward: 1 } },
            agent_result: { cost_usd: 0.15, n_input_tokens: 100, n_cache_tokens: 0, n_output_tokens: 10, metadata: null },
        });
        const table = (await report(jobs, ["r"], ["claude-code"])).split("\n");
        expect(table).toContain("| crack-7z-hash | pass $0.79 |");
        expect(table).toContain("| fix-git | pass $0.15 |");
    });
});

afterAll(async () => {
    await rm(jobs, { recursive: true, force: true });
});

describe("report on FreeHand's receipts", () => {
    it("reads each trial's reward, time, tokens, cost, limit and transcript edits", async () => {
        await report(jobs, ["p"], ["intentic", "freehand"]);
        const trials: Trial[] = JSON.parse(await readFile(join(jobs, "p-report.json"), "utf8"));
        const freehand = new Map(trials.filter((one) => one.arm === "freehand").map((one) => [one.task, one]));
        expect(freehand.get("hello-world")).toMatchObject({
            reward: 1,
            stoppedAtLimit: false,
            agentMinutes: 1.5,
            inputTokens: 1_000_000,
            outputTokens: 10_000,
            costUsd: 2.02,
            // 300K uncached + 5 x 10K output + a tenth of 600K read + 1.25 x 100K written.
            weightedTokens: 535_000,
            transcriptEdits: 2,
            heldByFlag: false,
        });
        expect(freehand.get("chess-mate")).toMatchObject({ reward: 0.5, stoppedAtLimit: true, costUsd: 2.02, transcriptEdits: 3 });
        expect(freehand.get("fix-git")).toMatchObject({ reward: 0, transcriptEdits: 0, heldByFlag: true });
        const intentic = trials.find((one) => one.arm === "intentic");
        expect(intentic).toMatchObject({ compactions: 0, bridgeCalls: 5 });
        expect(intentic).not.toHaveProperty("transcriptEdits");
    });

    it("shows the edits as FreeHand's compactions and no bridged commands for it", async () => {
        const table = (await report(jobs, ["p"], ["intentic", "freehand"])).split("\n");
        expect(table).toContain("| **compactions (FreeHand: its own transcript edits)** | 0 | 5 transcript edits |");
        expect(table).toContain("| **bridged commands** | 5 | - |");
        expect(table).toContain("| **stopped at the limit** | 0 | 1 |");
        expect(table).toContain("| **safety stops: fell back / held** | 0 / 0 | 0 / 1 |");
        expect(table).toContain("| chess-mate |  | 0.50 (at the limit) 1.5 min $2.02 |");
    });
});
