import { join } from "node:path";
import { pathExists } from "@intentic/base/fs";
import { portCandidate } from "../ports/port-candidate.js";
import { AGENT_SESSION_PREFIX, JOB_SESSION_PREFIX, PANEL_SESSION_PREFIX, panelSession } from "@intentic/sandbox-contract/session-names";
import { forkedExec } from "@intentic/base/git";
import type { Logger } from "pino";
import { endSession } from "../seams/session-processes.js";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { freshPanes, panesChanged, recentPanes, SHARED_LISTING_MS } from "../terminal/pane-listing.js";
import { paneLines, SHELL } from "../terminal/pane-state.js";
import { watchPromptSignals } from "../terminal/prompt-signal.js";
import { sessionPanePids } from "../terminal/ending/session-kill.js";
import { isNoTmuxServer } from "../terminal/tmux-server.js";
import { withSavedPanels } from "./panel-records.js";
import { applyWorkload, type WorkloadClass } from "../workload/workload-class.js";
import { tmuxOn } from "../terminal/servers/tmux-servers.js";
import { tmuxListing } from "../terminal/tmux-watch.js";

export interface ProcessSpec {
    // User-started panels return at boot until explicitly stopped (panel-records.ts).
    readonly durable?: true;
    // Runs in a detached tmux session in `cwd`, with PORT (manager-assigned) and `env` set.
    readonly command: string;
    readonly cwd: string;
    readonly env?: Record<string, string>;
    // Extra env vars that also get the assigned port, for servers that read a non-PORT var (e.g. API_PORT).
    readonly portEnv?: readonly string[];
    // A one-shot job reports done once its shell returns to prompt; default panels run until session end.
    readonly oneShot?: true;
    // What the pane's shell and everything it runs are to the sandbox (workload-class.ts); absent is
    // a panel.
    readonly workload?: Extract<WorkloadClass, "panel" | "install" | "toolchain">;
    // Its programs may open windows: the run is handed the sandbox desktop's DISPLAY (ManagedProcessesOptions.desktopEnv)
    // when it starts, and again when a saved panel is restored, since the display can differ after a restart.
    readonly desktop?: true;
}

// launching: session exists, shell hasn't run the command yet
// installing: node_modules was missing at start, so pnpm install runs first, until its completion file appears
// starting: command is running, but nothing has bound a port yet
// exited: command returned to a prompt without the session ending, e.g. crashed at start
export type PanelLaunch = "launching" | "installing" | "starting" | "exited";

// Whether a run in `cwd` has its dependencies: a directory with no package.json has nothing for pnpm to install (a Cargo
// build fetches its own as it compiles), so only a Node directory without node_modules reads as an install to wait out.
const dependenciesThere = async (cwd: string): Promise<boolean> => !(await pathExists(join(cwd, "package.json"))) || (await pathExists(join(cwd, "node_modules")));

// The file the package manager writes last (pnpm/npm lockfile); node_modules itself appears within the first second, so
// it says nothing about completion.
const installFinished = async (cwd: string): Promise<boolean> =>
    (await pathExists(join(cwd, "node_modules", ".pnpm", "lock.yaml"))) || (await pathExists(join(cwd, "node_modules", ".package-lock.json")));

// A server as its session says it, for the daemon after the one that started it.
export interface StandingServer {
    readonly key: string;
    readonly port: number;
    readonly cwd: string;
}

// The tmux side of the manager, injectable so tests need no tmux binary. `states` reports every pane's foreground
// command in one call; absence means dead, so a listing that failed throws rather than answering empty.
export interface ProcessRunner {
    readonly launch: (session: string, spec: ProcessSpec & { port: number }) => Promise<void>;
    readonly kill: (session: string) => void | Promise<void>;
    // `recent` lets a timed sweep share a listing begun up to a second ago (pane-listing.ts); every other reader lists afresh.
    readonly states: (recent?: boolean) => Promise<Map<string, string>>;
    // Ends what a finished one-shot left running in its session, the shell at the prompt excepted.
    readonly endLeftovers?: (session: string) => Promise<void>;
    // The servers standing in sessions of theirs, whichever daemon started them.
    readonly servers?: () => Promise<readonly StandingServer[]>;
}

