#!/usr/bin/env node
// What agents' browser and computer-use calls did, off Claude Code transcripts (browser-corpus.ts reads them, kept
// separate so its test can import it): calls, failure rates and answer sizes per tool, and why the failures failed.
// pnpm --filter @intentic/sandbox bench:browser-corpus                       the sandbox's own transcripts
// pnpm --filter @intentic/sandbox bench:browser-corpus <root> --json         any ~/.claude/projects tree, as JSON
// pnpm --filter @intentic/sandbox bench:browser-corpus --replay [--all]      also send the failing (or every) recorded
//                                                                            input through today's router and schemas
// --failures <file> writes every failed call (tool, class, input, error) as JSONL, for reading one by one.

import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { errorMessage } from "@intentic/base/errors";
import { corpusStats, type Distribution, type RecordedCall, readCorpus } from "./browser-corpus.js";
import { classifyFailure } from "./browser-failures.js";
import { opt } from "../src/opt.js";
import { createReplayer, type ReplayOutcome, type ReplayResult } from "./browser-replay.js";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
    const at = args.indexOf(`--${name}`);
    return at === -1 ? undefined : args[at + 1];
};
const valued = new Set([flag("failures")]);
const corpus = args.find((arg) => !arg.startsWith("--") && !valued.has(arg)) ?? join(homedir(), ".claude", "projects");
const asJson = args.includes("--json");

let calls: RecordedCall[];
try {
    calls = readCorpus(corpus);
} catch (error) {
    process.stderr.write(`cannot read a corpus at ${corpus}: ${errorMessage(error)}\n`);
    process.exit(1);
}
if (calls.length === 0) {
    process.stderr.write(`no browser or computer-use calls found under ${corpus}\n`);
    process.exit(1);
}

const failuresFile = flag("failures");
if (failuresFile !== undefined) {
    const lines = calls
        .filter((call) => call.error !== undefined)
        .map((call) => JSON.stringify({ tool: `${call.server}.${call.tool}`, failure: classifyFailure(call.error ?? ""), at: call.at, input: call.input, error: call.error, file: call.file }));
    writeFileSync(failuresFile, `${lines.join("\n")}\n`);
}

// How many replayed calls ended each way.
type OutcomeCounts = Record<ReplayOutcome, number>;

interface ReplayTally {
    readonly replayed: number;
    readonly raw: OutcomeCounts;
    readonly routed: OutcomeCounts;
    // The most frequent reasons a routed call is still rejected, most first.
    readonly reasons: readonly (readonly [string, number])[];
}

const emptyTally = () => ({ accepted: 0, rejected: 0, "unknown-tool": 0, "not-replayed": 0 }) satisfies OutcomeCounts;

const replayAll = async (selected: readonly RecordedCall[]): Promise<ReplayTally> => {
    const replayer = await createReplayer();
    const results: ReplayResult[] = [];
    try {
        for (const call of selected) {
            results.push(await replayer.replay(call));
        }
    } finally {
        await replayer.close();
    }
    const raw = emptyTally();
    const routed = emptyTally();
    const reasons = new Map<string, number>();
    for (const result of results) {
        raw[result.raw.outcome] += 1;
        routed[result.routed.outcome] += 1;
        if (result.routed.reason !== undefined) {
            reasons.set(result.routed.reason, (reasons.get(result.routed.reason) ?? 0) + 1);
        }
    }
    return { replayed: results.length, raw, routed, reasons: [...reasons].toSorted((a, b) => b[1] - a[1]).slice(0, 12) };
};

const stats = corpusStats(calls);
const replay = args.includes("--replay") ? await replayAll(args.includes("--all") ? calls : calls.filter((call) => call.failed)) : undefined;

if (asJson) {
    process.stdout.write(`${JSON.stringify({ corpus, ...stats, ...opt("replay", replay) }, undefined, 2)}\n`);
    process.exit(0);
}

const pct = (share: number): string => `${(share * 100).toFixed(1)}%`;
const short = (value: number): string => (value >= 10_000 ? `${(value / 1000).toFixed(0)}k` : value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value));
const spread = (of: Distribution): string => `${short(of.p50)}/${short(of.p90)}/${short(of.max)}`;
const pad = (value: string | number, width: number): string => String(value).padEnd(width);

process.stdout.write(
    `corpus: ${stats.calls} calls in ${stats.sessions} transcripts, ${stats.from ?? "?"} → ${stats.to ?? "?"}\n  from ${corpus}\n` +
        `failed: ${stats.failed} (${pct(stats.failRate)})\n\n`,
);
process.stdout.write(`${pad("tool", 34)}${pad("calls", 7)}${pad("failed", 8)}${pad("rate", 7)}${pad("chars p50/p90/max", 20)}${pad("tokens p50/p90/max", 20)}images\n`);
for (const tool of stats.perTool) {
    process.stdout.write(
        `${pad(tool.tool, 34)}${pad(tool.calls, 7)}${pad(tool.failed, 8)}${pad(pct(tool.failRate), 7)}${pad(spread(tool.chars), 20)}${pad(spread(tool.tokens), 20)}${tool.images}\n`,
    );
}
process.stdout.write(`\nwhy they failed (${stats.failed} failures):\n`);
for (const entry of stats.classes) {
    const tools = stats.perTool
        .filter((tool) => (tool.classes[entry.failure] ?? 0) > 0)
        .map((tool) => `${tool.tool.replace(/^\w+\.browser_/, "")} ${tool.classes[entry.failure]}`)
        .join(", ");
    process.stdout.write(`  ${pad(entry.failure, 14)}${pad(entry.count, 5)}${pad(pct(entry.share), 8)}${entry.meaning}\n  ${" ".repeat(27)}${tools}\n`);
}
if (replay !== undefined) {
    const row = (tally: OutcomeCounts): string =>
        `accepted ${tally.accepted}, rejected ${tally.rejected}, unknown tool ${tally["unknown-tool"]}, not replayed ${tally["not-replayed"]}`;
    process.stdout.write(`\nreplay of ${replay.replayed} ${args.includes("--all") ? "recorded" : "failed"} calls against today's tools:\n`);
    process.stdout.write(`  schema alone      ${row(replay.raw)}\n  through router    ${row(replay.routed)}\n`);
    for (const [reason, count] of replay.reasons) {
        process.stdout.write(`    ${pad(count, 5)}${reason.replaceAll("\n", " ").slice(0, 150)}\n`);
    }
}
