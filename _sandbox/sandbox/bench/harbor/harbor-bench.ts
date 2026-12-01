#!/usr/bin/env bun
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { undefinedIfMissing } from "@intentic/base/errors";
import { STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { docker, dockerOk } from "../docker.js";

// Paired Harbor runs: the same tasks for Harbor's own Claude Code (installed in each task's container), Claude Code alone
// reaching the task through the bridge, and Intentic as shipped through the same bridge (intentic_harbor/agents.py).
// Bridged Claude Code minus native Claude Code is what working through the bridge costs; Intentic minus bridged Claude
// Code is what Intentic's layer adds. Every arm runs Opus 5.5 at high effort, at once, so they share the machine's load.
//
// pnpm --filter @intentic/sandbox bench:harbor                      # the pilot: 10 TB 2.1 tasks x 3 arms x 1 trial
// pnpm --filter @intentic/sandbox bench:harbor --arms intentic --tasks fix-git,sqlite-db-truncate --trials 3
// pnpm --filter @intentic/sandbox bench:harbor --report tb21-pilot  # the table again, from the receipts
//
// Needs docker, uv and CLAUDE_CODE_OAUTH_TOKEN (claude setup-token prints one), and spends real tokens.

const HARBOR = "harbor==0.27.0";
const MODEL = "anthropic/claude-opus-5-5";
const EFFORT = "high";
const DATASET = "terminal-bench/terminal-bench-2-1";
// Claude Code's version in the sandbox image the Intentic arm runs, so all three arms run the same harness underneath.
const CLAUDE_VERSION = "2.1.332";
// Receipts go where the owner can open them, and where the docker engine sees the same path for its bind mounts.
const JOBS = join(WORKSPACE_ROOT, STATE_DIR, "records/artifacts/harbor/jobs");

// The pilot's tasks: 3 easy, 4 medium and 3 hard from TB 2.1's 89, among those whose agent limit is at most 60 minutes,
// each stratum ordered by sha256("intentic-harbor-pilot-1:<task>") and its first ones taken. Fixed here so a rerun
// measures the same tasks however the dataset moves.
const PILOT = [
    "prove-plus-comm",
    "fix-git",
    "cobol-modernization",
    "pytorch-model-recovery",
    "qemu-startup",
    "crack-7z-hash",
    "sqlite-db-truncate",
    "polyglot-rust-c",
    "fix-code-vulnerability",
    "video-processing",
] as const;

const ARMS = {
    "claude-code": { agent: ["-a", "claude-code", "--ak", `version=${CLAUDE_VERSION}`], env: { CLAUDE_FORCE_OAUTH: "1" } },
    "claude-code-bridged": { agent: ["-a", "intentic_harbor.agents:BareClaudeBridgedAgent", "--ak", `image=ademark-bare-cli:${CLAUDE_VERSION}`], env: {} },
    intentic: { agent: ["-a", "intentic_harbor.agents:IntenticAgent"], env: {} },
} as const;
type ArmName = keyof typeof ARMS;
const isArm = (name: string): name is ArmName => Object.hasOwn(ARMS, name);

// A run is named after the day it started, in UTC, so runs from different machines sort the same way.
const utcDay = new Date().toISOString().slice(0, 10);

const { values } = parseArgs({
    options: {
        arms: { type: "string", default: Object.keys(ARMS).join(",") },
        tasks: { type: "string", default: "pilot" },
        dataset: { type: "string", default: DATASET },
        trials: { type: "string", default: "1" },
        concurrency: { type: "string", default: "1" },
        prefix: { type: "string", default: `tb21-pilot-${utcDay}` },
        jobs: { type: "string", default: JOBS },
        // Grading installs its tools from public mirrors at test time; a longer grading limit keeps a slow mirror from
        // costing any arm a result. The agents' own limits stay as the tasks set them.
        "verifier-timeout-multiplier": { type: "string", default: "2" },
        // Leave apt traffic on the public mirrors instead of the local cache (apt-cache.Dockerfile).
        direct: { type: "boolean", default: false },
        image: { type: "string" },
        dev: { type: "string" },
        report: { type: "string" },
    },
});

const arms = values.arms.split(",").map((name) => {
    if (!isArm(name)) {
        throw new Error(`unknown arm ${name}; arms are ${Object.keys(ARMS).join(", ")}`);
    }
    return name;
});
const tasks = values.tasks === "pilot" ? [...PILOT] : values.tasks === "all" ? [] : values.tasks.split(",");

// The bridged arm's image: Claude Code alone at the pinned version, the ADEMark bench's own Dockerfile.
const ensureBareImage = async (): Promise<void> => {
    const context = join(import.meta.dirname, "../ademark");
    await docker(["build", "-q", "--build-arg", `CLAUDE_CODE_VERSION=${CLAUDE_VERSION}`, "-t", `ademark-bare-cli:${CLAUDE_VERSION}`, "-f", join(context, "bare-cli.Dockerfile"), context]);
};

const APT_CACHE = "harbor-apt-cache";
const APT_CACHE_PORT = 3142;

// The apt cache every arm's task commands and every verifier reach as http_proxy (apt-cache.Dockerfile), on the engine's
// default bridge, published on its gateway address, which every compose network's containers reach as the host.
const ensureAptCache = async (): Promise<string> => {
    const gateway = (await docker(["network", "inspect", "bridge", "--format", "{{(index .IPAM.Config 0).Gateway}}"])).trim();
    const running = (await docker(["ps", "-q", "--filter", `name=^${APT_CACHE}$`])).trim() !== "";
    if (!running) {
        await dockerOk(["rm", "-f", APT_CACHE]);
        await docker(["build", "-q", "-t", `${APT_CACHE}:local`, "-f", join(import.meta.dirname, "apt-cache.Dockerfile"), import.meta.dirname]);
        // Published on the gateway address alone: the engine's containers reach it, nothing outside this machine does.
        await docker(["run", "-d", "--name", APT_CACHE, "--restart", "unless-stopped", "-p", `${gateway}:${APT_CACHE_PORT}:${APT_CACHE_PORT}`, `${APT_CACHE}:local`]);
    }
    return `http://${gateway}:${APT_CACHE_PORT}`;
};

const runArm = (arm: ArmName, token: string, proxy: string | undefined): Promise<number> => {
    const spec = ARMS[arm];
    const extra = arm === "intentic" ? [...(values.image === undefined ? [] : ["--ak", `image=${values.image}`]), ...(values.dev === undefined ? [] : ["--ak", `dev=${values.dev}`])] : [];
    const proxyEnv = proxy === undefined ? {} : { http_proxy: proxy };
    const env = Object.entries({ ...spec.env, ...proxyEnv, CLAUDE_CODE_OAUTH_TOKEN: token }).flatMap(([name, value]) => ["--ae", `${name}=${value}`]);
    const verifierEnv = proxy === undefined ? [] : ["--ve", `http_proxy=${proxy}`];
    const args = [
        "-q",
        "--from",
        HARBOR,
        "harbor",
        "run",
        "-d",
        values.dataset,
        // Harbor matches full task names (`terminal-bench/fix-git`) with fnmatch; a bare name matches under any org.
        ...tasks.flatMap((task) => ["-i", task.includes("/") ? task : `*/${task}`]),
        ...spec.agent,
        ...extra,
        "-m",
        MODEL,
        "--ak",
        `reasoning_effort=${EFFORT}`,
        ...env,
        ...verifierEnv,
        "-k",
        values.trials,
        "-n",
        values.concurrency,
        "--verifier-timeout-multiplier",
        values["verifier-timeout-multiplier"],
        "-o",
        values.jobs,
        "--job-name",
        `${values.prefix}-${arm}`,
    ];
    return new Promise((resolve, reject) => {
        const child = spawn("uvx", args, { env: { ...process.env, PYTHONPATH: import.meta.dirname }, stdio: ["ignore", "inherit", "inherit"] });
        child.on("error", reject);
        child.on("close", (code) => resolve(code ?? 1));
    });
};

interface Trial {
    readonly task: string;
    readonly arm: string;
    readonly reward: number | undefined;
    readonly exception: string | undefined;
    readonly agentMinutes: number | undefined;
    readonly costUsd: number | undefined;
    readonly inputTokens: number | undefined;
    readonly outputTokens: number | undefined;
    readonly bridgeCalls: number | undefined;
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
        readonly metadata?: { readonly bridge_calls?: number } | null;
    } | null;
}

