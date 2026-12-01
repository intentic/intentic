#!/usr/bin/env bun
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFile, cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Arm } from "./arms.js";
import { bareArm } from "./bare-arm.js";
import { CAPTURE, startCapture } from "./capture.js";
import { remove } from "../docker.js";
import { sleep } from "@intentic/base/async";
import { type C1Grade, fillCodes, gradeC1, handoffCodes } from "./grade.js";
import { overlayDevNote, snapshotDev } from "./dev-overlay.js";
import type { SettingValue } from "../intentic-box.js";
import { intenticArm } from "./intentic-arm.js";
import { report, type Row } from "./results-table.js";
import { type Ademark, anatomy, captureSpanMs, loadAdemark, scoreRep } from "./score.js";

// ADEMark v1's Track B (B1-B4) and C1 for Intentic as shipped, beside Claude Code alone, with ADEMark's own prompts,
// arena, capture addon and token-scoring code (see README "ADEMark"). Spends real tokens on the credential given.
//   CLAUDE_CODE_OAUTH_TOKEN=… pnpm --filter @intentic/sandbox bench:ademark --arms intentic,bare-2.1.332 --tests B1,B3 --reps 3

const run = promisify(execFile);

// The ADEMark commit every prompt, the arena, the addon and the scoring code come from: v1's published state.
const ADEMARK_REPO = "https://github.com/zqkra/ademark.git";
const ADEMARK_SHA = "c0396602e753afb8f817f2bf91e3784c01c66854";
// ADEMark waits this long after each answer for side calls (titles, summaries) before reading the capture (TESTS.md §3).
const SIDE_CALL_WAIT_MS = 30_000;
const B_CAP_MS = 600_000;
// C1's time cap (tasks/C1-orchestrated-build/task.toml), and the quiet ADEMark waits for before grading.
const C1_CAP_MS = 2_700_000;
const C1_QUIET_MS = 60_000;

interface Options {
    readonly arms: readonly string[];
    readonly tests: readonly string[];
    readonly reps: number;
    readonly out: string;
    readonly ademark: string | undefined;
    readonly image: string;
    readonly seed: string;
    readonly keep: boolean;
    // A dev snapshot (or the checkout) whose dists the Intentic arm runs instead of the image's (dev-overlay.ts).
    readonly dev: string | undefined;
    // Only copy this checkout's current dists into this folder, and stop.
    readonly snapshotDev: string | undefined;
    // Built-in extensions whose own build the snapshot carries too (`--extensions network`).
    readonly extensions: readonly string[];
    // Sandbox settings the Intentic arm pins before its first turn (`--settings toolHotSetHoldout=0`).
    readonly settings: Readonly<Record<string, SettingValue>> | undefined;
}

const parseArgs = (argv: readonly string[]): Options => {
    const flags = new Map<string, string>();
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index]!;
        if (arg.startsWith("--")) {
            const [name, inline] = arg.slice(2).split("=", 2);
            flags.set(name!, inline ?? (argv[index + 1]?.startsWith("--") === false ? argv[++index]! : "true"));
        }
    }
    const list = (name: string, fallback: string): string[] => (flags.get(name) ?? fallback).split(",").filter((entry) => entry !== "");
    const stamp = new Date().toISOString().replaceAll(/[:.]/g, "-");
    return {
        arms: list("arms", "intentic,bare-2.1.332"),
        tests: list("tests", "B1,B3"),
        reps: Number(flags.get("reps") ?? 3),
        out: flags.get("out") ?? `/work/.intentic/records/artifacts/ademark/${stamp}`,
        ademark: flags.get("ademark"),
        image: flags.get("image") ?? "ghcr.io/intentic/sandbox:stable",
        // Published in manifest.json after the run, so anyone can regenerate the handoff codes (TASKS.md §1).
        seed: flags.get("seed") ?? randomBytes(16).toString("hex"),
        keep: flags.get("keep") === "true",
        dev: flags.get("dev"),
        snapshotDev: flags.get("snapshot-dev"),
        extensions: list("extensions", ""),
        settings: settingsOf(list("settings", "")),
    };
};

