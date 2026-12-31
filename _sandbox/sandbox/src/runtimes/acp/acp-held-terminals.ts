import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { CreateTerminalRequest } from "@agentclientprotocol/sdk/unstable";
import type { Services } from "../../composition.js";
import { UNKNOWN_OUTCOME } from "../../agent/run/held/asked-again.js";
import { type HeldRun, type HeldSource, sourceOfHolder, sourceOfLogs } from "../../agent/run/held/held-run.js";
import { startHolder } from "../../agent/run/held/holder-client.js";
import { HOLDER_FILES, present } from "../../sessions/held-files.js";
import { directRunEnv, type TerminalRunner } from "../../terminal/terminal-run.js";
import type { Workload } from "../../workload/workload-class.js";
import { type AcpPast, type NotedTerminal, noteTerminal } from "./acp-held.js";
import { type AcpTerminals, commandHere, type PreparedTerminal, terminalBook, type TerminalCommand, terminalId, type TerminalTurn } from "./acp-terminal.js";

// THE COMMANDS THE DAEMON RUNS FOR AN AGENT THAT OUTLIVES IT (acp-held.ts). The agent waits on them by an id, so each has a
// holder of its own beside the agent's, and goes on over a restart as the agent does. What was about to run is noted before
// it does: a daemon that finds nothing of a noted command tells the agent that nobody knows whether it ran, and never runs
// it a second time.

// What is kept of a command's output, the most a runner reads of one here (terminal-run.ts).
const OUTPUT_KEPT = 4 * 1024 * 1024;

/** The command of a holder, or of the logs one left. */
const commandBehind = (source: HeldSource): TerminalCommand => {
    const pieces: Buffer[] = [];
    let kept = 0;
    const said = (): string => Buffer.concat(pieces).toString("utf8");
    const { promise: ended, resolve } = Promise.withResolvers<Awaited<TerminalCommand["ended"]>>();
    const behind = source.open({
        output: (bytes) => {
            pieces.push(bytes);
            kept += bytes.length;
            for (let first = pieces[0]; first !== undefined && kept - first.length >= OUTPUT_KEPT; first = pieces[0]) {
                kept -= first.length;
                pieces.shift();
            }
        },
        // The pane shows what it says there, and a runner here reads its output alone.
        errors: () => undefined,
        exit: (code) => resolve({ code: code ?? undefined, output: said() }),
        lost: () => resolve({ code: undefined, output: `${said()}\n${UNKNOWN_OUTCOME}` }),
    });
    // The holder kills what does not end by itself (_sandbox/run-holder).
    return { ended, stop: () => behind.signal("SIGTERM") };
};

const NOBODY_KNOWS: TerminalCommand = { ended: Promise.resolve({ code: undefined, output: UNKNOWN_OUTCOME }), stop: () => undefined };

/** The terminals of a held agent's connection. */
export interface HeldTerminals extends AcpTerminals {
    /** The commands an earlier daemon began are ended with this turn, as those begun here are. */
    readonly belong: (turn: Pick<TerminalTurn, "ended">) => void;
    /** The commands still running as the agent goes, which nobody asks about by their terminal any more. */
    readonly letGo: () => readonly TerminalCommand[];
}

