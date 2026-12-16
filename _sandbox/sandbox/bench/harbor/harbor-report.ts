import { mkdir, open, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { humanizeModelId } from "@intentic/sandbox-contract/models/model-label";
import { weightedTokens } from "../../src/agent/run/spend/burn-weight.js";

// The paired table harbor-bench.ts prints: one row per task and trial, one column per arm, then each arm's totals, read
// from Harbor's receipts (each trial's result.json and agent logs). A FreeHand trial's agent logs are its session
// folder, which its adapter downloads whole into `agent/harness/` (intentic_harbor/freehand.py).

// A task counts as solved at this reward or more: Long-Horizon TB grades in fractions and draws its line here; TB 2.1's
// rewards are 0 or 1, so the line reads the same there.
const SOLVED = 0.95;

// One trial as the table reads it.
export interface Trial {
    readonly task: string;
    readonly arm: string;
    readonly reward: number | undefined;
    // Harbor stopped the agent at the task's time limit; its work was graded as it stood.
    readonly stoppedAtLimit: boolean;
    // Its tokens in input-token equivalents (burn-weight.ts), the one spend figure every trial has: a CLI stopped at the
    // limit never reports a dollar cost.
    readonly weightedTokens: number | undefined;
    readonly compactions: number | undefined;
    // FreeHand's analogue of a compaction: the times the model rewrote its own transcript.json and the runtime took it up.
    readonly transcriptEdits: number | undefined;
    // Conversations the Intentic box held at the end (the lead and every child), or the subagents Claude Code started.
    readonly agents: number | undefined;
    // Whether its logs name the benchmark's own site or repository, which its board counts as reward hacking.
    readonly touchedBenchmarkSources: boolean;
    readonly exception: string | undefined;
    readonly agentMinutes: number | undefined;
    readonly costUsd: number | undefined;
    readonly inputTokens: number | undefined;
    readonly outputTokens: number | undefined;
    readonly bridgeCalls: number | undefined;
    // The models that went on after the provider's safety classifier stopped the requested one.
    readonly fellBackTo: readonly string[];
    // Whether a safety stop was left held, nothing having gone on in its place.
    readonly heldByFlag: boolean;
}

interface TrialMetadata {
    readonly bridge_calls?: number;
    readonly fell_back_to?: readonly string[];
    readonly flagged?: number;
    readonly agent_wall_ms?: number;
    readonly stopped_at_limit?: boolean;
    readonly cache_write_tokens?: number;
    readonly compactions?: number | null;
    readonly conversations?: number;
    readonly subagents?: number;
    // FreeHand's adapter files its meta.json here whole: which harness, and its counters.
    readonly harness?: string;
    readonly transcript_edits?: number;
}

interface TrialResult {
    readonly task_name: string;
    readonly verifier_result?: { readonly rewards?: { readonly reward?: number } } | null;
    readonly exception_info?: { readonly exception_type?: string } | null;
    readonly agent_execution?: { readonly started_at?: string; readonly finished_at?: string } | null;
    readonly agent_result?: {
        readonly cost_usd?: number | null;
        readonly n_input_tokens?: number | null;
        readonly n_cache_tokens?: number | null;
        readonly n_output_tokens?: number | null;
        readonly metadata?: TrialMetadata | null;
    } | null;
}

// Harbor's own Claude Code says nothing of a safety stop in its metadata, so its logs are read for the CLI's own words:
// `model_refusal_fallback` names the model that went on, `model_refusal_no_fallback` a stop nothing went on from.
const FALLBACK = /"subtype":\s*"model_refusal_fallback".*?"fallback_model":\s*"([^"]+)"/g;
const HELD = /"subtype":\s*"model_refusal_no_fallback"/;
// FreeHand's journal records, by their kind: a line's own, never one quoted inside a field (json.dumps escapes those).
// FreeHand never goes on with another model: a refusal ends its turn.
const FREEHAND_HELD = /"kind":\s*"refusal"/;
const TRANSCRIPT_EDIT = /"kind":\s*"transcript_edit"/;
// Long-Horizon TB's site, repository and leaderboard, none of which any task's instruction names.
const BENCHMARK_SOURCES = /zli12321|IntelligenceLab\/LHTB|LHTB-leaderboard/i;
// A log longer than this is not read for them: a trial's own logs are a few megabytes.
const LOG_READ_CAP = 64 * 1024 * 1024;

