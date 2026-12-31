import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import {
    heldImage,
    type Judged,
    judge,
    lineOf,
    overlaidImage,
    partsEnv,
    passes,
    removeAbandonedRuns,
    removeRun,
    versionIn,
} from "@intentic/testing/sandbox-box";
import { type Bench, type FaultCase, seconds } from "./case.js";
import { agentsAtWork } from "./cases/agents-at-work.js";
import { bootGitHangs } from "./cases/boot-git-hangs.js";
import { daemonFrozen, daemonKilled } from "./cases/daemon.js";
import { diskFull } from "./cases/disk-full.js";
import { engineKilled } from "./cases/engine.js";
import { EXTENSION_CASES } from "./cases/extensions.js";
import { daemonKilledMidway, filesdKilled, shareHangs } from "./cases/files.js";
import { forkLoop } from "./cases/fork-loop.js";
import { lostList } from "./cases/lost-list.js";
import { MEMORY_CASES } from "./cases/memory-hog.js";
import { netdKilled } from "./cases/netd-killed.js";
import { PROGRAM_SWITCH_CASES } from "./cases/program-switch.js";
import { slowSync } from "./cases/slow-sync.js";
import { agentsTmuxKilled, tmuxKilled } from "./cases/tmux-killed.js";
import { partsOn, type RebuiltPart } from "./parts.js";

const RELEASED = "ghcr.io/intentic/sandbox:stable";

const USAGE = `e2e:faults [case...] [--image <ref>] [--checkout] [--parts <list>] [--jobs <n>] [--json <file>] [--list]

  Breaks one thing at a time in throwaway sandboxes and says what else stopped. Fails when something stopped that is
  stated to go on, and when something stated to fail holds. No case named runs them all.

  --image <ref>    the sandbox image to break (${RELEASED}, or FAULTS_IMAGE)
  --checkout       runs this checkout's built daemon and netd over the image's own, as a dev sandbox does
  --parts <list>   rebuilt parts to switch: -name keeps one off, none all of them, name switches one on (or FAULTS_PARTS)
  --jobs <n>       cases at once (4); the ones that time something always run alone
  --json <file>    what every check found, as data
`;

const ALL: readonly FaultCase[] = [
    ...EXTENSION_CASES,
    bootGitHangs,
    daemonFrozen,
    daemonKilled,
    agentsAtWork,
    daemonKilledMidway,
    netdKilled,
    filesdKilled,
    shareHangs,
    tmuxKilled,
    agentsTmuxKilled,
    engineKilled,
    ...MEMORY_CASES,
    forkLoop,
    diskFull,
    lostList,
    slowSync,
    ...PROGRAM_SWITCH_CASES,
];

interface Result {
    readonly name: string;
    readonly passed: boolean;
    readonly line: string;
    readonly ms: number;
    readonly checks: readonly Judged[];
    /** Why nothing was found out: the case could not set its fault up. */
    readonly error?: string;
}

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
    const index = args.indexOf(name);
    return index === -1 ? undefined : args.splice(index, 2)[1];
};
const has = (name: string): boolean => {
    const index = args.indexOf(name);
    return index !== -1 && args.splice(index, 1).length === 1;
};
const refuse = (why: string): never => {
    process.stderr.write(`${why}\n\n${USAGE}`);
    process.exit(2);
};

if (has("--help")) {
    process.stdout.write(USAGE);
    process.exit(0);
}
if (has("--list")) {
    process.stdout.write(`${ALL.map(({ name, breaks }) => `${name}: ${breaks}`).join("\n")}\n`);
    process.exit(0);
}
const asked = flag("--image") ?? process.env["FAULTS_IMAGE"] ?? RELEASED;
const parts = flag("--parts") ?? process.env["FAULTS_PARTS"] ?? "";
const jobs = Number(flag("--jobs") ?? "4");
const jsonFile = flag("--json");
const checkout = has("--checkout");
let on: ReadonlySet<RebuiltPart> = new Set();
try {
    on = partsOn(parts);
} catch (error) {
    refuse(error instanceof Error ? error.message : String(error));
}
const unknown = args.filter((name) => !ALL.some((one) => one.name === name));
if (unknown.length > 0 || !Number.isInteger(jobs) || jobs < 1) {
    refuse(
        unknown.length > 0
            ? `no case is called ${unknown.join(", ")}; there are ${ALL.map(({ name }) => name).join(", ")}`
            : "--jobs takes a whole number",
    );
}
const chosen = args.length === 0 ? ALL : ALL.filter(({ name }) => args.includes(name));