const minutesOf = (span: TrialResult["agent_execution"]): number | undefined =>
    span?.started_at === undefined || span.finished_at === undefined ? undefined : (Date.parse(`${span.finished_at}`) - Date.parse(`${span.started_at}`)) / 60_000;

const readTrials = async (prefix: string, arm: string): Promise<Trial[]> => {
    const dir = join(values.jobs, `${prefix}-${arm}`);
    const entries = (await readdir(dir, { withFileTypes: true }).catch(undefinedIfMissing)) ?? [];
    const trials: Trial[] = [];
    for (const entry of entries.filter((item) => item.isDirectory())) {
        const text = await readFile(join(dir, entry.name, "result.json"), "utf8").catch(undefinedIfMissing);
        if (text === undefined) {
            continue;
        }
        const result: TrialResult = JSON.parse(text);
        trials.push({
            task: result.task_name.split("/").at(-1) ?? result.task_name,
            arm,
            reward: result.verifier_result?.rewards?.reward,
            exception: result.exception_info?.exception_type,
            agentMinutes: minutesOf(result.agent_execution),
            costUsd: result.agent_result?.cost_usd ?? undefined,
            inputTokens: result.agent_result?.n_input_tokens ?? undefined,
            outputTokens: result.agent_result?.n_output_tokens ?? undefined,
            bridgeCalls: result.agent_result?.metadata?.bridge_calls,
        });
    }
    return trials;
};

