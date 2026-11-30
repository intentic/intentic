#!/usr/bin/env node
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { type HarnessRequest, runAgent } from "../src/agent/run/harness/claude-code-runner.js";
import { sumUsage, type UsageFrame } from "../src/agent/run/turn/turn-usage.js";
import { parkedCards } from "../src/conversations/actor/parked-cards.js";
import type { AgentExecutionLease } from "../src/workload/agent-execution.js";
import { memoryFleet } from "../src/conversations/registry/agents-registry.testing.js";
import { rootExecution } from "../src/workload/agent-execution.testing.js";
import { type BenchTask, taskFor } from "./agent-tasks.js";

// A/B benchmark: does delegating tedious work to a subagent beat one agent doing it all? Same
// task/prompt/workspace/model; the only difference is whether subagents are allowed.
// pnpm --filter @intentic/sandbox bench:agents --tasks sweep --runs 5
// Needs CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY and spends real tokens; start with --runs 1 --tasks sweep.

// How the mainstream harnesses steer delegation: the model decides itself when to hand tedious work to a subagent.
const SUBAGENT_NUDGE = [
    "Delegate the tedious parts. When a step is mechanical: sweeping the tree, reading many files, gathering facts, spawn a subagent with the Agent tool to do it and report back, so your own context stays on the problem instead of filling with raw output.",
    "Do the reasoning yourself: decide what is needed and what the results mean. A subagent gathers; it does not decide.",
].join("\n\n");

// Every name the subagent-spawning built-in goes by.
const SUBAGENT_TOOLS = ["Agent", "Task"];

// One in-memory fleet for the whole sweep, as the daemon keeps one: its actors hold what each turn's subagents did, and
// its cards are where a turn would park, never reached with nobody attending.
const conversations = memoryFleet().conversations;
const cards = parkedCards(conversations);

interface Arm {
    readonly name: "solo" | "subagent";
    // One line for the run header, so a table read later says what was actually compared.
    readonly what: string;
    readonly run: (request: HarnessRequest) => AsyncGenerator<AgentEvent>;
}

const ARMS: readonly Arm[] = [
    // Withheld from solo so it stays solo; `Agent` and `Task` both named, since older harnesses used the other one.
    {
        name: "solo",
        what: "one agent, every tool, no delegation",
        run: (request) => runAgent(conversations, { ...request, policy: { ...request.policy, disallowedTools: SUBAGENT_TOOLS } }),
    },
    {
        name: "subagent",
        what: "one agent that spawns subagents for the tedious work (the mainstream approach)",
        run: (request) => runAgent(conversations, { ...request, spec: { ...request.spec, systemAppend: SUBAGENT_NUDGE } }),
    },
];

interface RunResult {
    readonly task: string;
    readonly arm: string;
    readonly run: number;
    readonly solved: boolean;
    readonly score: number;
    readonly detail: string;
    readonly inputTokens: number;
    readonly outputTokens: number;
    readonly cacheReadTokens: number;
    readonly cacheCreationTokens: number;
    readonly costUsd: number;
    readonly toolCalls: number;
    // Auto-compactions: context ran out and history was discarded, a sign the arm is drowning in tool output.
    readonly compactions: number;
    // High-water context fill seen mid-turn; the one accounting figure that survives a timeout.
    readonly contextPeak: number;
    // Which tools were reached for, by name; a difference here is tool selection, invisible in a bare call count.
    readonly toolsByName: Record<string, number>;
    readonly errors: number;
    // The first error the run reported, verbatim; otherwise every failure reads as "something went wrong".
    readonly error: string | undefined;
    // Tool calls that ended failed, and the start of the first one's answer: a browser task's misses show here.
    readonly toolFailures: number;
    readonly toolFailure: string | undefined;
    readonly timedOut: boolean;
    readonly wallMs: number;
}

interface Options {
    readonly tasks: string[];
    readonly arms: string[];
    readonly runs: number;
    readonly model: string | undefined;
    readonly effort: string | undefined;
    readonly timeoutMs: number;
    readonly json: string | undefined;
    readonly transcripts: string | undefined;
    readonly keep: boolean;
}

