import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { promisify } from "node:util";
import { errorMessage, undefinedIfMissing } from "@intentic/base/errors";
import type { RunnerCommand, RunnerCommandAttach, RunnerCommandFrame, RunnerCommandStart } from "@intentic/sandbox-contract/protocol/doors/runner-protocol";
import { endSession } from "../seams/session-processes.js";
import { opt } from "../opt.js";
import { createTreePool, measureTree, offloadTreeRoom, treeSlotPath, treesFor, type TreeLease, type TreePool } from "./offload/offload-trees.js";
import { HeldCommand } from "./offload/held-commands.js";
import { expandOutputs, NO_OUTPUTS, type OutputFile, planOutputs } from "./offload/runner-outputs.js";
import { watchSessionPeak } from "./offload/session-memory.js";

/* ONE OFFLOADED LINE, RUN ON THIS RUNNER FOR ITS PARENT (settings `offload`, the parent's offload/ service).

   The code arrives as a snapshot commit of the parent's tree, uncommitted and untracked work included, which this runner
   fetches through the parent's git door into a tree of its own under /history/offload/<repo> (or <repo>~2, ~3: one per
   line running at once, leased from offload-trees.ts). A tree is kept between runs and never cleaned of what git
   ignores, so node_modules, emitted declarations and build caches stay warm: only a
   changed lockfile or manifest reinstalls, and only a changed tree re-runs the repository's own `offload:prepare`
   script (its build outputs, the part of a tree git does not carry). It lives outside /work, so this runner's own
   daemon never reconciles it or checks it after an install.

   The line runs under this runner's own heavy queue, in a session of its own, so a cancel or a timeout ends everything
   it started. Its output streams back as it comes; then the outputs the parent declared come back whole (a built binary,
   rendered frames: runner-outputs.ts); its end carries the exit, every file it changed as a binary patch against the
   snapshot (formatters, a regenerated lock, a fixer's edit), the files it wrote to the variables the parent asked for
   back, and how much memory and time it took (session-memory.ts) and how big its tree is after it, which the parent plans
   the next run of it by: a runner without the disk for another tree that size makes none (offload-trees.ts).

   The run is held here, not by the stream that started it (offload/held-commands.ts): a dropped link leaves it running
   with its tree and its frames, for the parent to read on from where it was once it is back. */

const execFileAsync = promisify(execFile);

// Past this the change is not an edit a command made; it is a build output nobody ignored, and it stays here.
const PATCH_CEILING_BYTES = 32 * 1024 * 1024;
const MB = 1024 * 1024;
const EXPORT_CEILING_BYTES = 8 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 2 * 60 * 60_000;
// The files whose change means the install is stale. Found anywhere in the tree for manifests, at its root for locks.
const LOCKFILES = ["pnpm-lock.yaml", "package-lock.json", "yarn.lock", "bun.lock", "bun.lockb"] as const;
const INSTALLS: Readonly<Record<(typeof LOCKFILES)[number], string>> = {
    "pnpm-lock.yaml": "pnpm install --frozen-lockfile --prefer-offline",
    "package-lock.json": "npm ci --prefer-offline --no-audit --no-fund",
    "yarn.lock": "yarn install --frozen-lockfile",
    "bun.lock": "bun install --frozen-lockfile",
    "bun.lockb": "bun install --frozen-lockfile",
};
const RUNNERS: Readonly<Record<(typeof LOCKFILES)[number], string>> = {
    "pnpm-lock.yaml": "pnpm",
    "package-lock.json": "npm",
    "yarn.lock": "yarn",
    "bun.lock": "bun",
    "bun.lockb": "bun",
};
// Stamps in the offload tree's own git dir: which install and which prepared tree it already has.
const INSTALLED_STAMP = "intentic-offload-installed";
const PREPARED_STAMP = "intentic-offload-prepared";
const PREPARE_SCRIPT = "offload:prepare";

