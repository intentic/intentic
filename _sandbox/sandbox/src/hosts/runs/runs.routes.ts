import { errorMessage } from "@intentic/base/errors";
import { DEVICE_FEATURE_PROGRAMS, deviceSupports } from "@intentic/sandbox-contract/schemas/hosts";
import { isRunJob, RUN_TARGETS_FILE, type RunStart, type RunTargetsList, type RunTerminal } from "@intentic/sandbox-contract/schemas/run-targets";
import { runsContract } from "@intentic/sandbox-contract/contracts/runs.contract";
import { shellQuote } from "@intentic/sandbox-run/quote";
import { implement, ORPCError } from "@orpc/server";
import type { OrpcContext } from "../../app-env.js";
import type { Services } from "../../composition.js";
import type { TerminalRunner } from "../../terminal/terminal-run.js";
import { discoverRepos, ROOT_REPO, repoDirOf } from "../../workspace/layout/repo-discovery.js";
import { readRunFile } from "../../workspace/layout/run-file.js";
import { createRunJobs } from "./run-jobs.js";

// THE EDITOR'S "RUN ON <DEVICE>" (contracts/runs.contract.ts). A repository's targets are read off its own
// `.intentic/run.json` every time, like its checks: a commit or an agent can change the file between two openings. A run
// is the `devices run` command an agent would type, started in a terminal the owner watches; what lets that terminal act
// on the one computer it was started for is a grant minted for that computer, which ends with the run (device-door.ts).
// A job is started the same way; how it goes is this sandbox's to say, not the computer's (run-jobs.ts).

type RunsServices = Pick<Services, "capabilities" | "config" | "hostHub" | "panelToken" | "runGrants" | "deviceRuns" | "workspace" | "logger" | "terminalRun">;

// A run's terminal while it lasts: what it runs, what ends it (Stop, or Run pressed again), and its end.
interface LiveRun {
    readonly input: RunStart;
    readonly abort: AbortController;
    readonly ended: Promise<void>;
}

export const readRunTargets = async (root: string): Promise<RunTargetsList["repos"]> => {
    const repos = [ROOT_REPO, ...(await discoverRepos(root))];
    const read = await Promise.all(repos.map((repo) => readRunFile(root, repo)));
    return read.filter((entry) => entry !== undefined);
};

// A tmux session name from what the run is: letters, digits and dashes, under the `job-` prefix the terminals panel
// shows as a watchable job and the boot sweep clears.
export const runSession = (repo: string, target: string, device: string): string =>
    `job-run-${[repo, target, device]
        .join("-")
        .replace(/[^A-Za-z0-9-]+/g, "-")
        .replace(/-+/g, "-")
        .slice(0, 60)}`;

// The computer's refusal, in its own words, as the editor's error.
const refusal = (message: string): ORPCError<"CONFLICT", unknown> => new ORPCError("CONFLICT", { message });

// The computer named, connected and new enough to run programs, or the refusal saying which it is not.
const assertRunnable = (services: RunsServices, device: string): void => {
    const state = services.hostHub.state(device);
    if (!state.online) {
        throw refusal(`"${device}" is not connected right now`);
    }
    if (!deviceSupports(state.facts, DEVICE_FEATURE_PROGRAMS)) {
        throw refusal(`the agent on "${device}" is too old to run programs: update it there first`);
    }
};

// Who the computer records a stop from the Apps view as coming from ("stopped by the Apps view's Stop").
const RUN_VIEW_STOP = "the Apps view's Stop";

