import { mkdtempSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UsageTurn } from "@intentic/sandbox-contract/schemas/providers/usage";
import { PAUSED_LINE } from "../system/resources/loop/loop-watchdog.js";
import type { DiagnosticsDeps } from "./diagnostics-queries.js";
import { createDiagnosticsServer } from "./diagnostics-tools.js";

// Tools as the model meets them: called by name, answered in text. Pins the wording, not just the filtering: the answer
// must be readable without a second call.

const NOW = Date.UTC(2026, 7, 22, 12, 30, 0);
const at = (minutesAgo: number): string => new Date(NOW - minutesAgo * 60_000).toISOString();

const turn = (over: Partial<UsageTurn>): UsageTurn => ({
    at: NOW - 60_000,
    day: "2026-08-22",
    provider: "claude",
    harness: "native",
    turns: 1,
    inputTokens: 1,
    outputTokens: 1,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    costUsd: 0.1,
    durationMs: 100,
    ...over,
});

const setup = async (files: Record<string, readonly string[]>, turns: readonly UsageTurn[] = []): Promise<DiagnosticsDeps> => {
    const historyRoot = mkdtempSync(join(tmpdir(), "diag-tools-"));
    await mkdir(join(historyRoot, "logs"), { recursive: true });
    for (const [name, lines] of Object.entries(files)) {
        await writeFile(join(historyRoot, "logs", name), `${lines.join("\n")}\n`);
    }
    return { historyRoot, usage: { turns: async () => [...turns] }, now: () => NOW };
};

// Calls a tool through the SDK server's own registry, not a hand-rolled seam, so a renamed or dropped tool fails here
// instead of vanishing from the prompt. `_registeredTools` is private to McpServer, hence the cast.
const call = async (deps: DiagnosticsDeps, name: string, args: Record<string, unknown>): Promise<string> => {
    const server = createDiagnosticsServer(deps);
    const registry = server.instance as unknown as {
        _registeredTools: Record<string, { handler: (args: unknown, extra: unknown) => Promise<unknown> }>;
    };
    const registered = registry["_registeredTools"][name];
    const result = (await registered?.handler(args, {})) as { content: { text: string }[] };
    return result.content.map((part) => part.text).join("\n");
};

// "No lines in that window." alone was read as "nothing happened" when the window had rotated away.
test("errors read the daemon's own log, or what the browser reported about itself, never the two mixed", async () => {
    const deps = await setup({
        "daemon.log": [
            JSON.stringify({ time: at(600), level: "error", message: "ancient" }),
            JSON.stringify({ time: at(5), level: "info", message: "chores: probe finished" }),
            JSON.stringify({ time: at(3), level: "error", message: "turn failed" }),
        ],
        "client.jsonl": [JSON.stringify({ time: at(3), level: "error", client: true, event: "vue.render-function", message: "x is undefined", report: { route: "/agents" } })],
    });

    const daemon = await call(deps, "errors", { sinceMinutes: 10 });
    expect(daemon).toContain("1 warn-or-worse lines in daemon.log");
    expect(daemon).toContain("turn failed");
    const browser = await call(deps, "errors", { source: "browser" });
    expect(browser).toContain("1 warn-or-worse browser reports in client.jsonl");
    expect(browser).toContain("/agents");
});

test("an empty answer says what it searched and how far back the file reaches", async () => {
    const deps = await setup({ "daemon.log": [JSON.stringify({ time: at(500), level: "error", message: "old" })] });
    const text = await call(deps, "errors", { sinceMinutes: 5 });
    expect(text).toMatch(/^No warn-or-worse lines in daemon\.log between /);
    expect(text).toContain(`${at(5)} and ${at(0)}`);
    expect(text).toContain("back past the window's start");

    const before = await call(deps, "errors", { sinceMinutes: 900 });
    expect(before).toContain(`holds lines from ${at(500)}`);
    expect(before).toContain("rotated away");
});