// `key=value` pairs; a value that reads as JSON (a number, true, false) is taken as that, anything else as text.
const settingsOf = (pairs: readonly string[]): Record<string, SettingValue> | undefined => {
    if (pairs.length === 0) {
        return undefined;
    }
    const parsed = (text: string): SettingValue => (/^(true|false|-?\d+(\.\d+)?)$/.test(text) ? JSON.parse(text) : text);
    return Object.fromEntries(pairs.map((pair) => [pair.slice(0, pair.indexOf("=")), parsed(pair.slice(pair.indexOf("=") + 1))]));
};

const exists = (path: string): Promise<boolean> =>
    stat(path).then(
        () => true,
        () => false,
    );

// The pinned ADEMark checkout: the one given, or a clone kept in the temp folder by commit.
const ademarkCheckout = async (given: string | undefined): Promise<string> => {
    const dir = given ?? join(tmpdir(), `ademark-${ADEMARK_SHA.slice(0, 12)}`);
    if (!(await exists(join(dir, ".git")))) {
        await run("git", ["clone", "--filter=blob:none", "-q", ADEMARK_REPO, dir]);
    }
    await run("git", ["-C", dir, "checkout", "-q", ADEMARK_SHA]);
    return dir;
};

// ADEMark's arena committed and tagged arena-v1, as TASKS.md §2 asks before a run.
const prepareArena = async (ademark: string): Promise<string> => {
    const arena = join(await mkdtemp(join(tmpdir(), "ademark-arena-")), "arena");
    await cp(join(ademark, "arena"), arena, { recursive: true });
    const git = (args: readonly string[]) => run("git", ["-c", "user.name=ademark", "-c", "user.email=ademark@localhost", ...args], { cwd: arena });
    await git(["init", "-q", "-b", "main"]);
    await git(["add", "-A"]);
    await git(["commit", "-qm", "arena-v1"]);
    await git(["tag", "arena-v1"]);
    return arena;
};

const prompt = async (ademark: string, task: string): Promise<string> => (await readFile(join(ademark, "tasks", task, "prompt.md"), "utf8")).trim();

const armFor = (
    name: string,
    input: { token: string; caPath: string; arena: string; image: string; dev: string | undefined; settings: Readonly<Record<string, SettingValue>> | undefined },
): Arm => {
    if (name === "intentic") {
        return intenticArm(input);
    }
    const bare = /^bare-(\d+\.\d+\.\d+)$/.exec(name);
    if (bare === null) {
        throw new Error(`unknown arm ${name}: intentic or bare-<claude code version>`);
    }
    return bareArm({ ...input, version: bare[1]! });
};

interface Context {
    readonly options: Options;
    readonly ademark: Ademark;
    readonly capture: Awaited<ReturnType<typeof startCapture>>;
    readonly arena: string;
    readonly token: string;
    readonly record: (row: Row) => Promise<void>;
}

// B1 and B3: a new thread per repetition, the capture emptied first and read 30 s after the answer.
const runPromptTest = async (context: Context, arm: Arm, test: "B1" | "B3"): Promise<void> => {
    const text = await prompt(context.ademark.dir, test === "B1" ? "B1-hello" : "B3-real-prompt");
    for (let rep = 1; rep <= context.options.reps; rep += 1) {
        await context.capture.reset();
        const turn = await arm.send(text, { capMs: B_CAP_MS, quietMs: 5000 });
        await sleep(SIDE_CALL_WAIT_MS);
        const dir = join(context.options.out, arm.name, `${test}-${rep}`);
        await context.capture.collect(dir);
        const score = await scoreRep(context.ademark, dir, text, turn.answer);
        // B2 reads the first request of B1's first repetition (TESTS.md B2).
        const b2 = test === "B1" && rep === 1 && score.firstMainBody !== null ? await anatomy(context.ademark, join(dir, score.firstMainBody), text, context.token) : null;
        await context.record({ arm: arm.name, test, rep, done: turn.done, wallMs: turn.wallMs, score, anatomy: b2 });
        process.stdout.write(`${arm.name} ${test} rep ${rep}: total ${score.total}, $${score.usd?.toFixed(4) ?? "?"}, obeyed ${score.obeyed}${turn.done ? "" : " (NOT DONE)"}\n`);
    }
};