// Sweep interval; tmux gives no exit event, so liveness is only observable by asking, not pushed.
const POLL_MS = 2000;

export interface ManagedProcessesOptions {
    readonly historyRoot?: string;
    // Injectable in tests; production uses the image zsh's /run/intentic/shell watcher.
    readonly onPromptWatch?: (onSignal: () => void) => () => void;
    readonly logger?: Pick<Logger, "warn">;
    // The env that puts a `desktop` run's windows on the sandbox desktop (desktop/program-windows.ts), injected because
    // processes/ sits below desktop/. Absent, a `desktop` run starts with the env it was given.
    readonly desktopEnv?: (() => Promise<Record<string, string>>) | undefined;
}

// A `desktop` run's spec with the desktop's DISPLAY in its env; any other spec as it is. A desktop that will not start is
// said in the log and not in the way: the run starts without it, and a program that wanted a window says so in its own
// terminal.
const withDesktop = async (key: string, spec: ProcessSpec, options: ManagedProcessesOptions): Promise<ProcessSpec> => {
    if (spec.desktop !== true || options.desktopEnv === undefined) {
        return spec;
    }
    try {
        return { ...spec, env: { ...spec.env, ...(await options.desktopEnv()) } };
    } catch (error) {
        options.logger?.warn({ err: error, key }, "managed processes: the sandbox desktop could not be started for a run, which starts without it");
        return spec;
    }
};

/* THE ENVIRONMENT A MANAGED COMMAND IS TYPED INTO, as one pure function so the switches below can be asserted. */
export const launchEnv = (spec: ProcessSpec & { port: number }, path: string): Record<string, string> => ({
    UV_THREADPOOL_SIZE: "4",
    GOMAXPROCS: "4",
    // Cap Rolldown/Rayon/Tokio thread pools in dev panels by default (Vite 8 otherwise spawns ~109 threads per server on
    // a 24-thread host); any spec.env entry overrides these.
    RAYON_NUM_THREADS: "4",
    TOKIO_WORKER_THREADS: "4",
    ROLLDOWN_WORKER_THREADS: "4",
    ROLLDOWN_MAX_BLOCKING_THREADS: "4",
    ...spec.env,
    ...Object.fromEntries((spec.portEnv ?? []).map((name) => [name, String(spec.port)])),
    PATH: `${join(spec.cwd, "node_modules", ".bin")}:${path}`,
    PORT: String(spec.port),
    HISTFILE: `/tmp/intentic-panel-${spec.port}.zsh_history`,
    PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: "false",
});

// Ends every process a session's panes started, each pane's own shell excepted (session-processes.ts). Closing the
// session alone hangs up the shell's foreground job and nothing else: a turbo task or a `bun test` worker sits in a
// process group of its own and kept running after its check was stopped, beside the next run of the same check.
const endPanes = async (session: string): Promise<void> => {
    await Promise.all((await sessionPanePids(session)).map((leader) => endSession(leader)));
};

// What a server's session is marked with: the port it was given.
const SERVER_MARK = "@intentic_server";