export interface RunnerCommandDeps {
    // Where offload trees live, one per repo.
    readonly offloadRoot: string;
    // The parent's git door for a repo, and the environment that authenticates a fetch through it.
    readonly gitUrl: (repo: string) => string;
    readonly gitEnv: NodeJS.ProcessEnv;
    // Runs a line under this runner's heavy table (agent-terminals.ts queueWhole): its heavy programs queue here as they start.
    readonly queue: (line: string) => Promise<string>;
    // The trees lines run in, leased one per run; by default as many as the runner's memory holds builds for, each new one
    // only where the disk holds it. The daemon's own (runners-slice.ts), which its idle reclaim also reads.
    readonly trees?: TreePool;
    // How long a run nobody follows waits for its parent (held-commands.ts COMMAND_UNFOLLOWED_MS unless a test says).
    readonly unfollowedMs?: number;
    // How much of a run's output it keeps for a parent to read on (held-commands.ts COMMAND_FRAMES_BUDGET_BYTES unless a
    // test says).
    readonly framesBudgetBytes?: number;
}

const gitIn = async (deps: RunnerCommandDeps, cwd: string, args: readonly string[], env: NodeJS.ProcessEnv = {}): Promise<string> => {
    const { stdout } = await execFileAsync("git", [...args], { cwd, env: { ...deps.gitEnv, ...env }, maxBuffer: 256 * 1024 * 1024, encoding: "utf8" });
    return stdout;
};

// A repo's first tree, the one a runner used before trees were pooled.
export const offloadTreeOf = (offloadRoot: string, repo: string): string => treeSlotPath(offloadRoot, repo, 0);

// Ends a line started in a session of its own: the leader too, which endSession spares (it is a job pane's runner
// there), since `bash -c` execs its last command in place and the leader is often the very process to stop.
const endLine = async (pid: number): Promise<void> => {
    try {
        process.kill(pid, "SIGTERM");
    } catch {
        // allow(silent-catch): a leader already gone is what the signal was for
    }
    // allow(silent-catch): a leader already gone or session ended needs no further cleanup
    await endSession(pid).catch(() => false);
    try {
        process.kill(pid, "SIGKILL");
    } catch {
        // allow(silent-catch): likewise; it usually left on the TERM
    }
};

// Runs one setup line in the tree (an install, the prepare script), its output narrated as status; throws on failure.
const setupLine = (cwd: string, line: string, say: (text: string) => void, signal: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
        const child = spawn("bash", ["-c", line], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"] });
        const tail: string[] = [];
        const read = (chunk: Buffer): void => {
            for (const text of chunk.toString("utf8").split("\n")) {
                if (text.trim() !== "") {
                    tail.push(text);
                    tail.splice(0, Math.max(0, tail.length - 20));
                    say(text);
                }
            }
        };
        child.stdout.on("data", read);
        child.stderr.on("data", read);
        const stop = (): void => void (child.pid === undefined ? undefined : endLine(child.pid));
        signal.addEventListener("abort", stop, { once: true });
        // A stop that came while the tree was being made ready fires no listener added after it.
        if (signal.aborted) {
            stop();
        }
        child.on("error", reject);
        child.on("close", (code) => {
            signal.removeEventListener("abort", stop);
            if (code === 0) {
                resolve();
            } else {
                reject(new Error(`\`${line}\` exited ${String(code)}:\n${tail.join("\n")}`));
            }
        });
    });

// The lockfile a tree installs from, at its root, first found.
const lockfileOf = (tree: string): (typeof LOCKFILES)[number] | undefined => LOCKFILES.find((name) => existsSync(join(tree, name)));

const readStamp = async (path: string): Promise<string> => ((await readFile(path, "utf8").catch(undefinedIfMissing)) ?? "").trim();

