import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookCallbackMatcher, HookEvent } from "@anthropic-ai/claude-agent-sdk";
import { forkedExec } from "@intentic/base/git";
import { z } from "zod";
import { handoffDirOf, type TurnPlacement } from "../../conversations/worktrees/isolation.js";
import { namespaceTargetOf, nsenterPrefix } from "../../workload/namespace-entry.js";
import { AGENT_SESSION_ENV } from "../../system/boot/container-owner.js";
import { TURN_PROOF_ENV, turnProof, WORKLOAD_ENV } from "../../seams/workload-stamp.js";
import { redirectCommand } from "../../conversations/worktrees/worktree-redirect.js";
import { resolveCommandSecrets, type SecretAccess } from "../../secrets/secret-access.js";
import { agentSessionName } from "@intentic/sandbox-contract/session-names";
import { TMUX_RUN_BIN } from "../../terminal/terminal-run.js";
import { isNoTmuxTarget } from "../../terminal/tmux-server.js";
import { OFFLOAD_RUN_BIN } from "../../offload/offload-prefix.js";
import { type HeavyCommands, heavyEnvPrefix, QUEUE_RUN_BIN, queueRunEnabled } from "../../workload/heavy-commands.js";
import { type LearnedPeaks, learnedQueuePrefix, learnedSignatureOf, SIGNATURE_FILE } from "../../system/resources/queue/learned-lines.js";
import { shellPrefix } from "../../workload/workload-class.js";
import { gpuShellPrefix } from "../../hosts/gpu/gpu-state.js";
import { audioShellPrefix } from "../../hosts/audio/pulse/audio-pulse.js";
import { shellQuote } from "@intentic/sandbox-run/quote";
import {
    type BackgroundJob,
    backgroundJobOf,
    type BackgroundJobSeed,
    fileOverrunCommand,
    jobCommandLine,
    jobOutputPath,
    makeJobDir,
    openBackgroundJob,
    stopBackgroundJob,
} from "./jobs/background-jobs.js";
import { jobJailOf } from "./jobs/jailed/jail.js";
import { followRun } from "./jobs/input-wait-follow.js";
import { endedHint, endsAtPersonPrompt, stillRunningHint, type TerminalHandoff, terminalHandoff } from "../../terminal/terminal-handoff.js";
import { writeAgentFile } from "./pane/command-file.js";
import { makeRunDir, writeRunFiles } from "./jobs/run-files.js";
import { opt } from "../../opt.js";
import { turnRunOf } from "../../conversations/actor/conversation-holdings.js";
import type { TurnHooks, TurnTools } from "../providers/agent-request.js";
import { mountedServers } from "./agent-tools.js";

// Rewrites every Bash tool command through bin/tmux-run so it runs visibly in the `agent-<sdk session>` tmux session
// the terminal panel attaches to; subagent Bash calls land in the same session as extra windows.
//
// A `run_in_background: true` call is rewritten one step further, through tmux-run's `-b`: its pane must survive this
// turn's CLI exiting, which is what the harness promises and what the ordinary path silently broke
// (background-jobs.ts says how).

// Off when the wrapper isn't baked into the image (local dev, tests) or the operator opts out.
export const tmuxRunEnabled = (): boolean => process.env["INTENTIC_AGENT_TMUX"] !== "0" && existsSync(TMUX_RUN_BIN);

// A live (non-dead) pane means a command has not returned: a background job, a lingering build, or the user typing. No
// session or no tmux server means not busy; any other failed listing rejects, since it answered neither way.
export const agentShellBusy = async (sessionId: string): Promise<boolean> => {
    const session = agentSessionName(sessionId);
    if (session === undefined) {
        return false;
    }
    try {
        const { stdout } = await forkedExec("tmux", ["list-panes", "-t", `=${session}`, "-F", "#{pane_dead}"]);
        return stdout.split("\n").some((pane) => pane.trim() === "0");
    } catch (error) {
        if (isNoTmuxTarget(error)) {
            return false;
        }
        throw error;
    }
};

// Window name from the Bash tool's `description`; same safe charset as session names since it lands unquoted in the
// shell line.
export const windowSlug = (description: unknown): string => {
    if (typeof description !== "string") {
        return "run";
    }
    const slug = description
        .toLowerCase()
        .replaceAll(/[^a-z0-9_-]+/g, "-")
        .replaceAll(/^-+|-+$/g, "")
        .slice(0, 24);
    return slug === "" ? "run" : slug;
};