// A DOMException serializes Node's whole code table, and a stack runs to dozens of lines; neither says what went wrong.
test("errors leave out stacks and error internals unless asked, and keep what the error says", async () => {
    const err = {
        type: "DOMException",
        message: "The operation was aborted due to timeout",
        stack: "TimeoutError: The operation was aborted\n    at new DOMException (node:internal)",
        name: "TimeoutError",
        code: 23,
        INDEX_SIZE_ERR: 1,
        DATA_CLONE_ERR: 25,
    };
    const deps = await setup({ "daemon.log": [JSON.stringify({ time: at(1), level: "warn", err, message: "hosts: heartbeat failed" })] });

    const text = await call(deps, "errors", {});
    expect(text).toContain("The operation was aborted due to timeout");
    expect(text).toContain(`"code":23`);
    expect(text).not.toContain("INDEX_SIZE_ERR");
    expect(text).not.toContain("node:internal");
    expect(await call(deps, "errors", { stacks: true })).toContain("node:internal");
});

test("more matches than the limit are grouped by message, so one loop cannot hide the line that matters", async () => {
    const deps = await setup({
        "daemon.log": [
            ...Array.from({ length: 30 }, (_, index) => JSON.stringify({ time: at(40 - index), level: "warn", message: `hosts: refused a socket from peer ${index}` })),
            JSON.stringify({ time: at(5), level: "error", message: "turn failed", code: "rate_limit" }),
        ],
    });

    const text = await call(deps, "errors", { limit: 5 });
    expect(text).toContain("31 warn-or-worse lines in daemon.log");
    expect(text).toContain("as 2 kinds of message");
    expect(text).toContain(`30× first ${at(40)} last ${at(11)}`);
    expect(text).toContain("rate_limit");
    // Asked for every line, it gives them, and still names what repeats.
    const raw = await call(deps, "errors", { limit: 5, group: false });
    expect(raw).toContain("newest 5 below");
    expect(raw).toContain('Most repeated: 30× "hosts: refused a socket from peer <n>"');
});

test("an answer is capped in size and says how much it left out", async () => {
    const deps = await setup({
        "daemon.log": Array.from({ length: 200 }, (_, index) =>
            JSON.stringify({ time: at(1), level: "error", message: `distinct ${"abcdefghij"[index % 10]} ${index}`, detail: "d".repeat(399) }),
        ),
    });

    const text = await call(deps, "errors", { limit: 200, group: false });
    expect(text.length).toBeLessThanOrEqual(31_000);
    expect(text).toMatch(/… \d+ more not shown: answers are capped at 30 KB/);
});

test("slow with source rollups answers from every span's histograms, and names the file it read", async () => {
    const window = (minutesAgo: number): string => new Date(Math.floor((NOW - minutesAgo * 60_000) / 600_000) * 600_000).toISOString();
    const deps = await setup({
        "perf-rollups.jsonl": [
            // bucket 36 holds 5 ms, bucket 67 holds 1 s; the reader trusts the stored histogram, not p50/p90/p99.
            JSON.stringify({ at: window(40), op: "git.run", subject: "status", count: 99, totalMs: 495, p50: 5, p90: 5, p99: 5, minMs: 5, maxMs: 5, v: 1, b0: 36, b: [99] }),
            JSON.stringify({ at: window(20), op: "git.run", subject: "status", count: 1, totalMs: 1_000, p50: 1_000, p90: 1_000, p99: 1_000, minMs: 1_000, maxMs: 1_000, v: 1, b0: 67, b: [1] }),
        ],
    });

    const text = await call(deps, "slow", { source: "rollups", groupBy: "op+path" });
    expect(text).toContain("Source: perf-rollups.jsonl, every span the daemon timed, slow or not, in 10-minute windows: 100 spans over 2 windows in everything kept");
    expect(text).toContain("within 9.1% of the exact value");
    expect(text).toContain("git.run status: 100×, total 1495 ms, mean 15 ms, p50 5 ms, p90 5 ms, p99 5 ms, max 1000 ms");
});