const defaultRunner: ProcessRunner = {
    launch: async (session, spec) => {
        const envFlags = Object.entries(launchEnv(spec, process.env["PATH"] ?? "")).flatMap(([key, value]) => ["-e", `${key}=${value}`]);
        const marked = spec.oneShot === true ? [] : [";", "set-option", "-t", `=${session}:`, SERVER_MARK, String(spec.port)];
        // A lingering same-name session is a previous run's leftover, clear it and what it left running before creating
        // fresh. `=` forces an exact target match (a bare `-t panel-x` would prefix-match `panel-x--api`).
        await endPanes(session);
        await forkedExec("tmux", ["kill-session", "-t", `=${session}`]).catch(() => undefined);
        const created = await forkedExec("tmux", [
            "new-session",
            "-d",
            "-P",
            "-F",
            "#{pane_pid}",
            "-s",
            session,
            "-c",
            spec.cwd,
            ...envFlags,
            ...marked,
        ]);
        // Once it stands: a sweep's shared listing from before would read the new session as one already gone.
        panesChanged();
        // The pane's shell hangs off the tmux server, not the daemon, so it is put in its class here, at the prompt,
        // before it is handed the command: everything the command forks inherits the class.
        const shell = Number(created.stdout.trim());
        if (Number.isInteger(shell) && shell > 0) {
            await applyWorkload(shell, { class: spec.workload ?? "panel" });
        }
        // Sent via send-keys so Ctrl+C/↑ still work; trailing `:` is required for tmux to resolve the pane.
        await forkedExec("tmux", [
            "send-keys",
            "-t",
            `=${session}:`,
            "-l",
            spec.command,
            ";",
            "send-keys",
            "-t",
            `=${session}:`,
            "Enter",
        ]);
    },
    kill: async (session) => {
        await endPanes(session);
        await forkedExec("tmux", ["kill-session", "-t", `=${session}`]).catch(() => undefined);
        panesChanged();
    },
    endLeftovers: endPanes,
    servers: async () => {
        // `-u`: without a UTF-8 locale tmux prints the tabs as `_`, and no line would read as a server.
        const { stdout } = await forkedExec("tmux", ["-u", "list-sessions", "-F", `#{session_name}\t#{${SERVER_MARK}}\t#{session_path}`]).catch(
            (error: unknown) => {
                if (isNoTmuxServer(error)) {
                    return { stdout: "" };
                }
                throw error;
            },
        );
        return stdout.split("\n").flatMap((line) => {
            const [session = "", port = "", cwd = ""] = line.split("\t");
            return session.startsWith(PANEL_SESSION_PREFIX) && /^\d+$/u.test(port)
                ? [{ key: session.slice(PANEL_SESSION_PREFIX.length), port: Number(port), cwd }]
                : [];
        });
    },
    // One call for all sessions; pane_current_command at the prompt is how a oneShot's completion is seen. A shell exit
    // destroys the session, reporting as absence; no tmux server means no sessions. The listing is the runtime
    // sampler's too (pane-listing.ts), parsed by paneLines.
    states: async (recent) => {
        const states = new Map<string, string>();
        const listed = await (recent === true ? recentPanes(SHARED_LISTING_MS) : freshPanes()).catch((error: unknown) => {
            if (isNoTmuxServer(error)) {
                return undefined;
            }
            throw error;
        });
        for (const pane of paneLines(listed?.stdout ?? "")) {
            states.set(pane.name, pane.command);
        }
        return states;
    },
};

// The tmux server outlives a daemon restart; panel/agent-*/job-* sessions are killed at boot so 'stopped after a
// restart' holds. `exempt` spares a session the boot chain re-adopted instead of truncating.
export const killStaleManagedSessions = async (exempt: readonly string[] = []): Promise<void> => {
    try {
        const { panes } = await tmuxListing.fresh();
        const stale = new Map(
            panes.flatMap(({ session, on }) =>
                [PANEL_SESSION_PREFIX, AGENT_SESSION_PREFIX, JOB_SESSION_PREFIX].some((prefix) => session.startsWith(prefix)) && !exempt.includes(session)
                    ? [[session, on] as const]
                    : [],
            ),
        );
        await Promise.all([...stale].map(([name, on]) => tmuxOn(on, ["kill-session", "-t", `=${name}`]).catch(() => undefined)));
    } catch {
        // a server that would not be listed says of nothing that it is stale
    }
};

