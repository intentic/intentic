import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { humanizeModelId } from "@intentic/sandbox-contract/models/model-label";

// The paired table harbor-bench.ts prints: one row per task and trial, one column per arm, then each arm's totals, read
// from Harbor's receipts (each trial's result.json and agent logs).

// One trial as the table reads it.
export interface Trial {
    readonly task: string;
    readonly arm: string;
    readonly reward: number | undefined;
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
}

interface TrialResult {
    readonly task_name: string;
    readonly verifier_result?: { readonly rewards?: { readonly reward?: number } } | null;
    readonly exception_info?: { readonly exception_type?: string } | null;
    readonly agent_execution?: { readonly started_at?: string; readonly finished_at?: string } | null;
    readonly agent_result?: {
        readonly cost_usd?: number | null;
        readonly n_input_tokens?: number | null;
        readonly n_output_tokens?: number | null;
        readonly metadata?: TrialMetadata | null;
    } | null;
}

// Harbor's own Claude Code says nothing of a safety stop in its metadata, so its logs are read for the CLI's own words:
// `model_refusal_fallback` names the model that went on, `model_refusal_no_fallback` a stop nothing went on from.
const FALLBACK = /"subtype":\s*"model_refusal_fallback".*?"fallback_model":\s*"([^"]+)"/g;
const HELD = /"subtype":\s*"model_refusal_no_fallback"/;
// A log longer than this is not read for them: a trial's own logs are a few megabytes.
const LOG_READ_CAP = 64 * 1024 * 1024;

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

// What a safety stop left, read one log at a time so only one is ever held.
const safetyStops = async (agentDir: string, metadata: TrialMetadata | null | undefined): Promise<Pick<Trial, "fellBackTo" | "heldByFlag">> => {
    if (metadata?.fell_back_to !== undefined) {
        return { fellBackTo: metadata.fell_back_to, heldByFlag: (metadata.flagged ?? 0) > 0 };
    }
    const fellBackTo = new Set<string>();
    let heldByFlag = false;
    for (const path of await logFiles(agentDir)) {
        if ((await stat(path)).size > LOG_READ_CAP) {
            continue;
        }
        const text = await readFile(path, "utf8");
        for (const match of text.matchAll(FALLBACK)) {
            fellBackTo.add(match[1] ?? "");
        }
        heldByFlag ||= HELD.test(text);
    }
    fellBackTo.delete("");
    return { fellBackTo: [...fellBackTo], heldByFlag };
};

const minutesOf = (span: TrialResult["agent_execution"]): number | undefined =>
    span?.started_at === undefined || span.finished_at === undefined ? undefined : (Date.parse(`${span.finished_at}`) - Date.parse(`${span.started_at}`)) / 60_000;

const readTrials = async (jobs: string, prefix: string, arm: string): Promise<Trial[]> => {
    const dir = join(jobs, `${prefix}-${arm}`);
    const entries = (await readdir(dir, { withFileTypes: true }).catch(undefinedIfMissing)) ?? [];
    const trials: Trial[] = [];
    for (const entry of entries.filter((item) => item.isDirectory())) {
        const text = await readFile(join(dir, entry.name, "result.json"), "utf8").catch(undefinedIfMissing);
        if (text === undefined) {
            continue;
        }
        const result: TrialResult = JSON.parse(text);
        const metadata = result.agent_result?.metadata;
        trials.push({
            task: result.task_name.split("/").at(-1) ?? result.task_name,
            arm,
            reward: result.verifier_result?.rewards?.reward,
            exception: result.exception_info?.exception_type,
            agentMinutes: minutesOf(result.agent_execution),
            costUsd: result.agent_result?.cost_usd ?? undefined,
            inputTokens: result.agent_result?.n_input_tokens ?? undefined,
            outputTokens: result.agent_result?.n_output_tokens ?? undefined,
            bridgeCalls: metadata?.bridge_calls,
            ...(await safetyStops(join(dir, entry.name, "agent"), metadata)),
        });
    }
    return trials;
};

const median = (numbers: readonly number[]): number | undefined => {
    const sorted = [...numbers].sort((a, b) => a - b);
    return sorted.length === 0 ? undefined : sorted.length % 2 === 1 ? sorted[(sorted.length - 1) / 2] : ((sorted[sorted.length / 2 - 1] ?? 0) + (sorted[sorted.length / 2] ?? 0)) / 2;
};

const outcomeOf = (trial: Trial): string => {
    if (trial.reward === 1) {
        return "pass";
    }
    if (trial.heldByFlag) {
        return "held by a safety flag";
    }
    return trial.reward === undefined ? `error (${trial.exception ?? "no grade"})` : `fail${trial.exception === undefined ? "" : ` (${trial.exception})`}`;
};

const cell = (trial: Trial): string => {
    const fellBack = trial.fellBackTo.length === 0 ? "" : ` on ${trial.fellBackTo.map(humanizeModelId).join(", ")}`;
    const minutes = trial.agentMinutes === undefined ? "" : ` ${trial.agentMinutes.toFixed(1)} min`;
    const cost = trial.costUsd === undefined ? "" : ` $${trial.costUsd.toFixed(2)}`;
    return `${outcomeOf(trial)}${fellBack}${minutes}${cost}`;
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
    return [
        row("solved", (arm) => `${trialsOf(arm).filter((trial) => trial.reward === 1).length}/${trialsOf(arm).length}`),
        row("cost", (arm) => `$${total(arm, (trial) => trial.costUsd).toFixed(2)}`),
        row("median agent time", (arm) => `${median(trialsOf(arm).flatMap((trial) => trial.agentMinutes ?? []))?.toFixed(1) ?? "-"} min`),
        row("tokens in / out", (arm) => `${(total(arm, (trial) => trial.inputTokens) / 1e6).toFixed(2)}M / ${(total(arm, (trial) => trial.outputTokens) / 1e3).toFixed(0)}K`),
        row("bridged commands", (arm) => (arm === "claude-code" ? "-" : String(total(arm, (trial) => trial.bridgeCalls)))),
        row("safety stops: fell back / held", (arm) => `${trialsOf(arm).filter((trial) => trial.fellBackTo.length > 0).length} / ${trialsOf(arm).filter((trial) => trial.heldByFlag).length}`),
    ];
};

/** The table for the arms `names` across the runs `prefixes` (a long run split into batches reads as one), also written beside the jobs. */
export const report = async (jobs: string, prefixes: readonly string[], names: readonly string[]): Promise<string> => {
    const byArm = new Map<string, readonly Trial[]>();
    for (const arm of names) {
        byArm.set(arm, (await Promise.all(prefixes.map((prefix) => readTrials(jobs, prefix, arm)))).flat());
    }
    const lines = [`| task | ${names.join(" | ")} |`, `|---|${names.map(() => "---").join("|")}|`, ...rowsOf(names, byArm), ...totalsOf(names, byArm)];
    await mkdir(jobs, { recursive: true });
    const name = prefixes.length === 1 ? prefixes[0] : `${prefixes[0]}-combined`;
    await writeFile(join(jobs, `${name}-report.json`), `${JSON.stringify([...byArm.values()].flat(), null, 2)}\n`);
    await writeFile(join(jobs, `${name}-report.md`), `${lines.join("\n")}\n`);
    return lines.join("\n");
};