export const heldTerminals = async ({
    held,
    past,
    runner,
    workload,
    logger,
}: {
    readonly held: HeldRun;
    readonly past: AcpPast | undefined;
    readonly runner: TerminalRunner;
    readonly workload: Workload;
    readonly logger: Pick<Services["logger"], "warn">;
}): Promise<HeldTerminals> => {
    const book = terminalBook();
    const noted = past?.terminals ?? [];
    const lost = new Set<string>();
    let begun = noted.length;

    const outside = async (id: string, request: CreateTerminalRequest, prepared: PreparedTerminal, cwd: string): Promise<TerminalCommand | undefined> => {
        const place = await held.placeBeside(id);
        if (place === undefined) {
            return undefined;
        }
        try {
            await mkdir(place.logs, { recursive: true, mode: 0o700 });
            await startHolder(workload, { ...place, command: "bash", args: ["-c", prepared.command], cwd: request.cwd ?? cwd, env: directRunEnv(prepared.env) });
            return commandBehind(await sourceOfHolder(place.socket));
        } catch (error) {
            logger.warn({ err: error, terminal: id }, "acp: no holder started for a command of an agent that outlives the daemon, so the command ends with it");
            return undefined;
        }
    };

    const takeUp = async ({ id, limit, released, killed }: NotedTerminal): Promise<void> => {
        const place = await held.placeBeside(id);
        // The holder first: one that ends in between has written its last to the logs.
        const source =
            place === undefined
                ? undefined
                : ((await sourceOfHolder(place.socket).catch(() => undefined)) ?? ((await present(join(place.logs, HOLDER_FILES.exit))) ? sourceOfLogs(place.logs, 0) : undefined));
        if (source === undefined) {
            lost.add(id);
        }
        const command = source === undefined ? NOBODY_KNOWS : commandBehind(source);
        if (released) {
            // Only how it ended is still asked about, by the call it ran for.
            command.stop();
            void command.ended.then(({ code }) => book.exited(id, killed ? undefined : code));
            return;
        }
        book.track(id, command, { limit, killed });
        if (killed) {
            command.stop();
        }
    };
    // Before the agent's past is played, which may ask about any of them.
    await Promise.all(noted.map(takeUp));

    return {
        ...book.desk,
        create: async (turn, request, prepared, call) => {
            const id = terminalId((begun += 1));
            const limit = request.outputByteLimit ?? undefined;
            await noteTerminal(held, { id, call, ...(limit === undefined ? {} : { limit }) });
            // Stopped while it was written down: it never starts.
            turn.ended.throwIfAborted();
            book.track(id, (await outside(id, request, prepared, turn.cwd)) ?? commandHere(runner, turn, request, prepared), { limit });
            book.endWith(id, turn.ended);
            return id;
        },
        made: (call) => {
            const made = noted.find((terminal) => terminal.call === call);
            if (made !== undefined && lost.has(made.id)) {
                throw new Error(UNKNOWN_OUTCOME);
            }
            return made?.id;
        },
        belong: ({ ended }) => {
            for (const { id } of noted) {
                book.endWith(id, ended);
            }
        },
        letGo: book.letGo,
    };
};

/**
 * The commands that turns which ended by themselves left running (a dev server), each ended once its conversation has been
 * idle for as long as the warm process that would have had it is kept (acp-connection.ts). `agent` is whose process that is.
 */
export const leftRunning = (idleMs: number) => {
    const sessions = new Map<string, { readonly agent: string; readonly commands: Set<TerminalCommand>; timer: ReturnType<typeof setTimeout> | undefined }>();
    const end = (session: string): void => {
        const left = sessions.get(session);
        clearTimeout(left?.timer);
        sessions.delete(session);
        for (const command of left?.commands ?? []) {
            command.stop();
        }
    };
    return {
        /** A turn of the conversation is at work. */
        busy: (session: string): void => clearTimeout(sessions.get(session)?.timer),
        /** It is over, and these are still running. */
        idle: (agent: string, session: string, commands: readonly TerminalCommand[]): void => {
            const left = sessions.get(session) ?? { agent, commands: new Set(), timer: undefined };
            for (const command of commands) {
                left.commands.add(command);
                void command.ended.then(() => {
                    left.commands.delete(command);
                    if (left.commands.size === 0 && sessions.get(session) === left) {
                        end(session);
                    }
                });
            }
            clearTimeout(left.timer);
            if (left.commands.size > 0) {
                sessions.set(session, left);
                left.timer = setTimeout(() => end(session), idleMs);
                left.timer.unref();
            }
        },
        /** The agent is removed, and what it left running with it. */
        drop: (agent: string): void => {
            for (const [session, left] of sessions) {
                if (left.agent === agent) {
                    end(session);
                }
            }
        },
    };
};