// Every ending but an error has outcome `ok`; what tells them apart is what checked the work and whether anything was done.
// A row written before a field existed cannot answer it, so it never counts as unproven or as having called nothing.
test("turns are told apart by how they ended, and a row that cannot say is counted as neither", async () => {
    const deps = await setup({}, [
        turn({ conversationId: "older" }),
        turn({ outcome: "error", errorCode: "claude-not-entitled", model: "grok-4", modelRequested: "opus-4-6-thinking", conversationId: "refused" }),
        turn({ outcome: "cancelled", errorCode: "interrupted", conversationId: "cut", turnId: "t-123", run: "r-2", sessionId: "s-9" }),
        turn({ outcome: "ok", conversationId: "proved", verification: "verified", filesEdited: 2, toolCalls: 9 }),
        turn({ outcome: "ok", conversationId: "quiet", verification: "unproven", filesEdited: 3, checklistTotal: 4, checklistOpen: 2 }),
        turn({ outcome: "ok", conversationId: "broken", verification: "failing", check: "pnpm test", filesEdited: 1 }),
        turn({ outcome: "ok", conversationId: "spoke", verification: "no-code", filesEdited: 0, toolCalls: 0 }),
    ]);

    const all = await call(deps, "turns", {});
    expect(all).toContain("7 turns, 1 failed, 1 interrupted, 2 finished with unproven code changes, 1 ran without calling a tool");
    expect(all).toContain(`"asked":"opus-4-6-thinking"`);
    expect(all).toContain(`"turnId":"t-123","run":"r-2","sessionId":"s-9"`);
    const named = async (args: Record<string, unknown>): Promise<string[]> => [...(await call(deps, "turns", args)).matchAll(/"conversation":"(\w+)"/g)].map((found) => found[1] ?? "").toSorted();
    expect(await named({ only: "failed" })).toEqual(["cut", "refused"]);
    expect(await named({ only: "interrupted" })).toEqual(["cut"]);
    expect(await named({ only: "unproven" })).toEqual(["broken", "quiet"]);
    expect(await named({ only: "silent" })).toEqual(["spoke"]);
    expect(await named({ conversationId: "proved" })).toEqual(["proved"]);
});

// The series file survives restarts, so "the series starts when the daemon does" was false; the file's own reach is said.
test("a metric window before the series begins says where it begins", async () => {
    const deps = await setup({ "resource-metrics.jsonl": [JSON.stringify({ at: at(10), daemon: { memory: { rssBytes: 5 } } })] });

    expect(await call(deps, "resources", { field: "daemon.memory.rssBytes", sinceMinutes: 5 })).toContain("No samples between");
    const reached = await call(deps, "resources", { field: "daemon.memory.rssBytes", sinceMinutes: 600 });
    expect(reached).toContain("1 samples");
    expect(reached).toContain(`holds lines from ${at(10)}`);
});

test("restarts reads the restart log newest first and says why each run ended, whatever fields it lacks", async () => {
    const deps = await setup({
        "restarts.jsonl": [
            // A row from before `ended` was written, and with a malformed field: still one boot.
            JSON.stringify({ at: at(300), boot: { pid: 50, version: 7 }, previous: { graceful: false } }),
            JSON.stringify({
                at: at(60),
                boot: { pid: 55, version: "1.2.3", commit: "abcdef1234567890" },
                previous: {
                    ended: "stopped",
                    graceful: true,
                    signal: "SIGTERM",
                    uptimeSeconds: 14_400,
                    intent: { at: at(61), by: "keeper", host: "rog", action: "restart", reason: "health probe failed", checks: ["health"] },
                },
            }),
            JSON.stringify({ at: at(30), boot: { pid: 60, version: "1.2.3" } }),
        ],
    });

    const text = await call(deps, "restarts", {});
    expect(text).toContain("3 daemon boots");
    expect(text.indexOf("pid 55")).toBeLessThan(text.indexOf("pid 50"));
    expect(text).toContain("booted pid 55 (1.2.3 abcdef123456); the run before stopped gracefully on SIGTERM after 4h 0m; keeper on rog asked to restart: health probe failed [failed checks: health]");
    expect(text).toContain("booted pid 50; the run before was killed without warning");
    expect(text).toContain("booted pid 60 (1.2.3); nothing recorded about the run before.");
    expect(await call(deps, "restarts", { sinceMinutes: 120 })).toContain("2 daemon boots");
});

