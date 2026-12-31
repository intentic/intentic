import type { CreateTerminalRequest, TerminalExitStatus, TerminalOutputResponse } from "@agentclientprotocol/sdk/unstable";
import { basename } from "node:path";
import type { TerminalRunner } from "../../terminal/terminal-run.js";
import { whenAborted } from "@intentic/base/async";
import { shellQuote } from "@intentic/sandbox-run/quote";
import type { AgentRequest } from "../../agent/providers/agent-request.js";
import { opt } from "../../opt.js";
import { createShellLines } from "../decorators/shell-line.js";
import { workloadStamp } from "../../seams/workload-stamp.js";

// ACP terminal/* over tmux: create runs the command in the agent-<id> session; the runner's promise later fills in
// output and exit code. terminal/output is empty mid-run, since the live view is the terminal panel. kill aborts the
// runner (SIGTERM); release of a still-running command kills it too.

// The shells an agent wraps a command line in (`bash -lc "…"`); the line itself is what the rulebook reads.
const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);
const SCRIPT_FLAG = /^-[a-z]*c$/;

// The shell line a terminal/create runs. An argv with arguments is quoted word by word, as written. A bare `command`
// is the agent's whole command line (`cd site && pnpm typecheck`): Zed runs it through a shell, so agents built
// against Zed (Devin's `devin acp`) send it that way, and quoted as one word it was a program named after the whole
// line, which every shell answers with 127 — Devin read that as a sandbox with no `ls`, `cd` or `pnpm`.
export const terminalLine = (request: Pick<CreateTerminalRequest, "command" | "args">): string => {
    const args = request.args ?? [];
    return args.length === 0 ? request.command : [request.command, ...args].map(shellQuote).join(" ");
};

// How many settled terminals' exit codes are kept past their release, for the tool call that reports on one later.
const EXITS_KEPT = 64;

// What a terminal/create runs, as the rulebook reads a command: the script a shell is handed, else the argv as one line.
export const terminalProgram = (request: Pick<CreateTerminalRequest, "command" | "args">): string => {
    const args = request.args ?? [];
    const [flag, script] = args;
    if (SHELLS.has(basename(request.command)) && flag !== undefined && SCRIPT_FLAG.test(flag) && script !== undefined) {
        return script;
    }
    return [request.command, ...args].join(" ");
};