const median = (numbers: readonly number[]): number | undefined => {
    const sorted = [...numbers].sort((a, b) => a - b);
    return sorted.length === 0 ? undefined : sorted.length % 2 === 1 ? sorted[(sorted.length - 1) / 2] : ((sorted[sorted.length / 2 - 1] ?? 0) + (sorted[sorted.length / 2] ?? 0)) / 2;
};

const cell = (trial: Trial): string => {
    const mark = trial.reward === 1 ? "pass" : trial.reward === undefined ? `error (${trial.exception ?? "no grade"})` : `fail${trial.exception === undefined ? "" : ` (${trial.exception})`}`;
    const minutes = trial.agentMinutes === undefined ? "" : ` ${trial.agentMinutes.toFixed(1)} min`;
    const cost = trial.costUsd === undefined ? "" : ` $${trial.costUsd.toFixed(2)}`;
    return `${mark}${minutes}${cost}`;
};

// One row per task and trial, one column per arm, then each arm's totals; also written beside the jobs as JSON. Several
// prefixes read as one run: a long run split into batches that each fit a session.
const report = async (prefixes: readonly string[], names: readonly string[]): Promise<string> => {
    const byArm = new Map<string, Trial[]>();
    for (const arm of names) {
        byArm.set(arm, (await Promise.all(prefixes.map((prefix) => readTrials(prefix, arm)))).flat());
    }
    const all = [...byArm.values()].flat();
    const taskNames = [...new Set(all.map((trial) => trial.task))].sort();
    const lines = [`| task | ${names.join(" | ")} |`, `|---|${names.map(() => "---").join("|")}|`];
    for (const task of taskNames) {
        const rows = Math.max(...names.map((arm) => byArm.get(arm)?.filter((trial) => trial.task === task).length ?? 0));
        for (let row = 0; row < rows; row += 1) {
            lines.push(`| ${task} | ${names.map((arm) => { const trial = byArm.get(arm)?.filter((item) => item.task === task)[row]; return trial === undefined ? "" : cell(trial); }).join(" | ")} |`);
        }
    }
    const total = (arm: string, pick: (trial: Trial) => number | undefined): number => (byArm.get(arm) ?? []).reduce((sum, trial) => sum + (pick(trial) ?? 0), 0);
    lines.push(`| **solved** | ${names.map((arm) => `${(byArm.get(arm) ?? []).filter((trial) => trial.reward === 1).length}/${byArm.get(arm)?.length ?? 0}`).join(" | ")} |`);
    lines.push(`| **cost** | ${names.map((arm) => `$${total(arm, (trial) => trial.costUsd).toFixed(2)}`).join(" | ")} |`);
    lines.push(`| **median agent time** | ${names.map((arm) => `${median((byArm.get(arm) ?? []).flatMap((trial) => trial.agentMinutes ?? []))?.toFixed(1) ?? "-"} min`).join(" | ")} |`);
    lines.push(`| **tokens in / out** | ${names.map((arm) => `${(total(arm, (trial) => trial.inputTokens) / 1e6).toFixed(2)}M / ${(total(arm, (trial) => trial.outputTokens) / 1e3).toFixed(0)}K`).join(" | ")} |`);
    lines.push(`| **bridged commands** | ${names.map((arm) => (arm === "claude-code" ? "-" : String(total(arm, (trial) => trial.bridgeCalls)))).join(" | ")} |`);
    await mkdir(values.jobs, { recursive: true });
    const name = prefixes.length === 1 ? prefixes[0] : `${prefixes[0]}-combined`;
    await writeFile(join(values.jobs, `${name}-report.json`), `${JSON.stringify(all, null, 2)}\n`);
    await writeFile(join(values.jobs, `${name}-report.md`), `${lines.join("\n")}\n`);
    return lines.join("\n");
};

if (values.report !== undefined) {
    process.stdout.write(`${await report(values.report.split(","), arms)}\n`);
} else {
    const token = process.env.CLAUDE_CODE_OAUTH_TOKEN;
    if (token === undefined || token === "") {
        throw new Error("CLAUDE_CODE_OAUTH_TOKEN is not set");
    }
    if (arms.includes("claude-code-bridged")) {
        await ensureBareImage();
    }
    const proxy = values.direct ? undefined : await ensureAptCache();
    // Arms started at once can trip over each other fetching the same new tasks into Harbor's cache: an arm whose Harbor
    // fails before it has made its job folder (seen once, on the pilot's second batch) is started once more.
    const started = async (arm: ArmName): Promise<number> => {
        const code = await runArm(arm, token, proxy);
        const made = (await stat(join(values.jobs, `${values.prefix}-${arm}`)).catch(undefinedIfMissing)) !== undefined;
        return code === 0 || made ? code : runArm(arm, token, proxy);
    };
    const codes = await Promise.all(arms.map(started));
    arms.forEach((arm, at) => process.stderr.write(`${arm}: harbor exited ${codes[at]}\n`));
    process.stdout.write(`\n${await report([values.prefix], arms)}\n`);
}