// The terminals runs happen in, one per target and computer: started holding a grant for that computer, and ended by
// Stop or by Run pressed again.
const createRunTerminals = (services: RunsServices, runner: TerminalRunner) => {
    const live = new Map<string, LiveRun>();
    const jobs = createRunJobs();
    // What an app the repository declares is handed to call this daemon by (panels.routes.ts), and so a job: the same
    // file's command, started by the same press. It is how one starts a CI run through the sandbox's own connection. A
    // build carried to a computer gets none: what it leaves running is not this sandbox's.
    const daemonDoor = { INTENTIC_DAEMON: `http://127.0.0.1:${services.config.sandbox.port}`, INTENTIC_PANEL_TOKEN: services.panelToken };

    // Ends a run's terminal: `devices run` building, pushing or following its program. The program itself is the
    // computer's to stop (deviceRuns); a terminal still building has none yet.
    const end = async (session: string): Promise<void> => {
        const held = live.get(session);
        if (held !== undefined) {
            held.abort.abort();
            await held.ended;
        }
    };

    // Opens the target's terminal on `devices <args>`, holding a grant for its one computer while it lasts.
    // How it ended is kept for a job; anything else is a program of the computer's, which says that itself.
    const open = async (input: RunStart, session: string, args: readonly string[], job = false): Promise<string> => {
        const grant = services.runGrants.mint(input.device);
        const command = ["devices", ...args].map(shellQuote).join(" ");
        const abort = new AbortController();
        if (job) {
            jobs.begin(session, input);
        }
        await new Promise<void>((done) => {
            const ended = runner
                .tryRun(session, command, {
                    cwd: repoDirOf(services.workspace.root, input.repo),
                    window: input.target,
                    env: { INTENTIC_RUN_GRANT: grant, INTENTIC_RUN_REPO: input.repo, ...(job ? daemonDoor : {}) },
                    signal: abort.signal,
                    onStarted: done,
                })
                .then(({ code, output }) => {
                    if (job) {
                        jobs.end(session, code, output);
                    }
                })
                .catch((error: Error) => {
                    if (abort.signal.aborted) {
                        jobs.forget(session);
                        return;
                    }
                    services.logger.warn({ err: errorMessage(error), session }, "run on device: the terminal job failed");
                    if (job) {
                        // Its command never ran, which a shell would answer with this code.
                        jobs.end(session, 127, errorMessage(error));
                    }
                })
                // The grant lasts as long as the run: a run that ended cannot act on the computer after it.
                .finally(() => {
                    services.runGrants.revoke(grant);
                    if (live.get(session)?.abort === abort) {
                        live.delete(session);
                    }
                    done();
                });
            live.set(session, { input, abort, ended });
        });
        return session;
    };

    const start = async (input: RunStart, job: boolean): Promise<string> => {
        const session = runSession(input.repo, input.target, input.device);
        // Run pressed again is a restart: the terminal still building or following the last run ends, and the new
        // `devices run` stops the program it left once its own build is ready (so a failed build leaves it going).
        // Asked again after each end: of two presses waiting on one terminal, the later ends the one the earlier opened.
        while (live.has(session)) {
            await end(session);
        }
        // Attached: the terminal follows the program's output, Ctrl+C in it stops the program, Ctrl+D leaves it.
        return await open(input, session, ["run", input.target, "--device", input.device, "--attach"], job);
    };

    // A program already running there, followed again (`devices attach`): the run's terminal was closed, or left with
    // Ctrl+D. A terminal of the target's still open is that program's already, or the build that replaces it.
    const attach = async (input: RunStart, id: string): Promise<string> => {
        const session = runSession(input.repo, input.target, input.device);
        if (live.has(session)) {
            return session;
        }
        return await open(input, session, ["attach", id, "--device", input.device]);
    };

    // The terminals still open for one computer's runs, for the Apps view to reopen.
    const on = (device: string): RunTerminal[] =>
        [...live.entries()]
            .filter(([, held]) => held.input.device === device)
            .map(([session, held]) => ({ repo: held.input.repo, target: held.input.target, session }));

    return { start, attach, end, on, jobs };
};