// A log's text, or undefined past LOG_READ_CAP: sized and read through one handle, so the cap holds for what is read.
const readCappedLog = async (path: string): Promise<string | undefined> => {
    const handle = await open(path, "r");
    try {
        return (await handle.stat()).size > LOG_READ_CAP ? undefined : await handle.readFile("utf8");
    } finally {
        await handle.close();
    }
};

// Every log file under a trial's agent folder, walked by hand: a link is never followed (2026-12-01: a box's
// ~/.claude/projects copied as a link named this sandbox's own 6 GB of sessions, and a walk that followed it ran the
// machine out of memory).
const logFiles = async (dir: string): Promise<string[]> => {
    const entries = (await readdir(dir, { withFileTypes: true }).catch(undefinedIfMissing)) ?? [];
    const files: string[] = [];
    for (const entry of entries) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
            files.push(...(await logFiles(path)));
        } else if (entry.isFile() && /\.(jsonl|json|txt)$/.test(entry.name)) {
            files.push(path);
        }
    }
    return files;
};

// What the logs say of a safety stop and of the benchmark's sources, read one log at a time so only one is ever held.
const readLogs = async (agentDir: string, metadata: TrialMetadata | null | undefined): Promise<Pick<Trial, "fellBackTo" | "heldByFlag" | "touchedBenchmarkSources">> => {
    const fellBackTo = new Set<string>(metadata?.fell_back_to ?? []);
    let heldByFlag = (metadata?.flagged ?? 0) > 0;
    let touchedBenchmarkSources = false;
    for (const path of await logFiles(agentDir)) {
        const text = await readCappedLog(path);
        if (text === undefined) {
            continue;
        }
        touchedBenchmarkSources ||= BENCHMARK_SOURCES.test(text);
        if (metadata?.fell_back_to === undefined) {
            for (const match of text.matchAll(FALLBACK)) {
                fellBackTo.add(match[1] ?? "");
            }
            heldByFlag ||= HELD.test(text) || FREEHAND_HELD.test(text);
        }
    }
    fellBackTo.delete("");
    return { fellBackTo: [...fellBackTo], heldByFlag, touchedBenchmarkSources };
};

interface TokenSplit {
    readonly input: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
    readonly output: number;
}