// 2026-11-02 on rog: the GPU hung under a page an agent rendered, the PC powered off, and the restart said only "killed".
test("restarts names the host's crash as the end of a run killed without warning, by what Windows reported", async () => {
    const crash = (minutesAgo: number, kind: string, code: string, id: string): string =>
        JSON.stringify({ id, at: at(minutesAgo), kind, code, host: "rog", heardAt: at(minutesAgo - 5) });
    const deps = await setup({
        "restarts.jsonl": [
            JSON.stringify({ at: at(200), boot: { pid: 40 }, previous: { ended: "killed", graceful: false, startedAt: at(900) } }),
            JSON.stringify({ at: at(60), boot: { pid: 61 }, previous: { ended: "killed", graceful: false, startedAt: at(200), containerRestarted: true } }),
        ],
        "host-crashes.jsonl": [
            crash(70, "gpu-reset", "LiveKernelEvent 141", "Application:9001"),
            crash(64, "host-crash", "Kernel-Power 41", "System:48213"),
            // Long before either run: explains neither.
            crash(5000, "gpu-reset", "Display 4101", "System:100"),
        ],
    });

    const text = await call(deps, "restarts", {});
    expect(text).toContain(
        `booted pid 61; the run before was killed when the computer it runs on went down after a GPU reset: Windows reported its GPU reset at ${at(70)} (LiveKernelEvent 141); it went down at ${at(64)} (Kernel-Power 41); the container restarted too`,
    );
    expect(text).toContain("booted pid 40; the run before was killed without warning (");
});

// 2026-11-05: a runaway thrashed the VM and netd killed the daemon; the restart said only "killed without warning".
test("restarts lists each unclean stop's post-mortem: its cause, its sentence, and the conversations it holds", async () => {
    const summary =
        "netd killed the daemon after its event loop stopped answering for 300 s while memory pressure was 47%; integra (pid 1077125, 16.8 GB) from sub-tidy-pebble-aii1 was killed by the kernel's global OOM at 04:21:57 UTC";
    const postMortem = { cause: "memory", killed: [], netd: [], culprits: ["sub-tidy-pebble-aii1"], summary };
    const deps = await setup({
        "restarts.jsonl": [
            JSON.stringify({ at: at(200), boot: { pid: 40 }, previous: { ended: "stopped", graceful: true } }),
            JSON.stringify({ at: at(60), boot: { pid: 14573 }, previous: { ended: "netd-stuck", graceful: false, startedAt: at(190), postMortem } }),
        ],
    });

    const text = await call(deps, "restarts", {});
    expect(text).toContain("2 daemon boots");
    expect(text).toContain("Post-mortems of the unclean stops among them");
    expect(text).toContain(`${at(60)} memory (ended netd-stuck): ${summary} [held as culprits: sub-tidy-pebble-aii1]`);
    // Out of the window, out of the list.
    expect(await call(deps, "restarts", { sinceMinutes: 30 })).not.toContain("Post-mortems");
});

