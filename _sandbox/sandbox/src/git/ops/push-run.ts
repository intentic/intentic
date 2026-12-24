import type { PushRun } from "@intentic/sandbox-contract/schemas/git/git";
import type { PushSentBy } from "@intentic/sandbox-contract/schemas/git/push-refusal";
import { type Audience, OPERATORS, peopleAudience } from "../../push/push-audience.js";
import { shellQuote } from "@intentic/sandbox-run/quote";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import type { Services } from "../../composition.js";
import { opt } from "../../opt.js";
import { pushRefused } from "../../push/notifications.js";
import { type RuleCommandRun, runRuleCommand } from "../../rules/rule-command.js";
import { PUSH_SESSION } from "../../terminal/terminal-session.js";
import { pushRefusal, pushRefusalReason } from "../git.js";
import { pushPlan } from "../remote/remote.js";
import type { TerminalRunner, TerminalRunOptions } from "../../terminal/terminal-run.js";
import { publishRuntimeChange } from "../../seams/runtime-feed.js";
import { type CatchUp, sendCatchingUp, type Stopped } from "./push-catch-up.js";

// Started and answered at once, executed in the `job-push` terminal, polled for its verdict; the repository's own
// pre-push hook is the only gate a push passes. One per repo (a second start for a running repo joins it), and pushes
// across repos take turns in that session's queue; nothing is persisted or polled at rest — a run exists only while it runs.
// A push a person pressed that the remote refuses only for having newer commits brings them in and goes again within the
// same run (push-catch-up.ts). It settles refused only where that needs a decision: a clash, uncommitted work in the way
// (`stoppedBy`), or an agent mid-turn.
// The main tree's set is the daemon's own (Services.pushRuns), shared by the Back up button and the back-up rule
// (conversations/land/settle/push-landed.ts), so the panel shows a push the rule started and the two never push one repo twice
// at once.

// Generous ceiling since the hook may be a whole suite (usually cached, fast); past this it's a hang.
const PUSH_TIMEOUT_MS = 15 * 60_000;
// Enough of the end of what the push printed for git's verdict and the hook's last words; the terminal keeps all of it.
const PUSH_OUTPUT_BYTES = 24_000;

// What this needs from the daemon, stated explicitly so a test stands up a handful of seams, not all of Services.
// `workspace` is the rule runner's, not this module's: it decides from the command's cwd whether the run is building
// the tree the review reads (rule-command.ts).
export type PushRunDeps = Pick<Services, "logger" | "terminalRun" | "pushSender" | "activity" | "workspace">;

export interface PushStartOptions {
    readonly branch?: string;
    // Another branch of the remote to send it to, rather than the one it tracks: the backup's review branch
    // (remote/backup/backup-review.ts). Never forced, and the branch keeps tracking what it tracked.
    readonly onto?: string;
    // While one is already running for the repo, push once more after it settles instead of joining it: the commit that
    // asked for this push may have been made after the running one read the branch. Several asks fold into one.
    readonly again?: boolean;
    // Who pressed Back up, the person a refusal is told to; absent, the sandbox's owner and maintainers hear it, as for a
    // push the back-up rule started.
    readonly by?: { readonly email: string };
    // What sent it, kept on the run (PushRun.sentBy): a Push pressed in a review, or backing up. A page tells by it whose
    // refusal to ask about, and which one the backup status already reports.
    readonly sentBy?: PushSentBy;
}

export interface PushRuns {
    // Resolves once the run is visible to `state`, not when it finishes: resolving early would hand the first poll an
    // `idle` read as already settled. Idempotent while one is running for the repo, unless `again` asks for one more.
    readonly start: (repo: string, dir: string, options: PushStartOptions) => Promise<void>;
    // The run as it stands: the terminal's name while going, the verdict once it settles.
    readonly state: (repo: string) => PushRun;
    // Stop it. A push git had not finished sending does not reach the remote; the run settles as cancelled. A push asked
    // for `again` is dropped with it: the Stop button was the owner's own hand.
    readonly cancel: (repo: string) => void;
    // Hears every settled run, however it ended; answers the unsubscribe.
    readonly onSettled: (listener: (run: PushRun) => void) => () => void;
    // Every repository's last run, running or settled: what `state` answers for each repository it has a run of.
    readonly held: () => readonly PushRun[];
    // How a pressed push gets past a remote that moved on, registered once following the remote is composed
    // (bootstrap/boot-schedulers.ts). A set without it, every copy's but the main tree's, settles such a push refused.
    readonly catchUpWith: (catchUp: CatchUp) => void;
}

const idle = (repo: string): PushRun => ({ status: "idle", repo, command: "", output: "" });

// The line shown in the pane and named on the card, without git's own global flags (those are for status/index reads,
// not readability here).
const commandLine = (args: readonly string[]): string => ["git", ...args].map(shellQuote).join(" ");