// The daemon's one runner by default: the terminals list reads it to say a job terminal still runs (so the editor keeps
// its tab), and the job reaper to keep it.
export const createRunsRoutes = (services: RunsServices, runner: TerminalRunner = services.terminalRun) => {
    const i = implement(runsContract).$context<OrpcContext>();
    const terminals = createRunTerminals(services, runner);

    return {
        targets: i.targets.handler(async () => {
            const [repos, cards] = await Promise.all([readRunTargets(services.workspace.root), services.capabilities.list()]);
            const devices = cards
                .filter((card) => card.kind === "device")
                .map((card) => {
                    const state = services.hostHub.state(card.id);
                    return {
                        id: card.id,
                        online: state.online,
                        programs: state.online && deviceSupports(state.facts, DEVICE_FEATURE_PROGRAMS),
                        allowed: card.kind === "device" && card.config.programs === "on",
                    };
                });
            return { repos, devices };
        }),
        start: i.start.handler(async ({ input }) => {
            const declared = await readRunFile(services.workspace.root, input.repo);
            const target = declared?.targets.find((entry) => entry.name === input.target);
            if (target === undefined) {
                throw new ORPCError("NOT_FOUND", {
                    message: declared?.error ?? `${input.repo} declares no run target called "${input.target}" in ${RUN_TARGETS_FILE}`,
                });
            }
            // It needs nothing of the computer's agent, so it is not asked whether that could take a program.
            if (isRunJob(target)) {
                if (input.device !== target.device) {
                    throw new ORPCError("BAD_REQUEST", { message: `"${input.target}" does its work on "${target.device}", not on "${input.device}"` });
                }
                return { session: await terminals.start(input, true) };
            }
            if (target.artifact === undefined) {
                throw new ORPCError("BAD_REQUEST", {
                    message: `"${input.target}" runs in the sandbox only: it declares a command and nothing to carry to a computer`,
                });
            }
            assertRunnable(services, input.device);
            return { session: await terminals.start(input, false) };
        }),
        attach: i.attach.handler(async ({ input }) => {
            assertRunnable(services, input.device);
            return { session: await terminals.attach({ repo: input.repo, target: input.target, device: input.device }, input.id) };
        }),
        active: i.active.handler(async ({ input }) => {
            const open = terminals.on(input.device);
            const jobs = terminals.jobs.on(input.device);
            const state = services.hostHub.state(input.device);
            if (!state.online || !deviceSupports(state.facts, DEVICE_FEATURE_PROGRAMS)) {
                return { runs: jobs, terminals: open };
            }
            try {
                return { runs: [...jobs, ...(await services.deviceRuns.list(input.device))], terminals: open };
            } catch (error) {
                services.logger.warn({ err: errorMessage(error), device: input.device }, "runs on device: the computer did not list them");
                // Said, not hidden: an empty list would read as "nothing runs there", which nobody checked.
                return { runs: jobs, terminals: open, error: errorMessage(error) };
            }
        }),
        stop: i.stop.handler(async ({ input }) => {
            const session = runSession(input.repo, input.target, input.device);
            const job = terminals.jobs.on(input.device).find((run) => run.repo === input.repo && run.name === input.target);
            await terminals.end(session);
            // A job is its terminal: ended with it, there is no program on the computer to stop.
            if (job !== undefined) {
                return { stopped: job.state === "running" ? [{ id: job.id, text: `Stopped ${input.target}.` }] : [] };
            }
            assertRunnable(services, input.device);
            try {
                if (input.id !== undefined) {
                    return { stopped: [{ id: input.id, text: await services.deviceRuns.stop(input.device, input.id, { by: RUN_VIEW_STOP }) }] };
                }
                return { stopped: await services.deviceRuns.stopNamed(input.device, input.target, RUN_VIEW_STOP) };
            } catch (error) {
                throw refusal(errorMessage(error));
            }
        }),
        output: i.output.handler(async ({ input }) => {
            const job = terminals.jobs.output(input.id, { since: input.since, lines: input.lines });
            if (job !== undefined) {
                return job;
            }
            assertRunnable(services, input.device);
            try {
                return await services.deviceRuns.output(input.device, input.id, { since: input.since, lines: input.lines });
            } catch (error) {
                throw refusal(errorMessage(error));
            }
        }),
    };
};