export interface ManagedProcesses {
    // Past the boot sweep: restarts saved user panels with `env`, the daemon's current credentials.
    readonly restore: (env: Record<string, string>) => Promise<void>;
    // Assigns a free port and starts the panel; no-op if already running, replacing a lingering session.
    readonly start: (repo: string, spec: ProcessSpec) => Promise<void>;
    // Re-tracks a session that survived a restart (a live one-shot the boot sweep spared); false if none exists.
    readonly adopt: (repo: string, spec: Pick<ProcessSpec, "oneShot">) => Promise<boolean>;
    // The servers an earlier daemon left standing, tracked again as they were; answers their sessions, for the boot sweep to
    // spare. Only where the program is switched without a new container (seams/restart/switch-in-place.ts).
    readonly adoptServers: () => Promise<readonly string[]>;
    // Kills the session (including a finished oneShot's lingering shell).
    readonly stop: (repo: string) => void | Promise<void>;
    readonly running: (repo: string) => boolean;
    // Resolves once the key is no longer running, however it ends (a one-shot back at its prompt, a session gone, a
    // stop); at once for a key not running. What an install's waiter awaits instead of asking `running` on a timer.
    readonly whenEnded: (repo: string) => Promise<void>;
    // A one-shot run's state, the only thing that tells an install or a check from a dev server once its shell is back
    // at a prompt; undefined for a dev-server panel and for a key this manager never ran.
    readonly runOf: (repo: string) => { readonly running: boolean; readonly finishedAt?: number } | undefined;
    // A launch hint. The live listener resolves the actual destination.
    readonly portOf: (repo: string) => number | undefined;
    readonly serverKeys: () => string[];
    // The one-shot runs still going (an install, a check), which this daemon alone knows the end of.
    readonly jobKeys: () => string[];
    // Start progress for a dev-server panel (PanelLaunch); undefined when not running or for a one-shot job.
    readonly launchOf: (repo: string) => Promise<PanelLaunch | undefined>;
    // SIGTERM shutdown path, kill every managed panel.
    readonly stopAll: () => void;
    // Calls `listener` with the key of every panel started from here on; answers the unsubscribe. What the workspace
    // apps' rest re-arms its check on (scaffold/app-rest.ts).
    readonly onStarted: (listener: (repo: string) => void) => () => void;
}

// One key the manager is running.
interface TrackedRun {
    port: number;
    oneShot: true | undefined;
    startedAt: number;
    sawJob: boolean;
    promptStreak: number;
    // For launch state: where the command runs, whether deps existed at start, last-seen foreground command.
    cwd: string;
    installed: boolean;
    lastCommand: string | undefined;
}

// Who waits on each running key's end (whenEnded), told the moment `untrack` lets it go rather than by a waiter asking
// `running` on a timer (2026-10-20).
const createEndings = () => {
    const waiting = new Map<string, Array<() => void>>();
    const end = (key: string): void => {
        const resolvers = waiting.get(key) ?? [];
        waiting.delete(key);
        for (const resolve of resolvers) {
            resolve();
        }
    };
    return {
        wait: (key: string): Promise<void> => new Promise((resolve) => waiting.set(key, [...(waiting.get(key) ?? []), resolve])),
        end,
        endAll: (): void => {
            for (const key of waiting.keys()) {
                end(key);
            }
        },
    };
};

// Who hears a value, each told in the order they came; `add` answers the unsubscribe.
const listeners = <T>() => {
    const heard = new Set<(value: T) => void>();
    return {
        tell: (value: T): void => {
            for (const listener of heard) {
                listener(value);
            }
        },
        add: (listener: (value: T) => void): (() => void) => {
            heard.add(listener);
            return () => void heard.delete(listener);
        },
    };
};