// Reason and refusedBy, only for an actual refusal: a killed push has no last word from git, and a passed one has
// nothing to explain.
const refusal = (run: RuleCommandRun): Pick<PushRun, "reason" | "refusedBy"> =>
    run.status === "failed" && run.timedOut !== true
        ? { reason: pushRefusalReason(run.output, "git refused the push"), refusedBy: pushRefusal(run.output, run.exitCode) }
        : {};

// A push somebody is waiting on, for the branch the remote moved: backing up by itself keeps to its own retries
// (remote/backup), and a review branch does not get past its own newer commits by merging another's.
const mayCatchUp = (options: PushStartOptions): boolean =>
    options.onto === undefined && (options.sentBy === "push" || options.by !== undefined);

// Feed row answering "why isn't my work on the remote"; a pass says nothing.
const feedLine = (settled: PushRun): string =>
    settled.timedOut === true
        ? `\`${settled.command}\` in ${settled.repo} hit its time limit and was killed, the push did not go.`
        : `\`${settled.command}\` in ${settled.repo} was refused${settled.refusedBy === undefined ? "" : ` by the ${settled.refusedBy}`}: ${settled.reason ?? "it could not run"}.`;

// A settled run as the log, the devices of whoever it is for and the feed hear it. A verdict reached while they are away
// travels to their devices; a cancel sends nothing, since the Stop button was their own hand.
const announceSettled = (services: PushRunDeps, settled: PushRun, tell: Audience): void => {
    services.logger.info(
        {
            repo: settled.repo,
            command: settled.command,
            status: settled.status,
            exitCode: settled.exitCode,
            refusedBy: settled.refusedBy,
            durationMs: Date.now() - (settled.startedAt ?? Date.now()),
        },
        "push: settled",
    );
    if (settled.status === "failed" || settled.status === "error") {
        void services.pushSender.notifyIfAway(pushRefused(settled), tell);
        void services.activity
            .append({ direction: "system", type: "git.push_refused", content: feedLine(settled), outcome: "error" })
            .catch((error: unknown) => services.logger.warn({ err: error, repo: settled.repo }, "push: activity append failed"));
    }
};

// The push's terminal, its commands run with the credential gateway's git rewrites under them, so Back up reaches a
// remote only the gateway holds the credential for (capabilities/broker/daemon-git-env.ts). A call's own env still wins.
const gatewayTerminal = (services: PushRunDeps & Pick<Services, "daemonGitEnv">): TerminalRunner => {
    const terminal = services.terminalRun;
    const routed = async (options: TerminalRunOptions): Promise<TerminalRunOptions> => ({
        ...options,
        env: { ...(await services.daemonGitEnv()), ...options.env },
    });
    return {
        visible: terminal.visible,
        running: terminal.running,
        run: async (session, command, options) => terminal.run(session, command, await routed(options)),
        tryRun: async (session, command, options) => terminal.tryRun(session, command, await routed(options)),
    };
};

// The daemon's own set (GitSlice.pushRuns), composed before the services it reads: each is fetched through `whole` per run.
export const daemonPushRuns = (whole: () => PushRunDeps & Pick<Services, "daemonGitEnv">): PushRuns =>
    createPushRuns({
        get logger() { return whole().logger; },
        get terminalRun() { return gatewayTerminal(whole()); },
        get pushSender() { return whole().pushSender; },
        get activity() { return whole().activity; },
        get workspace() { return whole().workspace; },
    });

// Files a run's state where its reads find it, and tells the card following it, which used to ask every 700 ms
// (runWatcher.ts).
const filed = (runs: Map<string, PushRun>, run: PushRun): void => {
    runs.set(run.repo, run);
    publishRuntimeChange("git-runs");
};

// One go of a push in the `job-push` terminal.
const runPush = async (
    services: PushRunDeps,
    running: PushRun,
    at: { readonly cwd: string; readonly timeoutMs: number; readonly signal: AbortSignal },
    publish: (run: PushRun) => void,
): Promise<RuleCommandRun> => {
    const { logger, terminalRun } = services;
    // No session without the tmux wrapper, or the browser would chase a tab nothing lists. Named only once the
    // command is actually in it, not while it waits for another repo's push ahead of it in the session.
    const session = terminalRun.visible ? PUSH_SESSION : undefined;
    return runRuleCommand(services, {
        command: running.command,
        ...at,
        session: PUSH_SESSION,
        window: "push",
        outputBytes: PUSH_OUTPUT_BYTES,
        onStarted: () => {
            logger.info(
                { repo: running.repo, command: running.command, session, waitedMs: Date.now() - (running.startedAt ?? Date.now()) },
                "push: started",
            );
            if (session !== undefined) {
                publish({ ...running, session });
            }
        },
    });
};