const parseArgs = (argv: readonly string[]): Options => {
    const flags = new Map<string, string>();
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index]!;
        if (!arg.startsWith("--")) {
            continue;
        }
        const [name, inline] = arg.slice(2).split("=", 2);
        flags.set(name!, inline ?? (argv[index + 1]?.startsWith("--") === false ? argv[++index]! : "true"));
    }
    const list = (name: string, fallback: string[]): string[] => {
        const raw = flags.get(name);
        return raw === undefined ? fallback : raw.split(",").filter((entry) => entry !== "");
    };
    return {
        tasks: list("tasks", ["sweep", "arc"]),
        arms: list("arms", ["solo", "subagent"]),
        runs: Number(flags.get("runs") ?? 1),
        model: flags.get("model"),
        effort: flags.get("effort"),
        timeoutMs: Number(flags.get("timeout") ?? 900) * 1000,
        json: flags.get("json"),
        transcripts: flags.get("transcripts"),
        keep: flags.get("keep") === "true",
    };
};

// What one run's event stream adds up to, everything RunResult reports but the grade and the clock.
type Tally = Omit<RunResult, "task" | "arm" | "run" | "solved" | "score" | "detail" | "timedOut" | "wallMs">;

// Folds a run's events as they arrive; `timedOut` says whether an error was the bench's own timeout.
const eventTally = (timedOut: () => boolean, timeoutMs: number) => {
    let usage: UsageFrame | undefined;
    let toolCalls = 0;
    let errors = 0;
    let compactions = 0;
    let contextPeak = 0;
    let error: string | undefined;
    const toolsByName: Record<string, number> = {};
    // Each call's name by id, so a failure reported on a later update is named.
    const callNames = new Map<string, string>();
    const failedCalls = new Set<string>();
    let toolFailure: string | undefined;
    const noteFailure = (id: string, content: readonly { readonly type: string; readonly text?: string }[] | undefined): void => {
        if (failedCalls.has(id)) {
            return;
        }
        failedCalls.add(id);
        const text = content?.map((block) => block.text ?? "").join(" ").trim() ?? "";
        toolFailure ??= `${callNames.get(id) ?? "a tool"}: ${text.slice(0, 200)}`;
    };
    const observe = (event: AgentEvent): void => {
        if (event.kind === "usage") {
            usage = sumUsage(usage, event);
        } else if (event.kind === "tool_call") {
            toolCalls += 1;
            toolsByName[event.name] = (toolsByName[event.name] ?? 0) + 1;
            callNames.set(event.id, event.server === undefined ? event.name : `${event.server}.${event.name}`);
            if (event.status === "failed") {
                noteFailure(event.id, event.content);
            }
        } else if (event.kind === "tool_call_update" && event.status === "failed") {
            noteFailure(event.id, event.content);
        } else if (event.kind === "context_usage") {
            contextPeak = Math.max(contextPeak, event.tokens);
        } else if (event.kind === "compact") {
            compactions += 1;
        } else if (event.kind === "error") {
            errors += 1;
            error ??= timedOut() ? `bench timeout after ${timeoutMs / 1000}s (${event.message})` : event.message;
        }
    };
    const tally = (): Tally => ({
        inputTokens: usage?.inputTokens ?? 0,
        outputTokens: usage?.outputTokens ?? 0,
        cacheReadTokens: usage?.cacheReadTokens ?? 0,
        cacheCreationTokens: usage?.cacheCreationTokens ?? 0,
        costUsd: usage?.costUsd ?? 0,
        toolCalls,
        compactions,
        contextPeak,
        toolsByName,
        errors,
        error,
        toolFailures: failedCalls.size,
        toolFailure,
    });
    return { observe, tally };
};