// Env var NAMES as `-e NAME` flags; tmux-run resolves each value itself, since the pane otherwise inherits the tmux
// server's stale env. Only valid identifiers pass through: unquoted in the shell line, values never appear in it.
export const envKeyFlags = (envKeys: readonly string[]): string =>
    [...envKeys]
        .filter((key) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
        .toSorted()
        .map((key) => `-e ${key} `)
        .join("");

// Puts every agent command in the `command` class (workload-class.ts): demoted, and ranked for the OOM killer above every
// runtime; `bash` runs the command's file since `nice` execs a binary, not a keyword. Panes hang off the tmux server, so
// no runtime's class reaches them by fork.
export const POLITE_PREFIX = shellPrefix({ class: "command" });

// Two prompts that, reproduced in an agent's pane on 2026-10-04, wait there for good, turned off at the source. The pane's
// terminal is the command's stdin, so npx asks "Ok to proceed? (y)" before installing a package the project lacks, and
// git asks for a username on /dev/tty for a host with no stored credential; nothing in the turn can answer either, and
// git's question never even reaches the captured output. Off, npx fails at once naming the missing package and git
// says "terminal prompts disabled": answers an agent can act on. A command that sets either itself keeps its own, and
// `npx --yes` still installs. Prompts that did not reproduce (pagers: stdout is a pipe; corepack: it did not ask) are
// left alone; input-wait.ts catches whatever asks anyway.
export const NO_PROMPTS = "env npm_config_yes=false GIT_TERMINAL_PROMPT=0 UV_THREADPOOL_SIZE=4 GOMAXPROCS=4 ";

/* AN AGENT'S COMMAND READS NOTHING IT WAS NOT GIVEN (2026-11-19, the shinobi-society audit). The pane's terminal was every
   command's stdin, so a program that reads stdin when nothing was piped in sat there until the soft timeout moved it
   into tmux for good: a stray `python3 -` twice in 100 conversations, and every `vitest` that reads a terminal as "watch
   me". Its stdin is now empty, so such a program reads end-of-input and finishes at once, as it would under a CI runner;
   a heredoc, a pipe or a redirect the command writes itself still feeds it. The pane is still its terminal: a prompt that
   opens /dev/tty (ssh, sudo, git's credential prompt) is followed for an input wait as before (input-wait.ts), and a
   command that needs a person to type into it says so with `</dev/tty`, which request_help then hands over. */
export const agentScript = (file: string): string => `bash ${shellQuote(file)} </dev/null`;

// Heavy programs are judged as they start, by what they are (workload/heavy-commands.ts heavyEnvPrefix): the
// line only carries the table down. Queueing is only on where queue-run is, and a program that matches keeps its
// toolchain class whether or not it queues.
const queueRunOf = (): string | undefined => (queueRunEnabled() ? QUEUE_RUN_BIN : undefined);

// A whole line run under the heavy table, for a caller that runs one command directly rather than rewriting an agent's
// (a runner running a line its parent offloaded): its programs queue here as they start, and none goes on elsewhere.
export const queueWhole =
    (heavy: () => Promise<HeavyCommands>) =>
    async (command: string): Promise<string> =>
        `${heavyEnvPrefix(await heavy(), { queueRun: queueRunOf() })}bash -c ${shellQuote(command)}`;

// The job's card row, written inside the live turn, since the settle that adopts the job runs after the record closes.
const noteJob = (seed: BackgroundJobSeed, job: BackgroundJob, command: string): void =>
    turnRunOf(seed.conversations, job.conversationId)?.note({
        role: "notice",
        text: `Background job: ${job.label}`,
        backgroundJob: { id: job.id, label: job.label, command: jobCommandLine(command), startedAt: job.startedAt },
    });

const startJob = async (
    seed: BackgroundJobSeed,
    call: { readonly command: string; readonly session: string; readonly description: unknown; readonly toolUseId: string },
): Promise<BackgroundJob | undefined> => {
    const place = await makeJobDir(seed);
    if (place === undefined) {
        return undefined;
    }
    const job = openBackgroundJob(
        seed,
        {
            command: call.command,
            session: call.session,
            ...(typeof call.description === "string" ? { description: call.description } : {}),
            toolUseId: call.toolUseId,
        },
        place,
    );
    if (job !== undefined) {
        noteJob(seed, job, call.command);
    }
    return job;
};

// The Bash tool's own timeout when a call names none, and the longest it accepts by default, in ms. A Claude Code turn
// names its own ceiling (pinned-env.ts bashMaxTimeoutMs), which every figure below is computed from instead.
const BASH_DEFAULT_TIMEOUT_MS = 120_000;
export const BASH_MAX_TIMEOUT_MS = 600_000;
// What bin/tmux-run returns early by when nothing else is said (its INTENTIC_RUN_SOFT_TIMEOUT_S default, which says why
// 20), and the margin it keeps from the call's own timeout.
const SOFT_TIMEOUT_S = 20;
const SOFT_MARGIN_S = 10;

// Without progress news (a runtime that takes no words mid-turn, or a turn that files no job), an early return leaves
// the agent only a log to poll, so such a call keeps the 110 s it waited before the news came (922 early returns and
// 1,916 polling calls in the week measured at tmux-run's soft timeout).
const QUIET_SOFT_TIMEOUT_S = 110;

/**
 * Seconds bin/tmux-run waits on a foreground call before returning early. With news, undefined leaves tmux-run's 20 for a
 * call that named no timeout. A timeout of the Bash default or longer is waited on that long less a margin. A shorter one
 * is waited on past its end, so the CLI's own kill still ends the command at the time the agent set, as it asked, rather
 * than an early return handing it on as a job no deadline holds. Without news the floor is QUIET_SOFT_TIMEOUT_S. Nothing
 * is waited on past `maxMs`, the ceiling the turn's CLI enforces, less the margin.
 */
export const softTimeoutOf = (timeoutMs: number | undefined, news = true, maxMs = BASH_MAX_TIMEOUT_MS): number | undefined => {
    const floor = news ? SOFT_TIMEOUT_S : QUIET_SOFT_TIMEOUT_S;
    if (timeoutMs === undefined || !Number.isFinite(timeoutMs)) {
        return news ? undefined : floor;
    }
    const asked = timeoutMs < BASH_DEFAULT_TIMEOUT_MS ? Math.ceil(timeoutMs / 1000) + SOFT_MARGIN_S : Math.floor(Math.min(timeoutMs, maxMs) / 1000) - SOFT_MARGIN_S;
    return Math.max(floor, asked);
};

// What this module reads of a Bash call beyond its command, each field absent when the CLI sent something else.
const CallFieldsSchema = z.object({
    description: z.string().optional().catch(undefined),
    timeout: z.number().optional().catch(undefined),
});

// The line bin/tmux-run ends an early return with, while the command runs on in its pane.
const STILL_RUNNING = "--- command still running in tmux window ";

// The line bin/tmux-run puts before it when the call came back because the command sits at a prompt (input-wait.ts).
const WAITING_FOR_INPUT = /^--- waiting for input: (.+)$/mu;

// What the agent is told of a call that came back early and was filed as a job: the id to wait on, and what not to do.
// Where the runtime takes words mid-turn, how the job goes is said into the turn by itself (job-news.ts), so the note says
// so: work on, or wait. One that came back at a prompt is told that waiting is what not to do: nothing in its turn can
// type into a pane. Stopping goes through the `stop` tool (subagent-wait.ts), never TaskStop: such a job has only the
// sandbox's id, which the CLI's TaskStop refuses before any hook can see it (taskStopHook below). The output named is the
// job's own capture in its run dir, which lives until the job is collected, never the pane log tmux-run's own line names
// (see tmux-run). What it printed so far is the call's own result, above the note. The terminal hand-off is named only
// where the turn holds it (`handoff`), and only for a call at a prompt: one the kernel says sits reading its terminal, or
// one whose output ends at what reads like a person's prompt (`prompted`, terminal-handoff.ts).
export const overrunNote = (
    job: BackgroundJob,
    waiting?: string,
    news = false,
    { handoff, prompted = false }: { readonly handoff?: TerminalHandoff | undefined; readonly prompted?: boolean } = {},
): string => {
    if (waiting !== undefined) {
        const person = handoff === undefined ? "" : ` ${stillRunningHint(handoff, true)}`;
        return `That command is waiting for input: ${waiting} is blocked reading its terminal and nothing has moved since, so it will sit there until something types into it, and nothing in your turn can. It is still running as background job ${job.id}. The \`stop\` tool (target "${job.id}") ends it, and TaskStop does not know this id. A run that cannot ask does not block: a flag that answers for it such as --yes or --no-input, its answer piped in, or prompting turned off (npm_config_yes, GIT_TERMINAL_PROMPT=0).${person} A \`| tail\` or \`| head\` after it holds back the question itself until the command exits. Output so far: ${jobOutputPath(job)}`;
    }
    const person = handoff === undefined || !prompted ? "" : ` ${stillRunningHint(handoff, false)}`;
    return `That command is still running, now as background job ${job.id}.${news ? " Its progress (elapsed time and its new output) will be said into your turn by itself while it runs." : ""} The \`wait\` tool (target "${job.id}") returns when it exits, with its exit code and output tail; the \`stop\` tool (target "${job.id}") ends it early, and TaskStop does not know this id.${person} Full output so far: ${jobOutputPath(job)}`;
};

/**
 * A turn's job seed told how its tool list names the terminal hand-off, where its `terminal` server is mounted
 * (terminal-help.ts): the Claude Code loop's own, or the door's for every other loop. `toolPrefix` is OpenCode's spelling.
 * The seed as it came where the server is not mounted or there is no seed.
 */
export const withTerminalHandoff = (
    jobs: BackgroundJobSeed | undefined,
    mounted: boolean,
    deferred: boolean,
    toolPrefix?: string,
): BackgroundJobSeed | undefined => (jobs === undefined || !mounted ? jobs : { ...jobs, handoff: terminalHandoff(toolPrefix, deferred) });

// The name the door mounts its terminal hand-off under (runtimes/daemon-tools/daemon-servers.ts terminalServer).
const DOOR_TERMINAL_SERVER = "terminal";

/** A door loop's job seed (Codex, Pi, OpenCode): told of the hand-off where the door mounted it, as that loop spells it. */
export const doorJobSeed = (request: { readonly hooks: Pick<TurnHooks, "backgroundJobs">; readonly tools: Pick<TurnTools, "remote" | "inProcess" | "mcpToolPrefix"> }): BackgroundJobSeed | undefined =>
    withTerminalHandoff(
        request.hooks.backgroundJobs,
        mountedServers(request.tools).has(DOOR_TERMINAL_SERVER),
        false,
        request.tools.mcpToolPrefix,
    );

// A foreground call on its way to the pane, kept until its result shows whether it came back early.
export interface ForegroundCall {
    readonly dir: string;
    readonly command: string;
    readonly session: string;
    readonly description: string | undefined;
    readonly startedAt: number;
    // Stops following it for an input wait; a call filed as a job is followed on by its job.
    readonly unfollow: () => void;
}

/**
 * Follows a foreground call for an input wait from the moment it goes to the pane, so one sitting at a prompt comes back
 * as soon as that is clear rather than at its soft timeout: the marker it is followed for is what tmux-run returns on.
 */
export const followForeground = (call: Omit<ForegroundCall, "unfollow">, owner: string | undefined): ForegroundCall => ({
    ...call,
    unfollow: followRun(call.dir, undefined, { owner }),
});

// Beside the line, how long tmux-run waits on this call before returning early; and the call itself, kept for its result
// where a job could be filed for it, followed meanwhile (followForeground). `maxMs` is the ceiling the turn's CLI enforces.
// Returns any deadline files (`wall`, `soft`) to batch into the run dir's write alongside the rest.
const holdForeground = (
    call: Omit<ForegroundCall, "unfollow"> & { readonly toolUseId: string; readonly timeoutMs: number | undefined; readonly owner: string | undefined },
    foreground: Map<string, ForegroundCall> | undefined,
    news: boolean,
    maxMs: number,
    files: { readonly name: string; readonly content: string }[],
): number | undefined => {
    // The soft clock excludes queue waits. Leave a wall deadline below the SDK ceiling so a queued call can
    // return a follow handle before the SDK kills it. Explicit short deadlines retain the caller's timeout.
    const waitThroughQueue = call.timeoutMs === undefined || call.timeoutMs >= BASH_DEFAULT_TIMEOUT_MS;
    if (waitThroughQueue) {
        files.push({ name: "wall", content: `${String(Math.floor(maxMs / 1000) - SOFT_MARGIN_S)}\n` });
    }
    const soft = softTimeoutOf(call.timeoutMs, news, maxMs);
    if (soft !== undefined) {
        files.push({ name: "soft", content: `${String(soft)}\n` });
    }
    foreground?.set(call.toolUseId, followForeground(call, call.owner));
    return waitThroughQueue ? maxMs : call.timeoutMs;
};

// The prompt a call came back at, from the line tmux-run printed or, where its output never passed the daemon, the
// marker it returned on (input-wait.ts writes it beside the capture).
const waitingOf = (call: ForegroundCall, result: string | undefined): string | undefined => {
    if (result !== undefined) {
        return WAITING_FOR_INPUT.exec(result)?.[1];
    }
    try {
        const line = readFileSync(join(call.dir, "input-wait"), "utf8").split("\n")[0]?.trim();
        return line === "" ? undefined : line;
    } catch {
        // no marker is the ordinary case, a call that came back at its soft timeout
        return undefined;
    }
};

/**
 * A foreground call that came back, settled: one that came back early becomes a job the agent waits on
 * (fileOverrunCommand), with its card row and the note the agent reads; every other one is let go and answers undefined,
 * but for one that ended at a prompt only a person can answer, which is told how to hand it over (terminal-handoff.ts).
 * `result` is what the call returned, where the caller saw it; undefined reads the run's own dir alone, which tmux-run
 * removes once the command finished, so a dir with a started command and no status is one still running. Every runtime
 * whose shell goes through the pane settles its calls here: the Claude loop's hook below, a judged shell's line
 * (shell-line.ts), OpenCode's shell (opencode-shell.ts).
 */
export const settleForeground = (jobs: BackgroundJobSeed, call: ForegroundCall, toolUseId: string, result: string | undefined): string | undefined => {
    // Filed before the call lets go, so the job takes over what the call's follower already saw.
    const job = result === undefined || result.includes(STILL_RUNNING) ? fileOverrunCommand(jobs, { ...call, toolUseId }) : undefined;
    const waiting = job === undefined ? undefined : waitingOf(call, result);
    call.unfollow();
    if (job === undefined) {
        // A call that ended at once at a prompt only a person can answer: its stdin was empty (agentScript), so it read
        // nothing and gave up. Read only where its result passed here; a finished run's dir is gone with it.
        return jobs.handoff !== undefined && result !== undefined && endsAtPersonPrompt(result) ? endedHint(jobs.handoff) : undefined;
    }
    noteJob(jobs, job, call.command);
    // A job at a prompt only waits to be stopped: nothing new would ever be said of it.
    const news = waiting === undefined ? jobs.news : undefined;
    news?.(job);
    // Read off the result the call returned; where none passed here (OpenCode's shell), only the kernel's word that it
    // sits reading its terminal names the hand-off.
    const prompted = waiting === undefined && result !== undefined && endsAtPersonPrompt(result);
    return overrunNote(job, waiting, news !== undefined, { handoff: jobs.handoff, prompted });
};

// Every string a runtime's own result object carries, in order.
const StringLeavesSchema: z.ZodType<string[]> = z.lazy(() =>
    z.union([
        z.string().transform((text) => [text]),
        z.array(StringLeavesSchema).transform((parts) => parts.flat()),
        z.record(z.string(), StringLeavesSchema).transform((fields) => Object.values(fields).flat()),
        z.unknown().transform((): string[] => []),
    ]),
);

// The text of a shell call's result as any runtime hands it to its after-tool hook: the CLI's own shapes, or every string
// a runtime's own result object carries, one per line.
export const ShellResultTextSchema = z.union([
    z.string(),
    z.object({ stdout: z.string() }).transform((result) => result.stdout),
    StringLeavesSchema.transform((parts) => parts.join("\n")),
]);

// A foreground call that came back early becomes a job the agent waits on (settleForeground). Only calls this turn's
// PreToolUse sent to a pane are looked at, and each once.
const overrunHooks = (jobs: BackgroundJobSeed, foreground: Map<string, ForegroundCall>): HookCallbackMatcher => ({
    matcher: "Bash",
    hooks: [
        async (input) => {
            if (input.hook_event_name !== "PostToolUse") {
                return {};
            }
            const call = foreground.get(input.tool_use_id);
            foreground.delete(input.tool_use_id);
            if (call === undefined) {
                return {};
            }
            const note = settleForeground(jobs, call, input.tool_use_id, ShellResultTextSchema.parse(input.tool_response));
            return note === undefined ? {} : { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: note } };
        },
    ],
});