// Brings the offload tree to the snapshot: fetched through the git door, checked out over whatever the last run left,
// untracked files cleaned but ignored ones kept; then installed and prepared when what they depend on moved.
const prepareTree = async (deps: RunnerCommandDeps, tree: string, input: RunnerCommand, say: (text: string) => void, signal: AbortSignal): Promise<string> => {
    await mkdir(tree, { recursive: true });
    if (!existsSync(join(tree, ".git"))) {
        say(`${input.repo}: first offloaded run here, fetching the whole repository once`);
        await gitIn(deps, tree, ["init", "--quiet"]);
    }
    say(`${input.repo}: fetching the snapshot…`);
    await gitIn(deps, tree, ["fetch", "--no-tags", "--quiet", deps.gitUrl(input.repo), `+${input.ref}:refs/offload/snapshot`]);
    await gitIn(deps, tree, ["checkout", "--force", "--detach", "--quiet", "refs/offload/snapshot"]);
    await gitIn(deps, tree, ["clean", "-fd", "--quiet"]);
    const gitDir = (await gitIn(deps, tree, ["rev-parse", "--absolute-git-dir"])).trim();

    const lockfile = lockfileOf(tree);
    if (lockfile !== undefined) {
        // What an install depends on: the lockfile and every manifest, by their blob ids in the snapshot.
        const listing = await gitIn(deps, tree, ["ls-tree", "-r", "HEAD"]);
        const inputs = listing
            .split("\n")
            .filter((line) => line.endsWith(`\t${lockfile}`) || /(?:^|\/)package\.json$/u.test(line.split("\t")[1] ?? ""))
            .join("\n");
        const installed = await readStamp(join(gitDir, INSTALLED_STAMP));
        if (installed !== inputs || !existsSync(join(tree, "node_modules"))) {
            say(`${input.repo}: installing dependencies (${INSTALLS[lockfile]})…`);
            await setupLine(tree, INSTALLS[lockfile], say, signal);
            await writeFile(join(gitDir, INSTALLED_STAMP), inputs);
        }
        const scripts = (JSON.parse(await readFile(join(tree, "package.json"), "utf8").catch(() => "{}")) as { scripts?: Record<string, string> }).scripts;
        const treeId = (await gitIn(deps, tree, ["rev-parse", "HEAD^{tree}"])).trim();
        if (scripts?.[PREPARE_SCRIPT] !== undefined && (await readStamp(join(gitDir, PREPARED_STAMP))) !== treeId) {
            say(`${input.repo}: preparing what git does not carry (${RUNNERS[lockfile]} run ${PREPARE_SCRIPT})…`);
            await setupLine(tree, `${RUNNERS[lockfile]} run ${PREPARE_SCRIPT}`, say, signal);
            await writeFile(join(gitDir, PREPARED_STAMP), treeId);
        }
    }
    return tree;
};

// Every file the line changed against the snapshot, tracked or new, as a binary patch; ignored files never. Built in a
// scratch index so the tree's own index is untouched.
const changesOf = async (deps: RunnerCommandDeps, tree: string, scratch: string): Promise<string> => {
    const env = { GIT_INDEX_FILE: join(scratch, "index") };
    await gitIn(deps, tree, ["read-tree", "HEAD"], env);
    await gitIn(deps, tree, ["add", "-A"], env);
    return await gitIn(deps, tree, ["diff", "--cached", "--binary", "HEAD"], env);
};

export interface RunningCommands {
    // Starts the line and follows it from its first frame; a runId already held is followed, never started again. `signal`
    // is the stream's own: its end leaves the run running, for `attach`.
    readonly run: (input: RunnerCommandStart, signal?: AbortSignal) => AsyncGenerator<RunnerCommandFrame>;
    // A held run's frames after the first `after`, live until its exit; undefined when none is held by that id.
    readonly attach: (input: RunnerCommandAttach, signal?: AbortSignal) => AsyncGenerator<RunnerCommandFrame> | undefined;
    // The parent has the held run's exit.
    readonly ack: (runId: string) => void;
    // Stops the run; its tree goes back as it ends, unless someone still reads it, then once they read its exit.
    readonly cancel: (runId: string) => void;
}

type ExitFrame = Extract<RunnerCommandFrame, { kind: "exit" }>;

// The tree a run leased, once it has one: released only after its outputs are read.
interface LeaseHolder {
    lease?: TreeLease;
}

// How a run ended before its outputs went back: the exit to send last, and the outputs to send before it.
interface Ending {
    readonly exit: ExitFrame;
    readonly files: readonly OutputFile[];
    readonly missing: readonly string[];
}

const ended = (exit: ExitFrame): Ending => ({ exit, files: [], missing: [] });

interface LineRun {
    readonly code: number;
    readonly signal?: string;
    readonly durationMs: number;
    readonly peakMemoryMb?: number;
}