// One run: fresh workspace, one turn, mechanical grade. A crashed or timed-out run scores 0 rather than aborting the
// sweep.
const runOnce = async (task: BenchTask, arm: Arm, index: number, options: Options): Promise<RunResult> => {
    const dir = await mkdtemp(join(tmpdir(), `agent-bench-${task.id.replace(/[^a-z0-9]+/gi, "-")}-`));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);
    const started = Date.now();
    const events = eventTally(() => controller.signal.aborted, options.timeoutMs);
    const frames: AgentEvent[] = [];
    let lease: AgentExecutionLease | undefined;
    let prepared: Awaited<ReturnType<BenchTask["prepare"]>> | undefined;
    try {
        prepared = await task.prepare(dir);
        // The bench runs as the daemon's root-mode turn does: no execution domain, the task's directory as the view.
        lease = rootExecution({ localCwd: dir });
        const request: HarnessRequest = {
            execution: lease.context,
            spec: {
                prompt: prepared.prompt,
                cwd: dir,
                ...(options.model !== undefined ? { model: options.model } : {}),
                ...(options.effort !== undefined ? { effort: options.effort } : {}),
            },
            // Nothing here can answer a card; an agent that asks for a plan or permission just parks until the timeout.
            policy: { permissionMode: "bypassPermissions", unattended: true },
            tools: prepared.tools ?? {},
            // The token main() left in this process's env, which the harness inherits.
            credential: { kind: "container" },
            hooks: { cards },
            signal: controller.signal,
        };
        for await (const event of arm.run(request)) {
            if (options.transcripts !== undefined) {
                frames.push(event);
            }
            events.observe(event);
        }
        const graded = await prepared.grade();
        // The whole event stream, so a surprising result can be read back instead of re-run.
        if (options.transcripts !== undefined) {
            await mkdir(options.transcripts, { recursive: true });
            const name = `${task.id.replace(/[^a-z0-9]+/gi, "-")}-${arm.name}-${index}.jsonl`;
            await writeFile(join(options.transcripts, name), `${frames.map((frame) => JSON.stringify(frame)).join("\n")}\n`);
        }
        return {
            task: task.id,
            arm: arm.name,
            run: index,
            solved: graded.solved,
            score: graded.score,
            detail: graded.detail,
            ...events.tally(),
            timedOut: controller.signal.aborted,
            wallMs: Date.now() - started,
        };
    } finally {
        clearTimeout(timer);
        lease?.release();
        await prepared?.dispose?.();
        if (!options.keep) {
            await rm(dir, { recursive: true, force: true });
        }
    }
};

// Everything fed into the models across the run: fresh input plus both cache buckets, summed over every request. Climbs
// with the number of requests, not just context size; `contextPeak` is how full the window actually got.
const context = (result: RunResult): number => result.inputTokens + result.cacheReadTokens + result.cacheCreationTokens;

// Means over runs that finished; a timed-out run has no usage accounting, so folding its zero in would understate
// exactly the arm that couldn't finish.
const meanOfFinished = (runs: readonly RunResult[], of: (result: RunResult) => number): number | undefined => {
    const finished = runs.filter((result) => !result.timedOut);
    return finished.length === 0 ? undefined : mean(finished.map(of));
};

const orDash = (value: number | undefined, render: (value: number) => string): string => (value === undefined ? "—" : render(value));

const mean = (values: readonly number[]): number => (values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length);
const pad = (value: unknown, width: number): string => String(value).padEnd(width);
const short = (tokens: number): string => (tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(Math.round(tokens)));

const report = (results: readonly RunResult[]): void => {
    const groups = new Map<string, RunResult[]>();
    for (const result of results) {
        const key = `${result.task}\u0000${result.arm}`;
        groups.set(key, [...(groups.get(key) ?? []), result]);
    }
    process.stdout.write(
        `\n${pad("task", 24)}${pad("arm", 10)}${pad("solved", 9)}${pad("score", 8)}${pad("fed", 9)}${pad("peak", 8)}${pad("out", 8)}${pad("$", 9)}${pad("tools", 7)}${pad("tfail", 7)}${pad("cmpct", 7)}${pad("t/o", 5)}${pad("wall", 8)}\n`,
    );
    process.stdout.write(`${"-".repeat(119)}\n`);
    for (const [, runs] of groups) {
        const { task, arm } = runs[0]!;
        const solved = runs.filter((result) => result.solved).length;
        process.stdout.write(
            [
                pad(task, 24),
                pad(arm, 10),
                pad(`${solved}/${runs.length}`, 9),
                pad(mean(runs.map((result) => result.score)).toFixed(2), 8),
                pad(orDash(meanOfFinished(runs, context), short), 9),
                // Under the header's `peak`, which the row used to skip, shifting every later figure one column left.
                pad(short(mean(runs.map((result) => result.contextPeak))), 8),
                pad(
                    orDash(
                        meanOfFinished(runs, (result) => result.outputTokens),
                        short,
                    ),
                    8,
                ),
                pad(
                    orDash(
                        meanOfFinished(runs, (result) => result.costUsd),
                        (value) => value.toFixed(3),
                    ),
                    9,
                ),
                pad(mean(runs.map((result) => result.toolCalls)).toFixed(1), 7),
                pad(mean(runs.map((result) => result.toolFailures)).toFixed(1), 7),
                pad(mean(runs.map((result) => result.compactions)).toFixed(1), 7),
                pad(`${runs.filter((result) => result.timedOut).length}/${runs.length}`, 5),
                pad(`${(mean(runs.map((result) => result.wallMs)) / 1000).toFixed(0)}s`, 8),
            ].join(""),
        );
        process.stdout.write("\n");
    }
    // Which tools each arm reached for; both arms share the same tool surface, so a difference here is tool selection,
    // not task difficulty.
    process.stdout.write("\ntool mix (calls per run, by arm):\n");
    for (const [, runs] of groups) {
        const { task, arm } = runs[0]!;
        const names = new Map<string, number>();
        for (const result of runs) {
            for (const [name, count] of Object.entries(result.toolsByName)) {
                names.set(name, (names.get(name) ?? 0) + count);
            }
        }
        const mix = [...names.entries()]
            .toSorted((a, b) => b[1] - a[1])
            .map(([name, count]) => `${name} ${(count / runs.length).toFixed(1)}`)
            .join(", ");
        process.stdout.write(`  ${pad(task, 24)}${pad(arm, 10)}${mix === "" ? "(no tool calls)" : mix}\n`);
    }

    // Per-task deltas, computed only where both arms actually ran.
    const tasks = [...new Set(results.map((result) => result.task))];
    for (const task of tasks) {
        const solo = results.filter((result) => result.task === task && result.arm === "solo");
        if (solo.length === 0) {
            continue;
        }
        for (const arm of ["subagent"]) {
            const runs = results.filter((result) => result.task === task && result.arm === arm);
            if (runs.length === 0) {
                continue;
            }
            const delta = (of: (result: RunResult) => number): string => {
                const before = meanOfFinished(solo, of);
                const after = meanOfFinished(runs, of);
                if (before === undefined || after === undefined || before === 0) {
                    return "n/a";
                }
                const percent = Math.round(((after - before) / before) * 100);
                return `${percent > 0 ? "+" : ""}${percent}%`;
            };
            const solveDelta = runs.filter((r) => r.solved).length / runs.length - solo.filter((r) => r.solved).length / solo.length;
            // Cost first: the one figure that already accounts for both arms running different models at different
            // prices.
            process.stdout.write(
                `\n${task}: ${arm} vs solo, cost ${delta((result) => result.costUsd)} · fed ${delta(context)} · peak ${delta((result) => result.contextPeak)} · output ${delta((result) => result.outputTokens)} · solved ${solveDelta > 0 ? "+" : ""}${Math.round(solveDelta * 100)}pp\n`,
            );
        }
    }
};

