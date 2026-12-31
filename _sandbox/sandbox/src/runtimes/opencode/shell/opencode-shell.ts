import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonValue } from "@intentic/base/fetch-json";
import { pathExists, writeFileAtomic } from "@intentic/base/fs";
import { forkedExec } from "@intentic/base/git";
import { shellQuote } from "@intentic/sandbox-run/quote";
import { agentSessionName } from "@intentic/sandbox-contract/session-names";
import { z } from "zod";
import { agentScript, followForeground, type ForegroundCall, NO_PROMPTS, settleForeground } from "../../../agent/tools/agent-terminals.js";
import type { BackgroundJobSeed } from "../../../agent/tools/jobs/background-jobs.js";
import { maskDeep, maskTargets, withheld } from "../../../agent/tools/agent-redaction.js";
import { writeAgentFile } from "../../../agent/tools/pane/command-file.js";
import { STATUS_FILE } from "../../../agent/tools/jobs/job-files.js";
import { makeRunDir, writeRunFiles } from "../../../agent/tools/jobs/run-files.js";
import { resolveCommandSecrets, type SecretAccess } from "../../../secrets/secret-access.js";
import { opt } from "../../../opt.js";
import { nativeBuilt } from "../../../seams/native-accel.js";
import { WORKLOAD_ENV } from "../../../seams/workload-stamp.js";
import { AGENT_SESSION_ENV } from "../../../system/boot/container-owner.js";
import { TMUX_RUN_BIN } from "../../../terminal/terminal-run.js";
import { shellPrefix } from "../../../workload/workload-class.js";
import { createHookSocket, type HookAnswer, type HookEndpoint } from "../../daemon-tools/hook-socket.js";
import type { SessionJudge } from "../opencode-permissions.js";
import { SHELL_SCRIPT_NAME, shellScript } from "./opencode-shell-script.js";
import { type HeldShell, SHELL_WAITS_FILE, SHELL_WAITS_MS, type ShellRun, type ShellRuns, shellRuns } from "./shell-runs.js";

// OpenCode's shell, routed through the daemon. OpenCode 2.0.26 runs every shell call as `<config shell> -c <command>`,
// with the session's environment (`session.environment`, which the daemon sets whole) plus OPENCODE_SESSION_ID, and only
// after the call's permission ask was answered. The daemon names its own script as that shell (opencode-shell-script.ts);
// the script asks here, by the session id, what to run:
// - a `{{secret:name}}` reference is resolved into its value only now, after the rulebook judged the reference-form
//   command (secrets/secret-access.ts), and an unknown or withheld name refuses the call;
// - the command runs in the conversation's tmux session through tmux-run, the way the Claude loop's Bash does
//   (agent/tools/agent-terminals.ts), so the terminal panel watches it live and the output filter cleans it;
// - what it prints comes back here to be masked, each stored value to its reference, before OpenCode (and so the model)
//   reads it. Only the shell's output: a file the read tool opens, a fetched page and an MCP result are not masked;
// - a pane command tmux-run returned still running (its soft timeout, or a prompt) is filed as a background job when the
//   script says it is done, and the script prints the note naming the job's id to `wait` on after what the command
//   printed, as a Claude Code turn's PostToolUse hook adds it (agent-terminals.ts settleForeground). 2026-11-02: 18 such
//   returns in 8 OpenCode conversations told the agent only where the output was;
// - a pane command a turn stops waiting on is asked back (`release`), so its shell ends and the command runs on as a job
//   instead of dying with the shell (opencode-leftovers.ts).

// What one shell call runs: refused with a sentence, or an argv, whether its output is masked on the way back, and the
// pane call it went to, settled once the script says it is done.
type ShellPlan =
    | { readonly refused: string }
    | { readonly argv: readonly string[]; readonly masked: boolean; readonly pane?: ForegroundCall | undefined };