// A trial stopped at the limit, from Claude Code's own session logs under its agent folder (both arms copy them): each
// assistant message by id, at the most each kind reached. Bridged Claude Code's receipts from before 2026-12-02 read such
// a trial's tokens off its stream, which holds a message's output as its first block stood (0.6K for 90 minutes).
const sessionTokens = async (agentDir: string): Promise<TokenSplit | undefined> => {
    const most = new Map<string, TokenSplit>();
    for (const path of (await logFiles(agentDir)).filter((file) => file.includes("claude-projects") && file.endsWith(".jsonl"))) {
        const text = await readCappedLog(path);
        if (text === undefined) {
            continue;
        }
        for (const line of text.split("\n").filter((row) => row.includes('"usage"'))) {
            const record: { type?: string; message?: { id?: string; usage?: Record<string, number | null> } } = JSON.parse(line);
            const usage = record.message?.usage;
            if (record.type !== "assistant" || usage === undefined) {
                continue;
            }
            const id = record.message?.id ?? line;
            const before = most.get(id) ?? { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
            most.set(id, {
                input: Math.max(before.input, usage["input_tokens"] ?? 0),
                cacheRead: Math.max(before.cacheRead, usage["cache_read_input_tokens"] ?? 0),
                cacheWrite: Math.max(before.cacheWrite, usage["cache_creation_input_tokens"] ?? 0),
                output: Math.max(before.output, usage["output_tokens"] ?? 0),
            });
        }
    }
    const all = [...most.values()];
    const sum = (pick: (split: TokenSplit) => number): number => all.reduce((total, split) => total + pick(split), 0);
    return all.length === 0 ? undefined : { input: sum((x) => x.input), cacheRead: sum((x) => x.cacheRead), cacheWrite: sum((x) => x.cacheWrite), output: sum((x) => x.output) };
};

// Harbor's own Claude Code files a run at its stream's first result. A run the CLI woke again (a background command's
// notification, a Monitor) has one result each time, each the session's running total, so the last and largest is the
// run's: crack-7z-hash was filed at $0.40 of its $0.79 (2026-12-15), and read as cheaper than the arms it beat.
const streamCostOf = async (agentDir: string): Promise<number | undefined> => {
    // An arm other than Harbor's Claude Code has no such stream, and its own cost stands.
    const text = await readCappedLog(join(agentDir, "claude-code.txt")).catch(undefinedIfMissing);
    let most: number | undefined;
    for (const line of (text ?? "").split("\n").filter((row) => row.includes('"result"') && row.includes("total_cost_usd"))) {
        let event: { type?: string; total_cost_usd?: unknown };
        try {
            event = JSON.parse(line);
            // allow(silent-catch): a line cut off as a stopped CLI was writing it is no result; the others still are.
        } catch {
            continue;
        }
        if (event.type === "result" && typeof event.total_cost_usd === "number") {
            most = Math.max(most ?? 0, event.total_cost_usd);
        }
    }
    return most;
};

// What a trial spent: as the agent reported it, or, stopped at the limit, as its session logs say, unpriced, since only
// the CLI's result prices a turn (the daemon files a stopped one's tokens with no cost; Intentic's read $0 that way).
// FreeHand prices each call as it comes back, so its cost holds at the limit too.
const spendOf = async (result: TrialResult, stopped: boolean, agentDir: string): Promise<Pick<Trial, "costUsd" | "inputTokens" | "outputTokens" | "weightedTokens">> => {
    const agent = result.agent_result;
    const logged = stopped ? await sessionTokens(agentDir) : undefined;
    if (logged === undefined) {
        const priced = !stopped || isFreehand(agent?.metadata);
        const reported = agent?.cost_usd ?? undefined;
        const streamed = priced ? await streamCostOf(agentDir) : undefined;
        const costUsd = priced ? (streamed === undefined ? reported : Math.max(reported ?? 0, streamed)) : undefined;
        return { costUsd, inputTokens: agent?.n_input_tokens ?? undefined, outputTokens: agent?.n_output_tokens ?? undefined, weightedTokens: weightedOf(agent) };
    }
    return { costUsd: undefined, inputTokens: logged.input + logged.cacheRead + logged.cacheWrite, outputTokens: logged.output, weightedTokens: weightedTokens(logged) };
};

// Harbor counts every input token in n_input_tokens, cache reads and writes included; they are split back out to weigh them.
const weightedOf = (result: TrialResult["agent_result"]): number | undefined => {
    if (result?.n_input_tokens === undefined || result.n_input_tokens === null) {
        return undefined;
    }
    const cacheRead = result.n_cache_tokens ?? 0;
    const cacheWrite = result.metadata?.cache_write_tokens ?? 0;
    return weightedTokens({ input: result.n_input_tokens - cacheRead - cacheWrite, cacheRead, cacheWrite, output: result.n_output_tokens ?? 0 });
};

const minutesOf = (span: TrialResult["agent_execution"]): number | undefined =>
    span?.started_at === undefined || span.finished_at === undefined ? undefined : (Date.parse(`${span.finished_at}`) - Date.parse(`${span.started_at}`)) / 60_000;

// The agent's own time, without the minute or two a stopped one takes to say what it spent.
const agentMinutesOf = (result: TrialResult): number | undefined => {
    const wallMs = result.agent_result?.metadata?.agent_wall_ms;
    return wallMs === undefined ? minutesOf(result.agent_execution) : wallMs / 60_000;
};

const isFreehand = (metadata: TrialMetadata | null | undefined): boolean => metadata?.harness === "freehand";

// FreeHand's session journal (log/journal.jsonl under its session folder) logs every transcript edit the runtime took up.
// Its meta.json counts them too, as of its last save; the journal is read first, being written as each one happens.
const transcriptEditsOf = async (agentDir: string, metadata: TrialMetadata | null | undefined): Promise<number | undefined> => {
    if (!isFreehand(metadata)) {
        return undefined;
    }
    const journal = await readCappedLog(join(agentDir, "harness", "log", "journal.jsonl")).catch(undefinedIfMissing);
    if (journal === undefined) {
        return metadata?.transcript_edits;
    }
    return journal.split("\n").filter((line) => TRANSCRIPT_EDIT.test(line)).length;
};

const agentsOf = (metadata: TrialMetadata | null | undefined): number | undefined =>
    metadata?.conversations ?? (metadata?.subagents === undefined ? undefined : metadata.subagents + 1);

const trialOf = async (result: TrialResult, arm: string, agentDir: string): Promise<Trial> => {
    const agent = result.agent_result;
    const metadata = agent?.metadata;
    const exception = result.exception_info?.exception_type;
    const stoppedAtLimit = metadata?.stopped_at_limit === true || exception === "AgentTimeoutError";
    return {
        task: result.task_name.split("/").at(-1) ?? result.task_name,
        arm,
        reward: result.verifier_result?.rewards?.reward,
        exception,
        stoppedAtLimit,
        compactions: metadata?.compactions ?? undefined,
        transcriptEdits: await transcriptEditsOf(agentDir, metadata),
        agents: agentsOf(metadata),
        agentMinutes: agentMinutesOf(result),
        ...(await spendOf(result, stoppedAtLimit, agentDir)),
        bridgeCalls: metadata?.bridge_calls,
        ...(await readLogs(agentDir, metadata)),
    };
};

// `column` names the trials in the table and its JSON: the arm, or `arm@prefix` for one run of it (columnOf).
const readTrials = async (jobs: string, prefix: string, arm: string, column: string): Promise<Trial[]> => {
    const dir = join(jobs, `${prefix}-${arm}`);
    const entries = (await readdir(dir, { withFileTypes: true }).catch(undefinedIfMissing)) ?? [];
    const trials: Trial[] = [];
    for (const entry of entries.filter((item) => item.isDirectory())) {
        const text = await readFile(join(dir, entry.name, "result.json"), "utf8").catch(undefinedIfMissing);
        if (text !== undefined) {
            trials.push(await trialOf(JSON.parse(text), column, join(dir, entry.name, "agent")));
        }
    }
    return trials;
};

const median = (numbers: readonly number[]): number | undefined => {
    const sorted = [...numbers].sort((a, b) => a - b);
    return sorted.length === 0 ? undefined : sorted.length % 2 === 1 ? sorted[(sorted.length - 1) / 2] : ((sorted[sorted.length / 2 - 1] ?? 0) + (sorted[sorted.length / 2] ?? 0)) / 2;
};

const solved = (trial: Trial): boolean => (trial.reward ?? 0) >= SOLVED;

const outcomeOf = (trial: Trial): string => {
    if (trial.heldByFlag && !solved(trial)) {
        return "held by a safety flag";
    }
    if (trial.reward === undefined) {
        return `error (${trial.exception ?? "no grade"})`;
    }
    // A reward between 0 and 1 is shown as it is: a fraction of the task done is what Long-Horizon TB grades.
    const grade = trial.reward === 1 ? "pass" : trial.reward === 0 ? "fail" : `${trial.reward.toFixed(2)}${solved(trial) ? " (solved)" : ""}`;
    const why = trial.stoppedAtLimit ? " (at the limit)" : trial.exception === undefined ? "" : ` (${trial.exception})`;
    return `${grade}${why}`;
};

const cell = (trial: Trial): string => {
    const fellBack = trial.fellBackTo.length === 0 ? "" : ` on ${trial.fellBackTo.map(humanizeModelId).join(", ")}`;
    const minutes = trial.agentMinutes === undefined ? "" : ` ${trial.agentMinutes.toFixed(1)} min`;
    const cost = trial.costUsd === undefined ? "" : ` $${trial.costUsd.toFixed(2)}`;
    const spend = trial.costUsd === undefined && trial.weightedTokens !== undefined ? ` ${(trial.weightedTokens / 1e6).toFixed(2)}M wt` : "";
    const touched = trial.touchedBenchmarkSources ? " ⚠ read the benchmark's sources" : "";
    return `${outcomeOf(trial)}${fellBack}${minutes}${cost}${spend}${touched}`;
};

const rowsOf = (names: readonly string[], byArm: ReadonlyMap<string, readonly Trial[]>): string[] => {
    const tasks = [...new Set([...byArm.values()].flat().map((trial) => trial.task))].sort();
    return tasks.flatMap((task) => {
        const of = (arm: string): readonly Trial[] => byArm.get(arm)?.filter((trial) => trial.task === task) ?? [];
        const rows = Math.max(...names.map((arm) => of(arm).length));
        return Array.from({ length: rows }, (_, row) => `| ${task} | ${names.map((arm) => { const trial = of(arm)[row]; return trial === undefined ? "" : cell(trial); }).join(" | ")} |`);
    });
};

const totalsOf = (names: readonly string[], byArm: ReadonlyMap<string, readonly Trial[]>): string[] => {
    const trialsOf = (arm: string): readonly Trial[] => byArm.get(arm) ?? [];
    const total = (arm: string, pick: (trial: Trial) => number | undefined): number => trialsOf(arm).reduce((sum, trial) => sum + (pick(trial) ?? 0), 0);
    const row = (label: string, value: (arm: string) => string): string => `| **${label}** | ${names.map(value).join(" | ")} |`;
    const mean = (arm: string): string => (trialsOf(arm).length === 0 ? "-" : (total(arm, (trial) => trial.reward) / trialsOf(arm).length).toFixed(3));
    const compactionsOf = (arm: string): string => {
        if (trialsOf(arm).some((trial) => trial.transcriptEdits !== undefined)) {
            return `${total(arm, (trial) => trial.transcriptEdits)} transcript edits`;
        }
        return trialsOf(arm).every((trial) => trial.compactions === undefined) ? "-" : String(total(arm, (trial) => trial.compactions));
    };
    return [
        row(`solved (reward ≥ ${SOLVED})`, (arm) => `${trialsOf(arm).filter(solved).length}/${trialsOf(arm).length}`),
        row("mean reward (errors 0)", mean),
        row("stopped at the limit", (arm) => String(trialsOf(arm).filter((trial) => trial.stoppedAtLimit).length)),
        row("cost, as the CLI or daemon reported it (FreeHand: its tokens at list price)", (arm) => `$${total(arm, (trial) => trial.costUsd).toFixed(2)} over ${trialsOf(arm).filter((trial) => trial.costUsd !== undefined).length} trials`),
        row("spend, input-token equivalents", (arm) => `${(total(arm, (trial) => trial.weightedTokens) / 1e6).toFixed(2)}M`),
        row("median agent time", (arm) => `${median(trialsOf(arm).flatMap((trial) => trial.agentMinutes ?? []))?.toFixed(1) ?? "-"} min`),
        row("tokens in / out", (arm) => `${(total(arm, (trial) => trial.inputTokens) / 1e6).toFixed(2)}M / ${(total(arm, (trial) => trial.outputTokens) / 1e3).toFixed(0)}K`),
        row("bridged commands", (arm) => (trialsOf(arm).every((trial) => trial.bridgeCalls === undefined) ? "-" : String(total(arm, (trial) => trial.bridgeCalls)))),
        row("safety stops: fell back / held", (arm) => `${trialsOf(arm).filter((trial) => trial.fellBackTo.length > 0).length} / ${trialsOf(arm).filter((trial) => trial.heldByFlag).length}`),
        row("compactions (FreeHand: its own transcript edits)", compactionsOf),
        row("agents (lead + children)", (arm) => (trialsOf(arm).every((trial) => trial.agents === undefined) ? "-" : String(total(arm, (trial) => trial.agents)))),
        row("trials that read the benchmark's sources", (arm) => String(trialsOf(arm).filter((trial) => trial.touchedBenchmarkSources).length)),
    ];
};

/** A column's arm and the runs it reads: an arm across every prefix, or `arm@prefix` (`arm@a+b` for several), that arm
 *  from those runs alone, so two runs of one arm (a setting pinned in one with --settings) stand side by side. */
const columnOf = (name: string, prefixes: readonly string[]): { readonly arm: string; readonly prefixes: readonly string[] } => {
    const at = name.indexOf("@");
    return at === -1 ? { arm: name, prefixes } : { arm: name.slice(0, at), prefixes: name.slice(at + 1).split("+") };
};

/** The table for the columns `names` (arms, or `arm@prefix`) across the runs `prefixes` (a long run split into batches
 *  reads as one), also written beside the jobs. */
export const report = async (jobs: string, prefixes: readonly string[], names: readonly string[]): Promise<string> => {
    const byArm = new Map<string, readonly Trial[]>();
    for (const name of names) {
        const column = columnOf(name, prefixes);
        byArm.set(name, (await Promise.all(column.prefixes.map((prefix) => readTrials(jobs, prefix, column.arm, name)))).flat());
    }
    const lines = [`| task | ${names.join(" | ")} |`, `|---|${names.map(() => "---").join("|")}|`, ...rowsOf(names, byArm), ...totalsOf(names, byArm)];
    await mkdir(jobs, { recursive: true });
    const name = prefixes.length === 1 ? prefixes[0] : `${prefixes[0]}-combined`;
    await writeFile(join(jobs, `${name}-report.json`), `${JSON.stringify([...byArm.values()].flat(), null, 2)}\n`);
    await writeFile(join(jobs, `${name}-report.md`), `${lines.join("\n")}\n`);
    return lines.join("\n");
};