// Checked before spending anything, so a bad token fails clearly once instead of as a sweep of zeroes.
const CREDENTIAL_CHECK_URL = "https://api.anthropic.com/v1/models?limit=1";

const verifyCredential = async (): Promise<void> => {
    const oauth = process.env["CLAUDE_CODE_OAUTH_TOKEN"];
    const apiKey = process.env["ANTHROPIC_API_KEY"];
    const headers: Record<string, string> = {
        "anthropic-version": "2023-06-01",
        // OAuth authenticates as the subscription; an API key goes on its own header instead.
        ...(oauth !== undefined ? { authorization: `Bearer ${oauth}`, "anthropic-beta": "oauth-2025-04-20" } : { "x-api-key": apiKey ?? "" }),
    };
    const response = await fetch(CREDENTIAL_CHECK_URL, { headers }).catch((error: unknown) => {
        process.stdout.write(`\u26a0 couldn't reach Anthropic to check the credential (${String(error)}) - running anyway.\n`);
        return undefined;
    });
    if (response === undefined) {
        return;
    }
    if (response.status === 401 || response.status === 403) {
        process.stderr.write(
            `\nAnthropic rejected that ${oauth !== undefined ? "OAuth token" : "API key"} (${response.status}). Nothing was run.\n` +
                "A token pasted into a terminal can pick up stray characters - re-copy it and try again.\n" +
                "`claude setup-token` mints a fresh one.\n",
        );
        process.exit(1);
    }
    if (!response.ok) {
        process.stdout.write(`\u26a0 credential check answered ${response.status} ${response.statusText} - running anyway.\n`);
        return;
    }
    process.stdout.write("credential accepted by Anthropic.\n");
};

// Prompted rather than refused: read with echo off, kept only in this process's env, never written or printed.
const ENTER = new Set(["\r", "\n"]);
const CTRL_C = "\u0003";
const BACKSPACE = new Set(["\u007F", "\b"]);

// Bracketed-paste mode wraps a pasted token in escape markers that break auth silently; stripped here too.
const BRACKETED_PASTE_START = "\u001B[200~";
const BRACKETED_PASTE_END = "\u001B[201~";
const DELETE = "\u007F";

const cleanToken = (raw: string): string =>
    [...raw.replaceAll(BRACKETED_PASTE_START, "").replaceAll(BRACKETED_PASTE_END, "")]
        // Everything below space is a control byte; none belong in a credential.
        .filter((char) => char >= " " && char !== DELETE)
        .join("")
        .trim();