export interface ShellRoute {
    readonly prepare: (call: { readonly command: string; readonly cwd: string }) => Promise<ShellPlan>;
    readonly mask: (text: string) => Promise<string>;
    // Follows a pane call an earlier daemon's turn put there, as if this one had (shell-runs.ts); undefined where nothing
    // could be filed as a job.
    readonly resume: (call: Omit<ForegroundCall, "unfollow">) => ForegroundCall | undefined;
    // A pane call that returned, by the run id the door gave it: the note the agent reads after its output, where it came
    // back still running and was filed as a job.
    readonly settle: (pane: ForegroundCall, run: string) => string | undefined;
    // Asks every pane command of this route still running back from its call now (bin/tmux-run's `release`), so the
    // shell it runs in ends and the command runs on as a job, its note opening with `why`; answers the commands asked
    // back. None where nothing could be filed as a job (no pane, no job seed).
    readonly release: (why: string) => Promise<readonly string[]>;
    // Whether a command still running when its call comes back is filed as a job: run in a pane, with a job seed.
    readonly adopts: boolean;
}

// The pane a turn's commands run in: its tmux session, the agent session stamped on its processes, the environment names
// forwarded into it (a pane inherits the tmux server's environment, not the caller's), and the conversation it is
// stamped for.
interface ShellPane {
    readonly session: string;
    readonly agentSession: string;
    readonly forward: readonly string[];
    readonly owner?: string;
}

interface ShellRouteOptions {
    // The turn's secret seam: resolves references in a command and lists the values its output is masked by. Absent,
    // a command runs as written and its output is passed through.
    readonly secrets?: SecretAccess;
    // Absent runs the command plainly, outside any pane (tmux-run is not in this image, or the operator turned it off).
    readonly pane?: ShellPane;
    // Called as a command goes into the pane, so the turn can surface the session in the panel.
    readonly surfaced?: () => void;
    // Where a call's run files are written; the system temp dir by default.
    readonly runRoot?: string;
    // Where a pane command that comes back still running is filed as a job (AgentRequest.hooks.backgroundJobs); absent, it
    // is let go as tmux-run left it, still running with nothing to wait on.
    readonly jobs?: BackgroundJobSeed | undefined;
}

// The bash every command runs in, by its own path: the daemon's script is named `bash` (so OpenCode's description and
// its command scanner read the shell as bash), and is not on any PATH, so nothing resolves back to it.
const REAL_BASH = "/bin/bash";

// Every pane command is demoted like the Claude loop's (workload-class.ts).
const POLITE = shellPrefix({ class: "command" });

// A window name from the command's first word, in the session names' charset since tmux-run reads it unquoted.
const windowOf = (command: string): string => {
    const slug = (command.trim().split(/\s+/)[0] ?? "")
        .toLowerCase()
        .replaceAll(/[^a-z0-9_-]+/g, "-")
        .replaceAll(/^-+|-+$/g, "")
        .slice(0, 24);
    return slug === "" ? "run" : slug;
};

// Environment names as tmux-run's `-e` flags: names only, valid identifiers only; tmux-run reads each value from its
// own environment, which is the session's.
const forwardFlags = (names: readonly string[]): string[] => names.flatMap((name) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? ["-e", name] : []));

// The pane's run, by file as the Claude loop's hook writes it, so no command rides an argv a `pkill -f` could match.
const paneArgv = async (pane: ShellPane, said: string, executed: string, runRoot: string) => {
    const dir = await makeRunDir(runRoot);
    const agent = await writeAgentFile(dir, executed, said);
    const owner = pane.owner !== undefined && /^[A-Za-z0-9_-]+$/u.test(pane.owner) ? `${WORKLOAD_ENV}=${pane.owner} ` : "";
    await writeRunFiles(dir, [
        { name: "line", content: `${AGENT_SESSION_ENV}=${shellQuote(pane.agentSession)} ${owner}${POLITE}${NO_PROMPTS}${agentScript(agent)}\n` },
        { name: "said", content: said },
        { name: "name", content: windowOf(said) },
    ]);
    return { argv: [TMUX_RUN_BIN, ...forwardFlags(pane.forward), "-f", join(dir, "line"), pane.session], dir };
};

// What bin/tmux-run returns on, the command running on, once the daemon writes it beside the capture.
export const RELEASE_FILE = "release";