// `ceiling` is injectable only for the test proving a hung push times out rather than running forever; the daemon never
// overrides it.
// `services` is read per run, never at creation, so the daemon composes its set before the services it reads are done.
export const createPushRuns = (
    services: PushRunDeps,
    onPushed: (repo: string) => void = () => undefined,
    git: GitRunner = defaultGit,
    ceiling: { readonly timeoutMs?: number } = {},
): PushRuns => {
    const timeoutMs = ceiling.timeoutMs ?? PUSH_TIMEOUT_MS;
    const runs = new Map<string, PushRun>();
    const controllers = new Map<string, AbortController>();
    // Each repository with a push going, and who hears it end badly (PushStartOptions.by).
    const inFlight = new Map<string, Audience>();
    // Repos owed one more push once the running one settles, with where and how to run it.
    const owed = new Map<string, { readonly dir: string; readonly options: PushStartOptions }>();
    const listeners = new Set<(run: PushRun) => void>();
    let catchUp: CatchUp | undefined;

    const publish = (run: PushRun): void => filed(runs, run);

    // What a settled run means to everyone but the poller; one path whether the push ran or never started.
    const report = (settled: PushRun): PushRun => {
        publish(settled);
        announceSettled(services, settled, inFlight.get(settled.repo) ?? OPERATORS);
        if (settled.status === "passed") {
            // A push only moves ahead/behind locally; invalidating the scan is how the Changes response picks it up.
            onPushed(settled.repo);
        }
        for (const listener of listeners) {
            listener(settled);
        }
        return settled;
    };

    const settle = (running: PushRun, run: RuleCommandRun, stopped: Stopped = {}): PushRun =>
        report({
            ...running,
            status: run.status,
            ...(run.exitCode !== undefined ? { exitCode: run.exitCode } : {}),
            ...(run.timedOut !== undefined ? { timedOut: run.timedOut } : {}),
            finishedAt: Date.now(),
            output: run.output,
            ...refusal(run),
            ...stopped,
        });

    const execute = async (started: PushRun, dir: string, signal: AbortSignal, options: PushStartOptions): Promise<void> => {
        const { run, stopped } = await sendCatchingUp({
            started,
            branch: options.branch,
            catchUp: mayCatchUp(options) ? catchUp : undefined,
            attempt: (running) => runPush(services, running, { cwd: dir, timeoutMs, signal }, publish),
            publish,
            stoppedByHand: () => signal.aborted,
            logger: services.logger,
        });
        // Republished from what was last published, not from what an attempt began as: the session name landed in between.
        settle(runs.get(started.repo) ?? started, run, stopped);
    };

    const start = async (repo: string, dir: string, options: PushStartOptions): Promise<void> => {
        if (inFlight.has(repo)) {
            if (options.again === true) {
                owed.set(repo, { dir, options });
            }
            return;
        }
        inFlight.set(repo, options.by === undefined ? OPERATORS : peopleAudience([options.by.email]));
        // The owed push, started once this one is over; a failure to start it is the log's, never the settle's.
        const settleOwed = (): void => {
            const next = owed.get(repo);
            owed.delete(repo);
            if (next !== undefined) {
                void start(repo, next.dir, { ...next.options, again: false }).catch((error: Error) =>
                    services.logger.warn({ err: error, repo }, "push: the push owed after the last one could not start"),
                );
            }
        };
        const sent = opt("sentBy", options.sentBy);
        try {
            const plan = await pushPlan(dir, options, git);
            if (!plan.ok) {
                // `error`, not `failed`: nothing ran, so there's no command output to read, only git's situation
                // (git was never invoked).
                const now = Date.now();
                report({ status: "error", repo, command: "git push", startedAt: now, finishedAt: now, output: "", reason: plan.reason, ...sent });
                inFlight.delete(repo);
                settleOwed();
                return;
            }
            const running: PushRun = { status: "running", repo, command: commandLine(plan.args), startedAt: Date.now(), output: "", ...sent };
            const abort = new AbortController();
            controllers.set(repo, abort);
            publish(running);
            // Not awaited: the caller polls the published state instead; in-flight clears on settle, whichever way it goes.
            void execute(running, dir, abort.signal, options)
                .catch((error: unknown) => {
                    services.logger.warn({ err: error, repo }, "push: run failed");
                    publish({ ...running, status: "error", finishedAt: Date.now(), output: "" });
                })
                .finally(() => {
                    controllers.delete(repo);
                    inFlight.delete(repo);
                    settleOwed();
                });
        } catch (error) {
            inFlight.delete(repo);
            owed.delete(repo);
            throw error;
        }
    };

    return {
        start,
        state: (repo) => runs.get(repo) ?? idle(repo),
        held: () => [...runs.values()],
        catchUpWith: (given) => {
            catchUp = given;
        },
        cancel: (repo) => {
            owed.delete(repo);
            controllers.get(repo)?.abort();
        },
        onSettled: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
};
