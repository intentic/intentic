#!/usr/bin/env node
// What the browser tools cost an agent's context, with no model in the loop: each fixture task's reference solution
// (browser-scripts.ts) played through the sandbox's real browser router and @playwright/mcp backend, every answer's
// size recorded, and the task graded by the fixture site's own record (browser-fixture-site.ts). Deterministic, so two
// runs differ only where the tools did: run it before and after a browser-tool change and compare.
// pnpm --filter @intentic/sandbox bench:browser-cost
// pnpm --filter @intentic/sandbox bench:browser-cost --tasks canvas,long-page --toolset today --json /tmp/cost.json
// Needs the sandbox's Chromium (and Xvfb, else it runs headless); spends no model allowance.

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sleep } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { opt } from "../src/opt.js";
import { browserOutputDir } from "../src/browser/cast/browser-artifacts.js";
import { type RoutedAnswer, startBenchBrowser } from "./browser-bench-router.js";
import { FIXTURE_TASKS } from "./browser-fixture-tasks.js";
import { startFixtureSite, writeUploadFile } from "./browser-fixture-site.js";
import { REFERENCE_SCRIPTS, TOOLSETS, type ToolsetName } from "./browser-scripts.js";

interface CallRecord {
    readonly tool: string;
    readonly chars: number;
    readonly tokens: number;
    readonly images: number;
    readonly isError: boolean;
    readonly ms: number;
    // The start of a failed answer, so a failure reads without a re-run.
    readonly error?: string;
}

interface TaskCost {
    readonly task: string;
    readonly title: string;
    readonly solved: boolean;
    readonly detail: string;
    readonly calls: readonly CallRecord[];
    readonly chars: number;
    readonly tokens: number;
    // The single largest answer, in tokens: what one call can cost on its own.
    readonly peak: number;
    readonly failures: number;
    readonly wallMs: number;
    // Why the script stopped early, if it did (a ref it could not find, a tool error it could not get past).
    readonly scriptError?: string;
}

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
    const at = args.indexOf(`--${name}`);
    return at === -1 ? undefined : args[at + 1];
};
const isToolset = (name: string): name is ToolsetName => Object.hasOwn(TOOLSETS, name);
const toolsetName = flag("toolset") ?? "today";
if (!isToolset(toolsetName)) {
    process.stderr.write(`unknown toolset "${toolsetName}", expected: ${Object.keys(TOOLSETS).join(", ")}\n`);
    process.exit(1);
}
const wanted = flag("tasks")?.split(",") ?? FIXTURE_TASKS.map((task) => task.id);
const hasScript = (id: string): id is keyof typeof REFERENCE_SCRIPTS => Object.hasOwn(REFERENCE_SCRIPTS, id);
const scriptOf = (id: string) => (hasScript(id) ? REFERENCE_SCRIPTS[id] : undefined);

const root = await mkdtemp(join(tmpdir(), "browser-cost-"));
// Under the browser's output directory: the one place @playwright/mcp lets a page upload from.
const site = await startFixtureSite({ uploadFile: await writeUploadFile(join(browserOutputDir(root), "fixtures")) });

const runTask = async (id: string): Promise<TaskCost> => {
    const task = FIXTURE_TASKS.find((each) => each.id === id);
    const script = scriptOf(id);
    if (task === undefined || script === undefined) {
        throw new Error(`no fixture task or reference script "${id}"; there are: ${FIXTURE_TASKS.map((each) => each.id).join(", ")}`);
    }
    // A fresh browser per task, so no task inherits another's tabs, cookies or page.
    const browser = await startBenchBrowser(root);
    const calls: CallRecord[] = [];
    const started = Date.now();
    let scriptError: string | undefined;
    const call = async (tool: string, input: Parameters<typeof browser.call>[1]): Promise<RoutedAnswer> => {
        const answer = await browser.call(tool, input);
        calls.push({
            tool,
            chars: answer.chars,
            tokens: answer.tokens,
            images: answer.images,
            isError: answer.isError,
            ms: answer.ms,
            ...opt("error", answer.isError ? answer.text.slice(0, 300) : undefined),
        });
        return answer;
    };
    try {
        await script({ act: TOOLSETS[toolsetName](call), site });
        // A page reports with a fetch that can land just after the click that sent it.
        for (let waited = 0; site.completions(id).length === 0 && waited < 2000; waited += 100) {
            await sleep(100);
        }
    } catch (error) {
        scriptError = errorMessage(error);
    } finally {
        browser.close();
    }
    const graded = site.grade(id);
    return {
        task: id,
        title: task.title,
        solved: graded.solved,
        detail: graded.detail,
        calls,
        chars: calls.reduce((sum, each) => sum + each.chars, 0),
        tokens: calls.reduce((sum, each) => sum + each.tokens, 0),
        peak: Math.max(0, ...calls.map((each) => each.tokens)),
        failures: calls.filter((each) => each.isError).length,
        wallMs: Date.now() - started,
        ...opt("scriptError", scriptError),
    };
};

const pad = (value: string | number, width: number): string => String(value).padEnd(width);
const short = (value: number): string => (value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value));

const results: TaskCost[] = [];
process.stdout.write(`browser-cost · toolset ${toolsetName} · ${wanted.length} task(s) · fixtures at ${site.urls.origin}\n\n`);
process.stdout.write(`${pad("task", 14)}${pad("done", 6)}${pad("calls", 7)}${pad("fail", 6)}${pad("chars", 9)}${pad("tokens", 9)}${pad("peak", 8)}${pad("wall", 7)}detail\n`);
try {
    for (const id of wanted) {
        const result = await runTask(id);
        results.push(result);
        process.stdout.write(
            `${pad(id, 14)}${pad(result.solved ? "yes" : "NO", 6)}${pad(result.calls.length, 7)}${pad(result.failures, 6)}${pad(short(result.chars), 9)}${pad(short(result.tokens), 9)}${pad(short(result.peak), 8)}${pad(`${(result.wallMs / 1000).toFixed(1)}s`, 7)}${result.detail}${result.scriptError === undefined ? "" : ` · script stopped: ${result.scriptError}`}\n`,
        );
    }
} finally {
    await site.close();
    await rm(root, { recursive: true, force: true });
}

const total = (of: (result: TaskCost) => number): number => results.reduce((sum, result) => sum + of(result), 0);
process.stdout.write(
    `${"-".repeat(90)}\n${pad("total", 14)}${pad(`${results.filter((result) => result.solved).length}/${results.length}`, 6)}${pad(total((result) => result.calls.length), 7)}${pad(total((result) => result.failures), 6)}${pad(short(total((result) => result.chars)), 9)}${pad(short(total((result) => result.tokens)), 9)}\n`,
);
process.stdout.write("\ntokens: estimated tokens of every tool answer the script read (text estimate + images at the API's billing), the context browsing adds.\n");
process.stdout.write("\nper call:\n");
for (const result of results) {
    process.stdout.write(`  ${pad(result.task, 14)}${result.calls.map((each) => `${each.tool.replace("browser_", "")} ${short(each.tokens)}${each.isError ? "!" : ""}`).join(" → ")}\n`);
}
const out = flag("json");
if (out !== undefined) {
    await writeFile(out, `${JSON.stringify({ toolset: toolsetName, results }, undefined, 2)}\n`);
    process.stdout.write(`\nwrote ${out}\n`);
}