// Asks one pane call back; false where its command already finished (or its dir is gone with it).
const askBack = async (call: ForegroundCall): Promise<boolean> => {
    if (await pathExists(join(call.dir, STATUS_FILE))) {
        return false;
    }
    try {
        await writeRunFiles(call.dir, [{ name: RELEASE_FILE, content: "" }]);
        return true;
    } catch {
        // a dir tmux-run already removed is a command that finished, with nothing to ask back
        return false;
    }
};

export const shellRouteOf = (options: ShellRouteOptions): ShellRoute => {
    // The pane calls not yet settled, each with why it was asked back, once it was.
    const live = new Map<ForegroundCall, string | undefined>();
    const follow = (call: Omit<ForegroundCall, "unfollow">): ForegroundCall | undefined => {
        const pane = options.jobs === undefined || options.pane === undefined ? undefined : followForeground(call, options.pane.owner);
        if (pane !== undefined) {
            live.set(pane, undefined);
        }
        return pane;
    };
    return {
        adopts: options.pane !== undefined && options.jobs !== undefined,
        prepare: async ({ command }) => {
            const resolved = options.secrets === undefined ? { command } : await resolveCommandSecrets(command, options.secrets, "shell", "shell", options.runRoot ?? tmpdir());
            if ("refusal" in resolved) {
                return { refused: `Not run: ${resolved.refusal}` };
            }
            const masked = options.secrets !== undefined;
            if (options.pane === undefined) {
                return { argv: [REAL_BASH, "-c", resolved.command], masked };
            }
            const { argv, dir } = await paneArgv(options.pane, command, resolved.command, options.runRoot ?? tmpdir());
            options.surfaced?.();
            // Followed for a prompt from the start, as a Claude Code turn's foreground call is, where a job could be filed.
            return { argv, masked, pane: follow({ dir, command, session: options.pane.session, description: undefined, startedAt: Date.now() }) };
        },
        resume: follow,
        settle: (pane, run) => {
            const why = live.get(pane);
            live.delete(pane);
            const note = options.jobs === undefined ? undefined : settleForeground(options.jobs, pane, run, undefined);
            return note === undefined || why === undefined ? note : `${why} ${note}`;
        },
        release: async (why) => {
            const calls = [...live.entries()].flatMap(([call, asked]) => (asked === undefined ? [call] : []));
            // Marked before the first is asked, so a second release meanwhile names none of them again.
            for (const call of calls) {
                live.set(call, why);
            }
            const back = await Promise.all(calls.map(askBack));
            return calls.flatMap((call, at) => {
                if (back[at] === true) {
                    return [call.command];
                }
                // Finished after all; one settled meanwhile is no longer held here.
                if (live.has(call)) {
                    live.set(call, undefined);
                }
                return [];
            });
        },
        // Read per call, so a credential stored mid-turn masks from the next stretch of output on.
        mask: async (text) => {
            if (options.secrets === undefined) {
                return text;
            }
            const targets = maskTargets(await options.secrets.list());
            // SAFETY: maskDeep maps a string to a string; it only walks into arrays and objects.
            return targets.length === 0 ? text : (maskDeep(text, targets) as string);
        },
    };
};

/** What of a session's id its pane is named by, which the boot spares a held turn's by (agent/run/held/held-engine.ts): see `shellPaneOf`. */
export const paneKeyOf = (sessionId: string): string => sessionId.slice(-8);

/**
 * The pane a turn's root session runs its commands in, its subagents' too; undefined where the session id names no tmux
 * session. Named from the id's tail: an OpenCode id is `ses_`, then its creation time, then a random part, and the
 * shared derivation keeps only eight characters, which from the front would be the same for every session made the
 * same hour.
 */
export const shellPaneOf = (rootSession: string, forward: readonly string[], owner: string | undefined): ShellPane | undefined => {
    const session = agentSessionName(paneKeyOf(rootSession));
    return session === undefined ? undefined : { session, agentSession: rootSession, forward, ...opt("owner", owner) };
};

const PrepareSchema = z.object({ session: z.string(), command: z.string(), cwd: z.string().catch("") });
const OutputSchema = z.object({ session: z.string(), run: z.string().optional(), output: z.string() });
const DoneSchema = z.object({ run: z.string() });