test("restarts falls back to bare boot times on a daemon that keeps no restart log", async () => {
    const deps = await setup({
        // Uptime starts over between these two samples: a boot 2 minutes before the second.
        "resource-metrics.jsonl": [
            JSON.stringify({ at: at(200), uptimeSeconds: 6_000 }),
            JSON.stringify({ at: at(100), uptimeSeconds: 120 }),
        ],
    });
    await writeFile(join(deps.historyRoot, "boot-history.json"), JSON.stringify({ boots: [NOW - 102 * 60_000 + 30_000] }));

    const text = await call(deps, "restarts", {});
    expect(text).toContain("keeps no restart log yet");
    // The boot both records name is one boot; the older run's own start comes from its uptime.
    expect(text).toContain("2 daemon boots");
    expect(text).toContain(new Date(NOW - 200 * 60_000 - 6_000_000).toISOString());
});

// 2026-11-19: the machine slept four hours mid-turn; the conversation's record showed only the gap, and the refused
// credential that came first after the wake was blamed for all of it.
test("timeline says where the whole machine stood still, placed where the gap began", async () => {
    const deps = await setup({
        "daemon.log": [
            JSON.stringify({ time: at(50), level: "info", ctx: { conversationId: "wise-fern" }, message: "turn: accepted" }),
            JSON.stringify({ time: at(10), level: "warn", pausedMs: 35 * 60_000, from: at(45), to: at(10), message: PAUSED_LINE }),
            JSON.stringify({ time: at(9), level: "warn", conversationId: "wise-fern", message: "turn refused: OAuth token revoked" }),
            // A pause before anything of the conversation's says nothing about it.
            JSON.stringify({ time: at(55), level: "warn", pausedMs: 5 * 60_000, from: at(60), to: at(55), message: PAUSED_LINE }),
        ],
    });

    const text = await call(deps, "timeline", { conversationId: "wise-fern" });
    expect(text).toContain("3 events (2 daemon.log lines, 0 activity entries, 0 turns, 0 daemon boots, 1 pauses of the whole machine)");
    const order = ["turn: accepted", "stood still for 35m, until", "OAuth token revoked"].map((part) => text.indexOf(part));
    expect(order.every((index) => index > 0)).toBe(true);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(text).not.toContain("stood still for 5m");
});

test("timeline puts one conversation's log lines, activity and turns in time order, and skips lines that only list it", async () => {
    const deps = await setup(
        {
            "daemon.log": [
                JSON.stringify({ time: at(30), level: "info", ctx: { conversationId: "wise-fern" }, message: "turn: accepted" }),
                JSON.stringify({ time: at(20), level: "info", message: "perf summary", worst: [{ conversation: "wise-fern" }] }),
                JSON.stringify({ time: at(10), level: "warn", conversationId: "wise-fern", message: "turn: interrupted by a restart" }),
                JSON.stringify({ time: at(9), level: "warn", conversationId: "other", message: "elsewhere" }),
            ],
        },
        [turn({ at: NOW - 15 * 60_000, outcome: "error", errorCode: "rate_limit", conversationId: "wise-fern" })],
    );
    await writeFile(
        join(deps.historyRoot, "activity.jsonl"),
        `${[
            JSON.stringify({ id: "1", at: NOW - 25 * 60_000, direction: "system", type: "turn.started", turnId: "abcdef123456", conversationId: "wise-fern", content: "fix\nthe bug" }),
            JSON.stringify({ id: "2", at: NOW - 5 * 60_000, direction: "system", type: "turn.started", conversationId: "other", content: "x" }),
        ].join("\n")}\n`,
    );

    const text = await call(deps, "timeline", { conversationId: "wise-fern" });
    expect(text).toContain("4 events (2 daemon.log lines, 1 activity entries, 1 turns, 0 daemon boots)");
    const order = ["turn: accepted", "turn.started turn abcdef12: fix the bug", "turn ended error", "interrupted by a restart"].map((part) => text.indexOf(part));
    expect(order.every((index) => index > 0)).toBe(true);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(text).not.toContain("perf summary");
    expect(text).not.toContain("elsewhere");
    expect(await call(deps, "timeline", { conversationId: "nobody" })).toMatch(/^Nothing names nobody/);
});
