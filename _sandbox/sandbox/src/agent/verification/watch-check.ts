import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type IsolationPlan, startAnchor, type TurnIsolation } from "../../conversations/worktrees/isolation.js";
import { namespaceTargetOf, nsenterArgv } from "../../workload/namespace-entry.js";
import { jailPlanOf, sandboxEnv } from "../../conversations/worktrees/turn-sandbox.js";
import { redirectCommand } from "../../conversations/worktrees/worktree-redirect.js";
import { runCheck } from "../../workload/run-check.js";
import { readJobEnd } from "../tools/jobs/job-end.js";
import { errorMessage } from "@intentic/base/errors";

// A watch check runs in the world its arming turn saw: that turn's namespace rebuilt, or its paths rewritten likewise.

// A check killed at this deadline, in ms, is a failed check, not a stuck watch.
const CHECK_TIMEOUT_MS = 60_000;
// Characters of output a check reports, from the end.
const OUTPUT_TAIL = 3_000;
// Bytes captured per stream before capture stops.
const MAX_CAPTURE = 1024 * 1024;

/** An isolated conversation's worktree, whether its namespace is fenced, and to which folders. */
export interface WatchPlacement {
    readonly worktree: string;
    readonly fenced: boolean;
    // Absent on a watch armed before the folders were recorded: read as a fence naming nothing, the narrowest it could be.
    readonly fence?: readonly string[] | undefined;
}

export interface CheckResult {
    // Undefined when the check was killed at its deadline or never started.
    readonly exitCode: number | undefined;
    readonly output: string;
    // Why the check cannot run at all, which is never "still waiting".
    readonly broken?: string;
    // Set beside `broken` when it was the machine that failed this check (its environment did not come up, or the shell did
    // not start), not something the watch names that is gone: a later check may run (watch-record.ts verdictOf).
    readonly mayPass?: true;
}

export interface CheckOptions {
    readonly cwd: string;
    readonly env: Readonly<Record<string, string>>;
    // The conversation that armed the watch: the check and all it starts carry its name (run-check.ts `owner`).
    readonly owner?: string | undefined;
    readonly placement?: WatchPlacement;
    // The dir of the background job whose end is the condition (watch-record.ts checkOptions): read by the daemon itself,
    // in place of the command.
    readonly job?: string;
}

export type RunCheck = (command: string, options: CheckOptions) => Promise<CheckResult>;

// The arguments to `bash` that run a check. 2026-11-17, after the shinobi-society audit: a check that wrote its progress
// with `> /dev/stderr` failed on "No such device or address", since Node hands a child its streams as a socket pair and
// /dev/stdout and /dev/stderr cannot reopen a socket. The check now runs behind bash's own `| cat`, a real pipe they
// can reopen, its two streams arriving as one in the order written; its status is still its own, not cat's.
const PIPED = 'bash -lc "$1" 2>&1 | cat; exit "${PIPESTATUS[0]}"';
const checkArgs = (command: string): readonly string[] => ["-c", PIPED, "watch-check", command];

const tailOf = (stdout: string, stderr: string): string => `${stdout}${stderr === "" ? "" : `\n${stderr}`}`.trim().slice(-OUTPUT_TAIL);

/* A BACKGROUND JOB'S OWN END IS READ, NOT CHECKED FOR (2026-12-29). Its watch used to run the reading as a shell command in
   the conversation's world like any other check. A jail built for the check shows no other jail's temp dir, where a jailed
   turn's job has its files, so it answered "still waiting" to a job long finished, for the six hours the watch lasts, and
   the conversation's land waited with it. The files are the daemon's to read wherever they are, with nothing run and no
   link followed (tools/jobs/run-files.ts). */
const jobCheck = async (dir: string): Promise<CheckResult> => {
    const end = await readJobEnd(dir);
    if (end === "gone") {
        return { exitCode: undefined, output: "", broken: `the directory it runs in, ${dir}, is gone` };
    }
    if (end === "running") {
        return { exitCode: 1, output: "" };
    }
    // The code leads whatever the output's length, since it is what the wake is for.
    const head = [`exit ${end.status}`, ...end.reasons].join("\n");
    return { exitCode: 0, output: `${head}\n${end.output.trim().slice(-Math.max(0, OUTPUT_TAIL - head.length))}`.trim() };
};

interface Spawned {
    readonly code: number | undefined;
    readonly stdout: string;
    readonly stderr: string;
    readonly failed?: string | undefined;
}

// Its own process group, so the deadline kills the check's whole tree, not just its shell; an agent's command in class.
const run = async (argv: readonly string[], options: Pick<CheckOptions, "cwd" | "env" | "owner">): Promise<Spawned> => {
    const ran = await runCheck({
        argv,
        cwd: options.cwd,
        env: { ...process.env, ...options.env },
        timeoutMs: CHECK_TIMEOUT_MS,
        workload: { class: "command" },
        kind: "watch-check",
        owner: options.owner,
        captureBytes: MAX_CAPTURE,
    });
    return { code: ran.exitCode, stdout: ran.stdout, stderr: ran.stderr, failed: ran.spawnError };
};