// The CLI's own ways to stop a background task by the id its Bash call returned, across its renames.
const TASK_STOP_TOOLS = "TaskStop|KillShell|KillBash";

// What a stop call names, across the CLI's renames of its field; parsed, since the CLI's input is not this module's type.
const StopCallSchema = z
    .object({
        task_id: z.string().optional().catch(undefined),
        shell_id: z.string().optional().catch(undefined),
    })
    .catch({});

// The id a stop call names.
const stopTarget = (input: z.infer<typeof StopCallSchema>): string | undefined => input.task_id ?? input.shell_id;

// The stop the CLI performs cannot reach a job: it signals tmux-run, which under `-b` must survive that very signal (it
// is also how the turn's CLI exits), so the pane ran on while the agent was told "Successfully stopped task". After a
// stop that names one of this conversation's jobs, the job is ended for real.
//
// Only after: a job the CLI never knew (a foreground call filed as a job when it ran past its time) never reaches a hook
// at all. TaskStop's validateInput looks the id up in the CLI's own task list and answers "No task found with ID" before
// PreToolUse runs (Claude Code 0.3.310), so the PreToolUse hook that stood here to stop such a job itself never fired:
// 170 failed stops from 2026-10-02 to 10-26, each leaving the command running. Such a job is stopped with the `stop`
// tool (subagent-wait.ts), which every note about it names.
const taskStopHook = (jobs: BackgroundJobSeed): HookCallbackMatcher => ({
    matcher: TASK_STOP_TOOLS,
    hooks: [
        async (input) => {
            if (input.hook_event_name !== "PostToolUse") {
                return {};
            }
            const id = stopTarget(StopCallSchema.parse(input.tool_input));
            const job = id === undefined ? undefined : backgroundJobOf(jobs.conversations, jobs.conversationId, id);
            if (job !== undefined) {
                // A job this turn's CLI can name was started in this turn, so no watch holds it yet to disarm.
                await stopBackgroundJob(jobs.conversations, job, "agent");
            }
            return {};
        },
    ],
});