// The line itself, in the tree, in a session of its own: a cancel ends the line and every group it started (turbo's
// tasks, bun's workers), not just the shell, and everything it started is measured together.
const runLine = async (line: string, cwd: string, env: NodeJS.ProcessEnv, push: (frame: RunnerCommandFrame) => void, signal: AbortSignal): Promise<LineRun> => {
    const startedAt = Date.now();
    const child = spawn("bash", ["-c", line], { cwd, detached: true, stdio: ["ignore", "pipe", "pipe"], env });
    const peak = child.pid === undefined ? undefined : watchSessionPeak(child.pid);
    const decoders = { stdout: new StringDecoder("utf8"), stderr: new StringDecoder("utf8") };
    for (const stream of ["stdout", "stderr"] as const) {
        child[stream].on("data", (chunk: Buffer) => {
            const text = decoders[stream].write(chunk);
            if (text !== "") {
                push({ kind: "output", stream, text });
            }
        });
    }
    const stop = (): void => void (child.pid === undefined ? undefined : endLine(child.pid));
    signal.addEventListener("abort", stop, { once: true });
    // A stop that came while the tree was being made ready (a fetch takes no signal) fires no listener added after it.
    if (signal.aborted) {
        stop();
    }
    const exit = await new Promise<{ code: number; signal?: string }>((resolve) => {
        child.on("error", () => resolve({ code: 127 }));
        child.on("close", (code, killed) => resolve(killed === null ? { code: code ?? 1 } : { code: 128 + 15, signal: killed }));
    });
    signal.removeEventListener("abort", stop);
    const durationMs = Date.now() - startedAt;
    const peakMemoryMb = peak?.stop();
    // The line is back, so nothing it started should outlive it here either.
    if (child.pid !== undefined) {
        // allow(silent-catch): a process already exited needs no further session cleanup
        await endSession(child.pid).catch(() => false);
    }
    return { ...exit, durationMs, ...opt("peakMemoryMb", peakMemoryMb) };
};

// What the line left: every file it changed as a patch, the files it wrote to the exported variables, and the outputs it
// was asked for, still on disk to be read once the exit is decided.
const endingOf = async (
    deps: RunnerCommandDeps,
    input: RunnerCommand,
    tree: string,
    scratch: string,
    exported: Readonly<Record<string, string>>,
    line: LineRun,
    lease: Pick<TreeLease, "measured">,
    say: (text: string) => void,
    signal: AbortSignal,
): Promise<Ending> => {
    const patch = await changesOf(deps, tree, scratch);
    const files: Record<string, string> = {};
    for (const [name, path] of Object.entries(exported)) {
        const bytes = await readFile(path).catch(undefinedIfMissing);
        if (bytes !== undefined && bytes.length <= EXPORT_CEILING_BYTES) {
            files[name] = bytes.toString("base64");
        }
    }
    const tooBig = Buffer.byteLength(patch) > PATCH_CEILING_BYTES;
    if (tooBig) {
        say(`the line changed ${String(Math.round(Buffer.byteLength(patch) / 1024 / 1024))} MB of tracked files; too much to be an edit, so it stays on this runner`);
    }
    const outputs = input.outputs.length === 0 ? { files: [], missing: [] } : await expandOutputs(tree, input.outputs);
    // What another tree of this work would grow to, kept for the next job here (offload-trees.ts) and sent to the
    // parent's profile.
    const treeBytes = await measureTree(tree);
    if (treeBytes !== undefined) {
        await lease.measured(treeBytes);
    }
    const stopped = signal.aborted ? `stopped: ${String((signal.reason as Error | undefined)?.message ?? "cancelled")}` : undefined;
    const exit: ExitFrame = {
        kind: "exit",
        ran: true,
        code: line.code,
        ...opt("signal", line.signal),
        ...opt("failure", stopped),
        ...opt("patchBase64", patch !== "" && !tooBig ? Buffer.from(patch).toString("base64") : undefined),
        files,
        durationMs: line.durationMs,
        ...opt("peakMemoryMb", line.peakMemoryMb),
        ...opt("treeDiskMb", treeBytes === undefined ? undefined : Math.round(treeBytes / MB)),
    };
    return { exit, files: outputs.files, missing: outputs.missing };
};

// The exit as sent: what it was, with the outputs that never came back named.
const finalExit = (done: Ending, tooBig: readonly string[]): ExitFrame => ({
    ...done.exit,
    ...opt("missing", done.missing.length === 0 ? undefined : [...done.missing]),
    ...opt("tooBig", tooBig.length === 0 ? undefined : [...tooBig]),
});