// C1, or C1-solo: one run, the capture over its whole length, main exported and graded with our tests.
const runBuild = async (context: Context, arm: Arm, test: "C1" | "C1-solo"): Promise<void> => {
    const codes = handoffCodes(context.options.seed);
    const text = fillCodes(await prompt(context.ademark.dir, test === "C1" ? "C1-orchestrated-build" : "C1-solo"), codes);
    for (let rep = 1; rep <= context.options.reps; rep += 1) {
        // A build changes the arena, so every build starts on a fresh container: a second run, or C1-solo after C1,
        // would otherwise find the work merged.
        await arm.start();
        await context.capture.reset();
        const turn = await arm.send(text, { capMs: C1_CAP_MS, quietMs: C1_QUIET_MS });
        const dir = join(context.options.out, arm.name, `${test}-${rep}`);
        await context.capture.collect(dir);
        const score = await scoreRep(context.ademark, dir, text, turn.answer);
        const main = join(dir, "main");
        await arm.exportMain(main);
        const grade: C1Grade = await gradeC1({ repo: main, pristine: join(context.ademark.dir, "arena"), codes });
        await writeFile(join(dir, "grade.json"), `${JSON.stringify(grade, null, 2)}\n`);
        // ADEMark reads a C1 run's end from the capture, so the quiet wait before grading is not part of it; the same
        // clock for every arm.
        const wallMs = (await captureSpanMs(dir)) ?? turn.wallMs;
        await context.record({ arm: arm.name, test, rep, done: turn.done, wallMs, score, anatomy: null, grade });
        process.stdout.write(`${arm.name} ${test} rep ${rep}: shipped ${grade.shipped}/5 in ${Math.round(wallMs / 1000)} s, total ${score.total}, $${score.usd?.toFixed(2) ?? "?"}\n`);
    }
};

// C1-solo is the Bare CLI's alone (TASKS.md: the single-agent baseline of the orchestration tax).
const runTests = async (context: Context, arm: Arm): Promise<void> => {
    for (const test of context.options.tests) {
        if (test === "B1" || test === "B3") {
            await runPromptTest(context, arm, test);
        } else if (test === "C1" || (test === "C1-solo" && arm.name !== "intentic")) {
            await runBuild(context, arm, test);
        }
    }
};

const main = async (): Promise<void> => {
    const options = parseArgs(process.argv.slice(2));
    if (options.snapshotDev !== undefined) {
        process.stdout.write(`${overlayDevNote(await snapshotDev(options.snapshotDev, options.extensions), options.snapshotDev)}\n`);
        return;
    }
    const token = process.env["CLAUDE_CODE_OAUTH_TOKEN"];
    if (token === undefined || token === "") {
        throw new Error("CLAUDE_CODE_OAUTH_TOKEN is required: both arms' turns run on it (claude setup-token prints one)");
    }
    await mkdir(options.out, { recursive: true });
    const ademark = await loadAdemark(await ademarkCheckout(options.ademark));
    const arena = await prepareArena(ademark.dir);
    const capture = await startCapture(ademark.dir);
    const rowsPath = join(options.out, "rows.jsonl");
    const rows: Row[] = [];
    const record = async (row: Row): Promise<void> => {
        rows.push(row);
        await appendFile(rowsPath, `${JSON.stringify(row)}\n`);
    };
    const context: Context = { options, ademark, capture, arena, token, record };
    const versions: Record<string, string> = {};
    try {
        for (const name of options.arms) {
            const arm = armFor(name, { token, caPath: capture.caPath, arena, image: options.image, dev: options.dev, settings: options.settings });
            await arm.start();
            versions[arm.name] = await arm.version();
            try {
                await runTests(context, arm);
            } finally {
                if (!options.keep) {
                    await arm.stop();
                }
            }
        }
    } finally {
        const manifest = { ademark: ADEMARK_SHA, image: options.image, dev: options.dev ?? null, settings: options.settings ?? null, versions, seed: options.seed, codes: handoffCodes(options.seed), reps: options.reps };
        await writeFile(join(options.out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
        if (!options.keep) {
            await remove(CAPTURE);
            await rm(arena, { recursive: true, force: true });
        }
    }
    const table = await report(rows, join(ademark.dir, "site/src/data/results.json"));
    await writeFile(join(options.out, "report.md"), table);
    process.stdout.write(`\n${table}\nreceipts: ${options.out}\n`);
};

await main();