const exists = (path: string): Promise<boolean> =>
    access(path).then(
        () => true,
        () => false,
    );

const ranAs = (done: Spawned): CheckResult => ({
    exitCode: done.failed === undefined ? done.code : undefined,
    output: tailOf(done.stdout, done.stderr),
    ...(done.failed === undefined ? {} : { broken: `the check could not start: ${done.failed}`, mayPass: true }),
});

const plainCheck = async (command: string, options: CheckOptions): Promise<CheckResult> => {
    if (!(await exists(options.cwd))) {
        return { exitCode: undefined, output: "", broken: `the directory it runs in, ${options.cwd}, is gone` };
    }
    return ranAs(await run(["bash", ...checkArgs(command)], options));
};

// What a failed start says, kept to its first line: a refused mount is reported once per mount, and a view has hundreds.
const REASON_LENGTH = 300;
const reasonOf = (error: unknown): string => (errorMessage(error).trim().split("\n")[0] ?? "").slice(0, REASON_LENGTH);

// An isolated conversation's check runs where its turns do: in their mount namespace, or for a fenced one in a sandbox of
// its own (turn-sandbox.ts), built for the one check and released after it. Never run open: a check that cannot have its
// environment is broken, not waiting.
const anchoredCheck = async (command: string, options: CheckOptions, plan: IsolationPlan, cwd?: string): Promise<CheckResult> => {
    let anchor: Awaited<ReturnType<typeof startAnchor>>;
    try {
        anchor = await startAnchor(plan, { look: true });
    } catch (error) {
        return { exitCode: undefined, output: "", broken: `its conversation's environment could not be built: ${reasonOf(error)}`, mayPass: true };
    }
    try {
        const entry = nsenterArgv(namespaceTargetOf(anchor), cwd ?? anchor.cwd, "bash", [...checkArgs(command)]);
        const env = { ...options.env };
        if (anchor.sandbox !== undefined) {
            Object.assign(env, sandboxEnv(anchor.sandbox));
        }
        return ranAs(await run([entry.command, ...entry.args], { cwd: "/", env, owner: options.owner }));
    } finally {
        anchor.dispose();
    }
};

// What a watch check needs to run in the jail its conversation's turns run in (agent/run/placement/jail-placement.ts):
// every conversation's while conversations can be private, and one acting for someone below Full access always.
export interface WatchJail {
    // Asked of the conversation that armed the check.
    readonly wanted: (conversationId: string | undefined) => Promise<boolean>;
    readonly root: string;
    readonly gits: string;
}

// While its conversation's turns run in the jail a check runs where they do: in the jail over its worktree, or
// over the main checkout for a main-tree conversation, in the directory it was armed in. Its runtime session store is a
// throwaway of its own, since a check resumes nothing. Never run open: no jail is a broken check, not a waiting one.
const jailedCheck = async (command: string, options: CheckOptions, isolation: TurnIsolation, jail: WatchJail): Promise<CheckResult> => {
    if (!(await isolation.sandboxAvailable())) {
        return { exitCode: undefined, output: "", broken: "its conversation's turns run in an isolated environment, and this sandbox cannot build the one its checks then run in" };
    }
    const worktree = options.placement?.worktree ?? jail.root;
    const cwd = options.placement === undefined ? options.cwd : undefined;
    if (!(await exists(cwd ?? worktree))) {
        return { exitCode: undefined, output: "", broken: `the directory it runs in, ${cwd ?? worktree}, is gone` };
    }
    const sessions = await mkdtemp(join(tmpdir(), "intentic-watch-sessions-"));
    try {
        return await anchoredCheck(command, options, jailPlanOf(await isolation.planFor(worktree, undefined), sessions, { gits: jail.gits }), cwd);
    } finally {
        await rm(sessions, { recursive: true, force: true });
    }
};

export const watchCheck =
    (isolation: TurnIsolation, jail?: WatchJail): RunCheck =>
    async (command, options) => {
        if (options.job !== undefined) {
            return jobCheck(options.job);
        }
        const placement = options.placement;
        if (jail !== undefined && placement?.fenced !== true && (await jail.wanted(options.owner))) {
            return jailedCheck(command, options, isolation, jail);
        }
        if (placement === undefined) {
            return plainCheck(command, options);
        }
        if (!(await exists(placement.worktree))) {
            return { exitCode: undefined, output: "", broken: `its conversation's worktree, ${placement.worktree}, is gone` };
        }
        const plan = await isolation.planFor(placement.worktree, placement.fenced ? (placement.fence ?? []) : undefined);
        if (placement.fenced) {
            return (await isolation.sandboxAvailable())
                ? anchoredCheck(command, options, plan)
                : { exitCode: undefined, output: "", broken: "its conversation is limited to some folders, and this sandbox cannot build the isolated environment that needs" };
        }
        if (await isolation.available()) {
            return anchoredCheck(command, options, plan);
        }
        // Without a namespace the turn's Bash had its paths rewritten, so the check's are too.
        return plainCheck(redirectCommand(command, plan), { ...options, cwd: placement.worktree });
    };