export const createRunnerCommands = (deps: RunnerCommandDeps): RunningCommands => {
    const held = new Map<string, HeldCommand>();
    const trees = deps.trees ?? createTreePool(deps.offloadRoot, treesFor(), offloadTreeRoom(deps.offloadRoot));

    // Leases a tree, brings it to the snapshot, runs the line and reads what it left. Never throws: every way it ends is
    // an Ending.
    const execute = async (input: RunnerCommand, scratch: string, holder: LeaseHolder, push: (frame: RunnerCommandFrame) => void, signal: AbortSignal): Promise<Ending> => {
        const say = (text: string): void => push({ kind: "status", text });
        let tree: string;
        let lease: TreeLease;
        try {
            lease = await trees.acquire(input.repo, signal, say, input.diskMb === undefined ? undefined : input.diskMb * MB);
            holder.lease = lease;
            tree = await prepareTree(deps, lease.tree, input, say, signal);
        } catch (error) {
            const failure = signal.aborted ? `stopped: ${errorMessage(signal.reason)}` : errorMessage(error);
            return ended({ kind: "exit", code: 1, failure, ran: false, files: {} });
        }
        try {
            const exported = Object.fromEntries(input.exports.map((name) => [name, join(scratch, `export-${name}`)]));
            const line = await deps.queue(input.command);
            say(`running \`${input.label}\` here`);
            const result = await runLine(line, join(tree, input.cwd), { ...process.env, ...input.env, ...exported }, push, signal);
            return await endingOf(deps, input, tree, scratch, exported, result, lease, say, signal);
        } catch (error) {
            return ended({ kind: "exit", code: 1, failure: errorMessage(error), ran: true, files: {} });
        }
    };

    // The line, then what it left and the outputs that go back. Never throws: every way it ends is an exit.
    const ending = async (input: RunnerCommand, scratch: Promise<string>, holder: LeaseHolder, command: HeldCommand) => {
        const stop = command.controller.signal;
        try {
            const done = await execute(input, await scratch, holder, command.push, stop);
            const plan = done.files.length === 0 || stop.aborted ? NO_OUTPUTS : await planOutputs(done.files, input.have, stop);
            return { plan, exit: finalExit(done, plan.tooBig) };
        } catch (error) {
            return { plan: NO_OUTPUTS, exit: ended({ kind: "exit", code: 1, failure: errorMessage(error), ran: false, files: {} }).exit };
        }
    };

    const run = (input: RunnerCommandStart, signal?: AbortSignal): AsyncGenerator<RunnerCommandFrame> => {
        const already = held.get(input.runId);
        if (already !== undefined) {
            return already.follow(0, signal);
        }
        const holder: LeaseHolder = {};
        const scratch = mkdtemp(join(tmpdir(), "offload-"));
        // The tree is released and the scratch removed only once nobody needs what the run left, so the next run cannot
        // check out over outputs still to be read, whichever way this one ends.
        const command = new HeldCommand(
            input.reattach === true,
            async () => {
                clearTimeout(timer);
                held.delete(input.runId);
                holder.lease?.release();
                // allow(silent-catch): a scratch folder never made has nothing to remove
                const dir = await scratch.catch(() => undefined);
                if (dir !== undefined) {
                    await rm(dir, { recursive: true, force: true });
                }
            },
            deps.unfollowedMs,
            deps.framesBudgetBytes,
        );
        held.set(input.runId, command);
        const timer = setTimeout(() => command.controller.abort(new Error("timed out")), input.timeoutMs ?? DEFAULT_TIMEOUT_MS);
        timer.unref();
        // The timeout is the line's: what it left goes back however long a dropped link holds the reading.
        void ending(input, scratch, holder, command).then((end) => {
            clearTimeout(timer);
            command.end(end);
        });
        return command.follow(0, signal);
    };

    return {
        run,
        attach: (input, signal) => held.get(input.runId)?.follow(input.after, signal),
        ack: (runId) => held.get(runId)?.ack(),
        cancel: (runId) => held.get(runId)?.cancel(new Error("cancelled")),
    };
};