// Where a Bash call's command files are written: a fenced turn's sandbox and an agent domain each see only their own temp
// dir, at the same path the daemon writes it (handoffDirOf); every other turn reads the daemon's.
export const runRootFor = (isolation: TurnPlacement | undefined): string => handoffDirOf(isolation?.anchor) ?? tmpdir();

// A background job's seed, with its dir made where the turn can see it (runRootFor), and the jail the turn runs in.
const jobSeedFor = (jobs: BackgroundJobSeed | undefined, isolation: TurnPlacement | undefined): BackgroundJobSeed | undefined => {
    const tmp = handoffDirOf(isolation?.anchor);
    return tmp === undefined || jobs === undefined ? jobs : { ...jobs, tmp, ...opt("jail", jobJailOf(isolation?.anchor, isolation?.access)) };
};

// What a pane's line runs through before the command: the hop into an anchored turn's namespace, since the shared tmux
// server forks panes in the daemon's. A fenced turn's panes need none: their tmux server runs inside its sandbox. Nor
// does an agent domain's: the daemon starts its whole pane inside the domain (terminal/pane-door.ts).
export const paneHop = (isolation: TurnPlacement | undefined): string => {
    const anchor = isolation?.anchor;
    return anchor === undefined || anchor.sandbox !== undefined || anchor.domain !== undefined ? "" : nsenterPrefix(namespaceTargetOf(anchor), anchor.cwd);
};