// A terminal/create's line as the one command runner every judged shell shares rewrote it (shell-line.ts): its secret
// references resolved, the heavy-command table, the turn's worktree, through bin/tmux-run in the turn's session, and
// what it prints masked, since the agent reads a terminal's output itself. `env` is the turn's connector environment,
// which the line forwards into the pane by name, and the conversation that owns the pane.
export interface PreparedTerminal {
    readonly command: string;
    readonly env: Readonly<Record<string, string>>;
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

// The variables an agent set on its terminal, as the line's own first words: the rewritten line names only the turn's.
const withEnv = (line: string, env: CreateTerminalRequest["env"]): string => {
    const entries = (env ?? []).filter((entry) => ENV_NAME.test(entry.name));
    return entries.length === 0 ? line : `${entries.map((entry) => `export ${entry.name}=${shellQuote(entry.value)};`).join(" ")} ${line}`;
};

/**
 * One phase's terminal shell: `prepare` rewrites a create's line or throws the refusal; `dispose` once the phase ends.
 * `ended` is the turn's (TerminalTurn): a command that outlived its window has given its terminal back, and is ended here.
 */
export const acpTerminalShell = (request: Pick<AgentRequest, "spec" | "tools" | "signal">, session: string, terminals: boolean, ended: AbortSignal) => {
    const shell = createShellLines({ tools: request.tools, isolation: request.spec.isolation, owner: request.spec.conversationId, terminals, mask: true });
    whenAborted(ended, () => shell.endOpen(true));
    return {
        prepare: async (create: CreateTerminalRequest): Promise<PreparedTerminal> => {
            const said = await shell.line(withEnv(terminalLine(create), create.env), { session, cwd: create.cwd ?? request.spec.cwd }, request.signal);
            if ("refuse" in said) {
                throw new Error(said.refuse);
            }
            // The conversation in the wrapper's own environment, which stamps the pane's session as the turn's (tmux-run).
            const owner = request.spec.conversationId === undefined ? {} : workloadStamp(request.spec.conversationId);
            return { command: said.command, env: { ...request.tools.cliEnv, ...owner } };
        },
        dispose: shell.dispose,
    };
};

/** A command the daemon runs for an agent, wherever it runs. */
export interface TerminalCommand {
    /** How it ended and what it printed; never rejects. Without a code it was ended by a signal, or did not start. */
    readonly ended: Promise<{ readonly code: number | undefined; readonly output: string }>;
    readonly stop: () => void;
}

interface Handle {
    output: string;
    exit: TerminalExitStatus | undefined;
    killed: boolean;
    readonly limit: number | undefined;
    readonly command: TerminalCommand;
    readonly done: Promise<void>;
}

const stop = (handle: Handle): void => {
    if (handle.exit === undefined) {
        handle.killed = true;
        handle.command.stop();
    }
};

// The turn a terminal belongs to: the tmux session and folder it runs in, and the signal that ends it with the turn. One
// process serves many conversations, so a turn's end reaches its own handles by this and no others.
export interface TerminalTurn {
    readonly session: string;
    readonly cwd: string;
    readonly ended: AbortSignal;
}

/** What a terminal's handle knows of its command beyond the command itself. */
export interface TrackedCommand {
    readonly limit: number | undefined;
    // The agent asked for it to be ended already.
    readonly killed?: boolean;
}

export interface AcpTerminals {
    // `prepared`, the line the one command runner made of it, runs in place of the agent's own words. `call` is the id the
    // agent asked under.
    readonly create: (turn: TerminalTurn, request: CreateTerminalRequest, prepared: PreparedTerminal, call: string | number | null) => string | Promise<string>;
    // The terminal a request to create one made already, where a daemon before this one was asked and went before the agent
    // heard of it (acp-held-terminals.ts). Throws where nobody knows whether its command ran.
    readonly made?: (call: string | number | null) => string | undefined;
    readonly output: (terminalId: string) => TerminalOutputResponse | undefined;
    readonly waitForExit: (terminalId: string) => Promise<TerminalExitStatus> | undefined;
    readonly kill: (terminalId: string) => boolean;
    // How a terminal's command exited, kept a while past its release: the agent's tool_call_update that embeds the
    // terminal often arrives after it released it. Undefined while it runs, for a signal, or once forgotten.
    readonly exitCode: (terminalId: string) => number | undefined;
    readonly release: (terminalId: string) => void;
    // Aborts every live handle; called on connection teardown so a dead agent leaves no runaway panes.
    readonly disposeAll: () => void;
}

// The last EXITS_KEPT exit codes by terminal id, oldest forgotten first.
const exitMemory = () => {
    const exits = new Map<string, number>();
    return {
        settled: (id: string, code: number | undefined): void => {
            if (code === undefined) {
                return;
            }
            exits.set(id, code);
            const oldest = exits.keys().next();
            if (exits.size > EXITS_KEPT && oldest.done !== true) {
                exits.delete(oldest.value);
            }
        },
        read: (id: string): number | undefined => exits.get(id),
    };
};

/** The terminals of one connection, by the ids the agent names them by, whatever runs their commands. */
export const terminalBook = () => {
    const handles = new Map<string, Handle>();
    const exits = exitMemory();
    return {
        track: (id: string, command: TerminalCommand, { limit, killed = false }: TrackedCommand): void => {
            const done = command.ended.then(({ code, output }) => {
                handle.output = output;
                // A signal the agent did not ask for is a command that failed.
                handle.exit = { ...opt("exitCode", code ?? (handle.killed ? undefined : 1)), ...(handle.killed ? { signal: "SIGTERM" } : {}) };
                exits.settled(id, handle.killed ? undefined : code);
            });
            const handle: Handle = { output: "", exit: undefined, killed, limit, command, done };
            handles.set(id, handle);
        },
        // Ends the command of `id` with the turn it belongs to, where that ends before it.
        endWith: (id: string, ended: AbortSignal): void => {
            const handle = handles.get(id);
            if (handle !== undefined && handle.exit === undefined) {
                void handle.done.then(whenAborted(ended, () => stop(handle)));
            }
        },
        exited: exits.settled,
        // The commands still running, which nobody asks about by their id any more.
        letGo: (): TerminalCommand[] => {
            const running = [...handles.values()].flatMap((handle) => (handle.exit === undefined && !handle.killed ? [handle.command] : []));
            handles.clear();
            return running;
        },
        desk: {
            output: (terminalId: string): TerminalOutputResponse | undefined => {
                const handle = handles.get(terminalId);
                if (handle === undefined) {
                    return undefined;
                }
                const { limit, output } = handle;
                const truncated = limit !== undefined && output.length > limit;
                return {
                    output: truncated ? output.slice(output.length - limit) : output,
                    truncated,
                    ...(handle.exit !== undefined ? { exitStatus: handle.exit } : {}),
                };
            },
            waitForExit: (terminalId: string): Promise<TerminalExitStatus> | undefined => {
                const handle = handles.get(terminalId);
                return handle?.done.then(() => handle.exit ?? { exitCode: 1 });
            },
            exitCode: exits.read,
            kill: (terminalId: string): boolean => {
                const handle = handles.get(terminalId);
                if (handle === undefined) {
                    return false;
                }
                stop(handle);
                return true;
            },
            release: (terminalId: string): void => {
                const handle = handles.get(terminalId);
                if (handle !== undefined) {
                    stop(handle);
                    handles.delete(terminalId);
                }
            },
            disposeAll: (): void => {
                handles.forEach(stop);
                handles.clear();
            },
        },
    };
};

export const terminalId = (n: number): string => `acpterm-${String(n)}`;

/** A terminal's command as a child of the daemon's, which ends with it. */
export const commandHere = (runner: TerminalRunner, { session, cwd }: TerminalTurn, request: CreateTerminalRequest, prepared: PreparedTerminal): TerminalCommand => {
    const controller = new AbortController();
    return {
        ended: runner.tryRun(session, prepared.command, { cwd: request.cwd ?? cwd, window: "acp", env: prepared.env, signal: controller.signal, direct: true }).then(
            ({ code, output }) => ({ code, output }),
            // An aborted runner throws (the kill path); anything else is a spawn failure.
            () => ({ code: undefined, output: "" }),
        ),
        stop: () => controller.abort(),
    };
};

export const createAcpTerminals = (runner: TerminalRunner): AcpTerminals => {
    const book = terminalBook();
    let made = 0;
    return {
        ...book.desk,
        create: (turn, request, prepared) => {
            const id = terminalId((made += 1));
            book.track(id, commandHere(runner, turn, request, prepared), { limit: request.outputByteLimit ?? undefined });
            book.endWith(id, turn.ended);
            return id;
        },
    };
};