const promptForToken = async (): Promise<string> => {
    const input = process.stdin;
    process.stdout.write("Claude Code OAuth token (input hidden, Enter to submit): ");
    const wasRaw = input.isRaw === true;
    input.setRawMode(true);
    input.resume();
    const token = await new Promise<string>((resolve) => {
        let typed = "";
        const onKey = (chunk: Buffer): void => {
            const key = chunk.toString("utf8");
            if (ENTER.has(key)) {
                input.off("data", onKey);
                resolve(typed);
                return;
            }
            if (key === CTRL_C) {
                // Raw mode swallows the terminal's interrupt; honour it here or Ctrl-C does nothing.
                input.setRawMode(wasRaw);
                process.stdout.write("\n");
                process.exit(130);
            }
            // Backspace, so a mistyped paste is recoverable even though nothing is echoed.
            typed = BACKSPACE.has(key) ? typed.slice(0, -1) : typed + key;
        };
        input.on("data", onKey);
    });
    input.setRawMode(wasRaw);
    input.pause();
    process.stdout.write("\n");
    return cleanToken(token);
};

// One run's line under its task, and why it went wrong when it did.
const printRun = (result: RunResult, label: string): void => {
    process.stdout.write(
        `\r  ${pad(label, 12)}${result.solved ? "PASS" : "FAIL"} · ${result.detail} · ${result.timedOut ? `TIMED OUT, context reached ${short(result.contextPeak)}` : `${short(context(result))} ctx / ${short(result.outputTokens)} out`} · ${result.toolCalls} tools${result.compactions > 0 ? ` · ${result.compactions} compactions` : ""}\n`,
    );
    if (result.error !== undefined) {
        process.stdout.write(`             ↳ ${result.errors > 1 ? `${result.errors} errors, first: ` : ""}${result.error}\n`);
    }
    if (result.toolFailure !== undefined) {
        process.stdout.write(`             ↳ ${result.toolFailures} failed tool call(s), first: ${result.toolFailure}\n`);
    }
};

const main = async (): Promise<void> => {
    const options = parseArgs(process.argv.slice(2));
    if (process.env["CLAUDE_CODE_OAUTH_TOKEN"] === undefined && process.env["ANTHROPIC_API_KEY"] === undefined) {
        if (process.stdin.isTTY !== true) {
            process.stderr.write("imp-bench needs CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY (no TTY to ask on).\n");
            process.exit(1);
        }
        const token = await promptForToken();
        if (token === "") {
            process.stderr.write("No token given: nothing to run.\n");
            process.exit(1);
        }
        process.env["CLAUDE_CODE_OAUTH_TOKEN"] = token;
    }
    await verifyCredential();
    // Isolated from ~/.claude so per-machine skills and settings don't skew results; also why a token is required.
    const configDir = await mkdtemp(join(tmpdir(), "imp-bench-claude-"));
    await mkdir(configDir, { recursive: true });
    process.env["CLAUDE_CONFIG_DIR"] = configDir;

    const tasks = options.tasks.map(taskFor);
    const arms = ARMS.filter((arm) => options.arms.includes(arm.name));
    const results: RunResult[] = [];
    const worstCaseMinutes = Math.round((tasks.length * arms.length * options.runs * options.timeoutMs) / 60_000);
    process.stdout.write(
        `imp-bench · ${tasks.length} task(s) × ${arms.length} arm(s) × ${options.runs} run(s) · model=${options.model ?? "account default"}\n` +
            `timeout ${options.timeoutMs / 1000}s per run: up to ${worstCaseMinutes} min if everything runs long. Ctrl-C is safe; nothing is written outside temp dirs.\n`,
    );
    for (const task of tasks) {
        process.stdout.write(`\n${task.id}: ${task.title}\n`);
        for (const arm of arms) {
            process.stdout.write(`  ${arm.name}: ${arm.what}\n`);
            for (let index = 1; index <= options.runs; index += 1) {
                process.stdout.write(`  ${pad(`${arm.name} #${index}`, 12)}running…`);
                const result = await runOnce(task, arm, index, options);
                results.push(result);
                printRun(result, `${arm.name} #${index}`);
            }
        }
    }
    report(results);
    if (options.json !== undefined) {
        await writeFile(options.json, `${JSON.stringify(results, undefined, 2)}\n`);
        process.stdout.write(`\nwrote ${options.json}\n`);
    }
    await rm(configDir, { recursive: true, force: true });
};

await main();