// What the script prints instead of running, when the daemon could not say how.
const NOT_PREPARED = "Not run: the sandbox daemon could not prepare this command.";
const NOBODY_PREPARES = "Not run: the turn this command belongs to has ended in the sandbox.";

// The words a masked run's output is withheld with once the daemon no longer holds the route it was prepared with.
export const RUN_GONE = "the turn this command was started for has ended, so nothing could mask what it printed";

// How long a masked run's route is held for a script that never said it was done (it was killed): longer than any shell
// OpenCode waits on, short enough that a daemon running for weeks does not keep every turn's seam.
const RUN_HELD_MS = 24 * 3_600_000;

const paneFacts = ({ dir, command, session, description, startedAt }: ForegroundCall): NonNullable<ShellRun["pane"]> => ({ dir, command, session, ...opt("description", description), startedAt });

/**
 * The daemon's end of the script: `/prepare` turns a session's command into what to run, `/output` masks what it
 * printed, `/done` lets go of the run and answers the note for a pane call that came back still running. A session no turn registered (OpenCode's own command interpolation, a session the
 * daemon is not driving) runs its command as written, unmasked, as its permission asks get the standing yes. A masked
 * run is masked by the route it was prepared with for as long as it prints, even past its turn's end (a stopped turn's
 * command that is still printing, whose result OpenCode keeps for the session's next turn), and withheld if that route is
 * gone. A prepare that failed refuses the call; a mask that failed answers no output, which the script reads as withheld
 * from there on.
 *
 * Where the server outlives the daemon (`held`), a session with no turn waits for the one that may still take it up and
 * is refused where none does, and a run an earlier daemon prepared is answered by its session's turn of now.
 */
export const shellDoor = (routeOf: (session: string) => ShellRoute | undefined, now: () => number = Date.now, held?: { readonly door: HeldShell["door"]; readonly kept: ShellRuns }) => {
    const runs = new Map<string, { readonly route: ShellRoute; readonly at: number; readonly masked: boolean; readonly pane: ForegroundCall | undefined }>();
    const forgetStale = (): void => {
        for (const [run, held] of runs) {
            if (now() - held.at > RUN_HELD_MS) {
                held.pane?.unfollow();
                runs.delete(run);
            }
        }
    };
    const routeFor = async (session: string): Promise<ShellRoute | undefined> => routeOf(session) ?? (await held?.door.judgeOf(session))?.shell;
    // The run `run` was prepared as: this daemon's own, or one an earlier daemon left on file.
    const runOf = async (run: string): Promise<{ readonly route: ShellRoute; readonly pane: ForegroundCall | undefined } | undefined> => {
        const known = runs.get(run);
        if (known !== undefined || held === undefined) {
            return known;
        }
        const left = await held.kept.find(run);
        const route = left === undefined ? undefined : await routeFor(left.session);
        if (left === undefined || route === undefined) {
            return undefined;
        }
        // Two answers for one run can be waiting here at once; the first to come through took it up.
        const { pane, at, masked } = left;
        const taken = runs.get(run) ?? { route, at, masked, pane: pane === undefined ? undefined : route.resume({ ...pane, description: pane.description }) };
        runs.set(run, taken);
        return taken;
    };
    return {
        "/prepare": {
            answer: async (payload: JsonValue): Promise<HookAnswer> => {
                const call = PrepareSchema.parse(payload);
                const route = await routeFor(call.session);
                if (route === undefined && held !== undefined) {
                    return { refused: NOBODY_PREPARES };
                }
                const plan = route === undefined ? { argv: [REAL_BASH, "-c", call.command], masked: false } : await route.prepare(call);
                if ("refused" in plan) {
                    return { refused: plan.refused };
                }
                const pane = "pane" in plan ? plan.pane : undefined;
                const masked = plan.masked && route !== undefined;
                if (route === undefined || (!masked && pane === undefined)) {
                    return { argv: [...plan.argv], masked: false };
                }
                forgetStale();
                const run = randomUUID();
                runs.set(run, { route, at: now(), masked, pane });
                await held?.kept.keep(run, { session: call.session, at: now(), masked, ...opt("pane", pane === undefined ? undefined : paneFacts(pane)) });
                return { argv: [...plan.argv], masked, run };
            },
            unreadable: { refused: NOT_PREPARED },
            failed: () => ({ refused: NOT_PREPARED }),
        },
        "/output": {
            answer: async (payload: JsonValue): Promise<HookAnswer> => {
                const { session, run, output } = OutputSchema.parse(payload);
                const route = run === undefined ? routeOf(session) : (await runOf(run))?.route;
                if (route === undefined) {
                    return run === undefined ? { output } : { withheld: RUN_GONE };
                }
                return { output: await route.mask(output) };
            },
            unreadable: {},
            failed: (error) => ({ withheld: withheld(error) }),
        },
        // The run let go of; a pane call that came back still running is filed as a job here, and its note answered for the
        // script to print after the command's output.
        "/done": {
            answer: (payload: JsonValue): HookAnswer | Promise<HookAnswer> => {
                const { run } = DoneSchema.parse(payload);
                const settled = (prepared: Awaited<ReturnType<typeof runOf>>): HookAnswer => {
                    runs.delete(run);
                    const note = prepared?.pane === undefined ? undefined : prepared.route.settle(prepared.pane, run);
                    return note === undefined ? {} : { note };
                };
                return held === undefined ? settled(runs.get(run)) : runOf(run).then(settled).finally(() => held.kept.drop(run));
            },
            unreadable: {},
        },
    } satisfies Readonly<Record<string, HookEndpoint>>;
};