type HeavySources = Pick<BashHookOptions, "heavy" | "offload" | "learned">;
type HeavyLine = { readonly command: string; readonly executed: string; readonly cwd: string; readonly dir: string; readonly background: boolean };

// The table every program of the line is judged by as it starts, with the prefix that hands it down; undefined where
// there is none or it cannot be read. A line that resolved a secret offloads nothing, since the value would travel to
// another machine.
const judgedLine = async (line: HeavyLine, from: HeavySources) => {
    try {
        if (from.heavy === undefined) {
            return undefined;
        }
        const table = await from.heavy();
        const routes = line.executed === line.command ? ((await from.offload?.().catch(() => ({}))) ?? {}) : {};
        return { table, env: heavyEnvPrefix(table, { queueRun: queueRunOf(), offloadRun: OFFLOAD_RUN_BIN, offload: routes }) };
    } catch {
        return undefined;
    }
};

// The judged table's prefix, then, for a line that grew heavy outside the queue before, the queue it now waits in
// (system/resources/queue/learned-lines.ts); "" with no table. The line's signature goes beside it in its run dir,
// where its unqueued peaks are measured by it (system/resources/queue/unqueued-peaks.ts).
const heavyPrefixes = async (line: HeavyLine, from: HeavySources): Promise<string> => {
    const judged = await judgedLine(line, from);
    if (judged === undefined) {
        return "";
    }
    const signature = learnedSignatureOf(line.command, line.cwd);
    try {
        if (signature !== undefined) {
            await writeRunFiles(line.dir, [{ name: SIGNATURE_FILE, content: JSON.stringify(signature) }]);
        }
    } catch {
        // a line whose signature cannot be written is not measured; it still runs, and may still queue
    }
    return `${judged.env}${await learnedQueuePrefix({ peaks: from.learned, signature, heavy: judged.table, queueRun: queueRunOf(), background: line.background })}`;
};