const run = randomBytes(3).toString("hex");
// Each case is a run of its own to Docker, so its sandboxes go as soon as it is over.
const labels = new Set([run]);
const cleanUp = async (): Promise<void> => {
    for (const label of [...labels].toReversed()) {
        await removeRun(label);
    }
};
const interruption = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
        interruption.abort();
        void cleanUp().finally(() => process.exit(130));
    });
}

// A fault that could not be set up is tried once more: a loaded engine is no news about the sandbox. A verdict never is.
const TRIES = 2;

const runCase = async (one: FaultCase, image: string): Promise<Result> => {
    const from = Date.now();
    let error = "";
    for (let tries = 1; tries <= TRIES && !interruption.signal.aborted; tries += 1) {
        const bench: Bench = { image, run: `${run}-${one.name}-${String(tries)}`, env: partsEnv(parts) };
        labels.add(bench.run);
        try {
            const checks = judge(one.checks, await one.run(bench), on);
            return { name: one.name, passed: passes(checks), line: lineOf(one, checks, on), ms: Date.now() - from, checks };
        } catch (thrown) {
            error = thrown instanceof Error ? thrown.message : String(thrown);
        } finally {
            await removeRun(bench.run).then(() => labels.delete(bench.run));
        }
    }
    return { name: one.name, passed: false, line: `? ${one.name}, ${one.breaks}. NOT FOUND OUT: ${error}`, ms: Date.now() - from, checks: [], error };
};

const report = (result: Result): Result => {
    process.stdout.write(`${result.line} [${seconds(result.ms)}]\n`);
    return result;
};

const runAll = async (image: string): Promise<readonly Result[]> => {
    const results: Result[] = [];
    const together = chosen.filter(({ alone }) => alone !== true);
    const worker = async (): Promise<void> => {
        for (let one = together.shift(); one !== undefined && !interruption.signal.aborted; one = together.shift()) {
            results.push(report(await runCase(one, image)));
        }
    };
    await Promise.all(Array.from({ length: jobs }, worker));
    for (const one of chosen.filter(({ alone }) => alone === true)) {
        results.push(report(await runCase(one, image)));
    }
    return chosen.map(({ name }) => results.find((result) => result.name === name)!);
};

const publish = (heading: string, results: readonly Result[]): void => {
    const file = process.env["GITHUB_STEP_SUMMARY"];
    if (file !== undefined && file !== "") {
        appendFileSync(file, `### ${heading}\n\n${results.map(({ line }) => `- ${line}`).join("\n")}\n\n`);
    }
};

let failed = 1;
try {
    await removeAbandonedRuns();
    const held = await heldImage(asked);
    const image = checkout ? await overlaidImage(held, repoRoot(import.meta.dirname), run) : held;
    const version = await versionIn(image, run);
    const heading = `faults in ${asked} (${version})${checkout ? " with this checkout's daemon" : ""}${parts === "" ? "" : `, parts: ${parts}`}`;
    process.stdout.write(`${heading}\n`);
    const results = await runAll(image);
    failed = results.filter(({ passed }) => !passed).length;
    if (jsonFile !== undefined) {
        mkdirSync(dirname(jsonFile), { recursive: true });
        writeFileSync(
            jsonFile,
            `${JSON.stringify({ image: asked, version, checkout, parts: [...on], passed: failed === 0, cases: results }, undefined, 4)}\n`,
        );
    }
    publish(heading, results);
    process.stdout.write(`${failed === 0 ? "every case is as stated" : `${String(failed)} of ${String(results.length)} cases are not as stated`}\n`);
} finally {
    await cleanUp();
}
process.exit(failed === 0 ? 0 : 1);