export interface ShellHost {
    // The program OpenCode is told to run as its shell, written fresh for every boot (the script names this daemon's node
    // and socket), with its socket listening before any command could ask; undefined where the daemon does not route it.
    readonly path: () => Promise<string | undefined>;
    readonly close: () => Promise<void>;
    // No server runs whose shells could come back to have their output masked: what was kept of their runs goes.
    readonly forget: () => Promise<void>;
}

const NATIVE_PROBE_MS = 5_000;

// The native shell (native/opencode-shell.c) where it was built and runs: with no session named it is bash, so running
// nothing through it says so. One built on another machine is as good as none.
const nativeShell = async (): Promise<Buffer | undefined> => {
    const built = nativeBuilt("opencode-shell");
    try {
        await forkedExec(built, ["-c", ":"], { env: {}, timeout: NATIVE_PROBE_MS });
        return await readFile(built);
    } catch {
        return undefined; // the script stands in
    }
};

/**
 * The shell for one OpenCode service: the program, and the 0600 socket it asks over, in `dir` (owner-only: what can write
 * to the socket can have commands prepared). A command is placed by its session on the service's judges, and runs the
 * way that turn's judge says. No `dir`, no routing: OpenCode keeps its own shell.
 */
export const shellHost = (dir: string | undefined, judges: ReadonlyMap<string, Pick<SessionJudge, "shell">>, held?: HeldShell): ShellHost => {
    if (dir === undefined) {
        return { path: async () => undefined, close: async () => {}, forget: async () => {} };
    }
    const kept = shellRuns(dir);
    const socketPath = join(dir, "shell.sock");
    const socket = createHookSocket(
        socketPath,
        shellDoor((session) => judges.get(session)?.shell, Date.now, held === undefined ? undefined : { door: held.door, kept }),
    );
    return {
        path: async () => {
            const path = join(dir, SHELL_SCRIPT_NAME);
            await mkdir(dir, { recursive: true, mode: 0o700 });
            // Renamed into place: the one there may still be running a command, and a program that runs cannot be written to.
            // The native shell starts in about a millisecond, the script a node for every command; both find the daemon at the
            // socket beside them, so either is a copy here and never a link.
            await writeFileAtomic(path, (await nativeShell()) ?? shellScript(socketPath, process.execPath), 0o755);
            // What has either wait for the daemon after this one, rather than refuse, when nobody answers the socket.
            const waits = join(dir, SHELL_WAITS_FILE);
            await (held === undefined ? rm(waits, { force: true }) : writeFileAtomic(waits, String(SHELL_WAITS_MS), 0o600));
            await socket.listen();
            return path;
        },
        close: socket.close,
        forget: held === undefined ? async () => undefined : kept.clear,
    };
};