export interface BashHookOptions {
    readonly envKeys?: readonly string[] | undefined;
    // An isolated turn's Bash must land in the same tree as its Edit/Write:
    // - anchored: nsenter wraps the command inside the window
    // - uncheckpointed: absolute paths in the command are rewritten into the worktree
    readonly isolation?: TurnPlacement | undefined;
    // Stamped onto the pane command too, since tmux-forked processes inherit nothing from the CLI; charset-guarded.
    readonly owner?: string | undefined;
    // Turn's secret registry, if any; resolved inline so its order versus the wrapper stays known.
    readonly secrets?: SecretAccess | undefined;
    // Reads .intentic/config/heavy-commands.json per call; absent when this sandbox does not queue at all.
    readonly heavy?: (() => Promise<HeavyCommands>) | undefined;
    // Which heavy rules' lines run on a runner instead (settings `offload.commands`), read per call like the rules.
    readonly offload?: (() => Promise<Readonly<Record<string, string>>>) | undefined;
    // Conversation and routing a background job's completion wakes; absent leaves such a job ordinary, so it still
    // dies with the turn — a conversationless turn has nowhere to deliver the wake anyway.
    readonly jobs?: BackgroundJobSeed | undefined;
    // Told of each foreground call sent to a pane, by its id and its run dir: what a loop whose stop kills the wrapper
    // outright ends itself (runtimes/decorators/shell-line.ts endOpen).
    readonly onForeground?: ((toolUseId: string, dir: string) => void) | undefined;
    // What lines that grew heavy outside the queue took (queue/learned-lines.ts); absent, none is queued for it.
    readonly learned?: LearnedPeaks | undefined;
    // The longest foreground call the turn's CLI lets run (its BASH_MAX_TIMEOUT_MS, pinned-env.ts bashMaxTimeoutMs): the
    // wall and soft waits stay below it, and a call that waits through the queue is raised to it.
    readonly maxTimeoutMs?: number;
}