// Manages long-running tmux sessions (panels, dev servers, dockerd, one-shot jobs) by key. `running` means
// session-alive, not process-alive; a oneShot also completes once its shell returns to prompt.
export const createManagedProcesses = (runner: ProcessRunner = defaultRunner, options: ManagedProcessesOptions = {}): ManagedProcesses => {
    const watchPrompts = options.onPromptWatch ?? watchPromptSignals;
    const current = new Map<string, TrackedRun>();
    // Keys whose session is being made: a second start joins the first, since a launch of its own would end that session.
    const starting = new Map<string, Promise<void>>();
    // When each one-shot run completed, keyed like `current`: a finished run's shell sits at a prompt, so tmux alone
    // cannot tell it from a dev server nobody typed in. Bounded by the number of distinct one-shot keys a workspace
    // has (one per project per check), and a re-run replaces its own entry.
    const finishedRuns = new Map<string, number>();
    const endings = createEndings();
    const started = listeners<string>();
    let timer: NodeJS.Timeout | undefined;
    let unwatchPrompts: (() => void) | undefined;

    // Before this, a prompt sighting reads as a booting shell, not completion, unless the job was seen running.
    const ONE_SHOT_GRACE_MS = 10_000;

    // Untracks a key and publishes the change, since /panels and the terminals list both read `running` from here. A
    // died dev server and a finished oneShot are the two ways a panel stops without a Stop click. `completed` is false
    // for a Stop, which takes the session with it and so leaves nothing to remember.
    const untrack = (key: string, completed: boolean): void => {
        if (completed && current.get(key)?.oneShot !== undefined) {
            finishedRuns.set(key, Date.now());
        } else {
            finishedRuns.delete(key);
        }
        current.delete(key);
        endings.end(key);
        publishRuntimeChange("panels", "terminals");
    };

    const stopWatching = (): void => {
        if (timer !== undefined) {
            clearInterval(timer);
            timer = undefined;
        }
        unwatchPrompts?.();
        unwatchPrompts = undefined;
    };

    // A sweep that could not list the panes changes nothing: untracking on it would report every live run as finished.
    const sweepLogged = (fromPrompt: boolean, timed = false): void =>
        void sweep(fromPrompt, timed).catch((error: unknown) => options.logger?.warn({ err: error }, "managed processes: tmux panes could not be listed"));

    const ensureWatching = (): void => {
        // allow(product-polling): tmux announces no pane exit and a port opening pushes nothing; only while a panel is tracked, and a shell prompt sweeps at once.
        timer ??= setInterval(() => sweepLogged(false, true), POLL_MS);
        unwatchPrompts ??= watchPrompts(() => sweepLogged(true));
    };

    // A timed sweep shares the runtime sampler's listing; one a prompt woke reads afresh, since the prompt is the news.
    const sweep = async (fromPrompt = false, timed = false): Promise<void> => {
        const states = await runner.states(timed);
        for (const [key, entry] of current) {
            const command = states.get(panelSession(key));
            if (command === undefined) {
                // Session gone: a one-shot whose shell exited outright finished too, it just left nothing behind.
                untrack(key, true);
                continue;
            }
            // First non-shell sighting is the command starting; a later shell sighting is it exiting. Published on
            // change so a watching screen updates immediately.
            if (command !== SHELL) {
                entry.sawJob = true;
            }
            if (entry.lastCommand !== command) {
                entry.lastCommand = command;
                publishRuntimeChange("panels");
            }
            if (entry.oneShot === undefined) {
                continue;
            }
            if (command !== SHELL) {
                entry.promptStreak = 0;
                continue;
            }
            // One prompt is enough once a job was seen, since precmd itself says the command finished. Two consecutive
            // sightings cover what precmd can't tell apart: a still-booting shell, or the gap between chained `&&`
            // commands.
            entry.promptStreak += 1;
            const graceOk = Date.now() - entry.startedAt > ONE_SHOT_GRACE_MS;
            if ((fromPrompt && entry.sawJob) || (entry.promptStreak >= 2 && (entry.sawJob || graceOk))) {
                untrack(key, true);
                // The command is back at the prompt; anything it started that is still running is left over.
                void runner.endLeftovers?.(panelSession(key)).catch((error: unknown) => options.logger?.warn({ err: error, key }, "managed processes: a finished run's leftovers could not be ended"));
            }
        }
        if (current.size === 0) {
            stopWatching();
        }
    };

    const launch = async (key: string, spec: ProcessSpec): Promise<void> => {
        // A re-run of the same key is not the old run any more; its completion stops being a fact about now.
        finishedRuns.delete(key);
        const ready = await withDesktop(key, spec, options);
        const port = await portCandidate();
        // Looked at before the install its command opens with can have made the directory.
        const installed = await dependenciesThere(spec.cwd);
        await runner.launch(panelSession(key), { ...ready, port });
        current.set(key, {
            port,
            oneShot: spec.oneShot,
            startedAt: Date.now(),
            sawJob: false,
            promptStreak: 0,
            cwd: spec.cwd,
            installed,
            lastCommand: undefined,
        });
        // The session exists but isn't serving yet; the port sampler's later frame is what turns the row healthy.
        publishRuntimeChange("panels", "terminals");
        ensureWatching();
        started.tell(key);
    };

    // Mid-life: nothing of its start to narrate.
    const track = (key: string, command: string, spec: Pick<ProcessSpec, "oneShot">, port: number, cwd: string): void => {
        if (current.has(key)) {
            return;
        }
        // sawJob is true if the pane's current command isn't the shell, so a later prompt completes it without the boot grace.
        current.set(key, {
            port,
            oneShot: spec.oneShot,
            startedAt: Date.now(),
            sawJob: command !== SHELL,
            promptStreak: 0,
            cwd,
            installed: true,
            lastCommand: command,
        });
        publishRuntimeChange("panels", "terminals");
        ensureWatching();
    };

    return withSavedPanels(options, {
        start: async (key, spec) => {
            if (current.has(key)) {
                return;
            }
            const launching = starting.get(key) ?? launch(key, spec).finally(() => starting.delete(key));
            starting.set(key, launching);
            await launching;
        },
        onStarted: started.add,
        adopt: async (key, spec) => {
            const command = (await runner.states()).get(panelSession(key));
            if (command === undefined) {
                return false;
            }
            track(key, command, spec, 0, "");
            return true;
        },
        adoptServers: async () => {
            const servers = (await runner.servers?.()) ?? [];
            const states = servers.length === 0 ? new Map<string, string>() : await runner.states();
            return servers.flatMap(({ key, port, cwd }) => {
                const command = states.get(panelSession(key));
                if (command === undefined) {
                    return [];
                }
                track(key, command, {}, port, cwd);
                return [panelSession(key)];
            });
        },
        stop: async (key) => {
            const stopped = runner.kill(panelSession(key));
            untrack(key, false);
            if (current.size === 0) {
                stopWatching();
            }
            await stopped;
        },
        running: (key) => current.has(key),
        whenEnded: (key) => (current.has(key) ? endings.wait(key) : Promise.resolve()),
        runOf: (key) => {
            const entry = current.get(key);
            if (entry !== undefined) {
                return entry.oneShot === undefined ? undefined : { running: true };
            }
            const finishedAt = finishedRuns.get(key);
            return finishedAt === undefined ? undefined : { running: false, finishedAt };
        },
        portOf: (key) => current.get(key)?.port,
        serverKeys: () => [...current].flatMap(([key, run]) => (run.oneShot === undefined ? [key] : [])),
        jobKeys: () => [...current].flatMap(([key, run]) => (run.oneShot === undefined ? [] : [key])),
        launchOf: async (key) => {
            const entry = current.get(key);
            if (entry === undefined || entry.oneShot !== undefined) {
                return undefined;
            }
            if (!entry.sawJob) {
                return "launching";
            }
            if (entry.lastCommand === SHELL) {
                return "exited";
            }
            return entry.installed || entry.cwd === "" || (await installFinished(entry.cwd)) ? "starting" : "installing";
        },
        stopAll: () => {
            for (const key of current.keys()) {
                runner.kill(panelSession(key));
            }
            const stopped = current.size > 0;
            current.clear();
            endings.endAll();
            finishedRuns.clear();
            if (stopped) {
                publishRuntimeChange("panels", "terminals");
            }
            stopWatching();
        },
    });
};