export const bashTmuxHooks = ({
    envKeys = [],
    isolation,
    owner,
    secrets,
    jobs: turnJobs,
    onForeground,
    maxTimeoutMs = BASH_MAX_TIMEOUT_MS,
    ...heavySources
}: BashHookOptions = {}): Partial<Record<HookEvent, HookCallbackMatcher[]>> => {
    const envFlags = envKeyFlags(envKeys);
    const jobs = jobSeedFor(turnJobs, isolation);
    // Only a turn that can file a job keeps its foreground calls to look at.
    const foreground = jobs === undefined ? undefined : new Map<string, ForegroundCall>();
    return {
        ...(jobs === undefined || foreground === undefined ? {} : { PostToolUse: [taskStopHook(jobs), overrunHooks(jobs, foreground)] }),
        PreToolUse: [
            {
                matcher: "Bash",
                hooks: [
                    async (input) => {
                        if (input.hook_event_name !== "PreToolUse") {
                            return {};
                        }
                        const tool = input.tool_input as { command?: unknown; description?: unknown; run_in_background?: unknown };
                        if (typeof tool.command !== "string" || tool.command.startsWith(TMUX_RUN_BIN)) {
                            return {};
                        }
                        const session = agentSessionName(input.session_id);
                        if (session === undefined) {
                            return {};
                        }
                        // Path rewrite runs first, on the agent's words; what follows names no workspace path of its
                        // own.
                        const command =
                            isolation !== undefined && isolation.anchor === undefined ? redirectCommand(tool.command, isolation.plan) : tool.command;
                        // A secret reference resolves into the executed line's value; the filter is told the
                        // reference-form `command`.
                        let executed = command;
                        if (secrets !== undefined) {
                            const resolved = await resolveCommandSecrets(command, secrets, "shell", "Bash", runRootFor(isolation));
                            if ("refusal" in resolved) {
                                return {
                                    hookSpecificOutput: {
                                        hookEventName: "PreToolUse",
                                        permissionDecision: "deny",
                                        permissionDecisionReason: resolved.refusal,
                                    },
                                };
                            }
                            executed = resolved.command;
                        }
                        // Rides the namespace hop so every forked process carries it; lets the daemon tell an
                        // agent-started run apart.
                        const stamp = `${AGENT_SESSION_ENV}=${shellQuote(input.session_id)} ${owner !== undefined && /^[A-Za-z0-9_-]+$/u.test(owner) ? `${WORKLOAD_ENV}=${owner} ${TURN_PROOF_ENV}=${turnProof(owner)} ` : ""}`;
                        // Filed first, so the flag and the registry entry cannot disagree about which dir holds this
                        // job's completion. A dir that cannot be made leaves the call ordinary rather than failing it.
                        const job =
                            jobs === undefined || tool.run_in_background !== true
                                ? undefined
                                : await startJob(jobs, { command, session, description: tool.description, toolUseId: input.tool_use_id });
                        // THE COMMAND TRAVELS BY FILE. `pkill -f` and `pgrep -f` match every process's whole command
                        // line, so a pattern that sat in any wrapper's argv (the CLI's shell, tmux-run, the pane's
                        // shell) killed the agent's own call. Written to files, it is in no argv at all: the CLI runs
                        // `tmux-run -f <dir>/line <session>`, the pane runs `bash <dir>/agent`, and the window name and
                        // the words the output filter reads sit beside them.
                        const dir = job?.dir ?? (await makeRunDir(runRootFor(isolation)));
                        const agentFile = await writeAgentFile(dir, executed, command);
                        const heavyLine = await heavyPrefixes({ command, executed, cwd: input.cwd, dir, background: job !== undefined }, heavySources);
                        // gpu-run in front only where the owner gave every agent command the GPU (settings gpu.shells);
                        // PULSE_SERVER only while the sandbox's audio server offers the owner's computers' sound.
                        const run = `${POLITE_PREFIX}${NO_PROMPTS}${heavyLine}${audioShellPrefix()}${gpuShellPrefix()}${agentScript(agentFile)}`;
                        // Namespace hop and demotion sit inside the wrapper; the forked tree inherits both, tmux-run
                        // stays outside.
                        const inner = `${stamp}${paneHop(isolation)}${run}`;
                        const { description, timeout } = CallFieldsSchema.parse(tool);
                        const runFiles: { readonly name: string; readonly content: string }[] = [
                            { name: "line", content: `${inner}\n` },
                            { name: "said", content: command },
                            { name: "name", content: windowSlug(tool.description) },
                        ];
                        if (input.agent_id !== undefined && input.agent_id !== "") {
                            runFiles.push({ name: "caller", content: input.agent_id });
                        }
                        const foregroundTimeout =
                            job === undefined
                                ? holdForeground(
                                      { dir, command, session, description, startedAt: Date.now(), toolUseId: input.tool_use_id, timeoutMs: timeout, owner },
                                      foreground,
                                      jobs?.news !== undefined,
                                      maxTimeoutMs,
                                      runFiles,
                                  )
                                : undefined;
                        // Through run-files.ts in one directory open: for a fenced turn this dir is in the turn's own temp dir.
                        await writeRunFiles(dir, runFiles);
                        if (job === undefined) {
                            onForeground?.(input.tool_use_id, dir);
                        }
                        const jobFlag = job === undefined ? "" : `-b ${shellQuote(job.dir)} `;
                        return {
                            hookSpecificOutput: {
                                hookEventName: "PreToolUse",
                                updatedInput: {
                                    ...(tool as Record<string, unknown>),
                                    ...opt("timeout", foregroundTimeout),
                                    command: `${TMUX_RUN_BIN} ${envFlags}${jobFlag}-f ${shellQuote(join(dir, "line"))} ${session}`,
                                },
                            },
                        };
                    },
                ],
            },
        ],
    };
};
