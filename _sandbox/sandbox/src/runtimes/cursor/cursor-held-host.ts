import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { AgentOptions } from "@cursor/sdk";
import type { HeldProcess } from "../../agent/run/held/held-process.js";
import type { HeldRun } from "../../agent/run/held/held-run.js";
import { MCP_PROXY_PATH } from "../../privacy/privacy-shield.js";
import { namespaceTargetOf, nsenterArgv } from "../../workload/namespace-entry.js";
import { spawnAs, type Workload } from "../../workload/workload-class.js";
import { begunBefore, noteBegun } from "./cursor-held.js";
import { HELD_TURN_ENV } from "./cursor-hook-script.js";
import { type CursorHost, endedWithDaemon, type NamespacedHostInput, runtimeCommand, runtimeEnv, type RuntimeProcess, type RuntimeSaid, sessionIn } from "./cursor-host.js";
import { lineOf, lineReader, ON_LINES } from "./cursor-lines.js";
import type { HostMessage, RuntimeMessage } from "./cursor-runtime-protocol.js";

// The Cursor SDK's own process for a turn whose agent outlives the daemon (agent/run/held): the one an anchored turn has
// (cursor-agent-runtime.ts), on plain pipes a holder keeps rather than on an IPC channel, which ends with the daemon. Every
// held turn has it, a turn in the main tree too, whose SDK otherwise runs in the daemon. It costs that turn a Node process.

/** A held runtime as the channel reads one: its lines as messages, and its exit told after its last word. */
class LinesRuntime extends EventEmitter implements RuntimeProcess {
    readonly stdout = null;
    readonly stderr = new PassThrough();
    private listening = true;

    constructor(private readonly process: HeldProcess) {
        super();
        process.stdout.on(
            "data",
            lineReader<RuntimeMessage>(({ message, at }) => {
                const said: RuntimeSaid = at === undefined ? message : { ...message, at };
                this.emit("message", said);
            }),
        );
        process.once("exit", (code: number | null, signal: NodeJS.Signals | null) => {
            const gone = (): void => void this.emit("exit", code, signal);
            if (process.stdout.readableEnded) {
                gone();
            } else {
                process.stdout.once("end", gone);
            }
        });
    }

    get connected(): boolean {
        return this.listening && !this.process.hasEnded;
    }

    get exitCode(): number | null {
        return this.process.exitCode;
    }

    get signalCode(): NodeJS.Signals | null {
        return this.process.signalCode;
    }

    send(message: HostMessage, callback: (error: Error | null) => void): boolean {
        return this.process.stdin.write(`${lineOf(message)}\n`, (error) => callback(error ?? null));
    }

    disconnect(): void {
        this.listening = false;
        this.process.stdin.end();
    }

    kill(signal: NodeJS.Signals): boolean {
        return this.process.kill(signal);
    }
}

/**
 * The turn's MCP servers as an agent that outlives the daemon reaches them. Those the privacy shield reads are called through
 * its proxy in the daemon (cursor-shield.ts), and that call too waits for one before the turn's relay (held/relay).
 */
const serversHeld = (options: AgentOptions, relay: string | undefined): AgentOptions => {
    if (relay === undefined || options.mcpServers === undefined) {
        return options;
    }
    const servers = Object.entries(options.mcpServers).map(([name, server]) => {
        const at = "url" in server ? URL.parse(server.url) : null;
        return [name, at?.hostname === "127.0.0.1" && at.pathname.startsWith(`${MCP_PROXY_PATH}/`) ? { ...server, url: `${relay}${at.pathname}${at.search}` } : server];
    });
    return { ...options, mcpServers: Object.fromEntries(servers) };
};

export interface HeldHostInput extends Omit<NamespacedHostInput, "namespace" | "spawn"> {
    readonly held: HeldRun;
    /** What its hooks show at the daemon's gate (cursor-hooks.ts). */
    readonly hookKey: string;
    /** The turn's namespace, where it has one of its own. */
    readonly namespace: NamespacedHostInput["namespace"] | undefined;
    readonly cwd: string;
}

/** Runs the turn's agent held; `otherwise` is how it runs where the turn's one held process is another one already. */
export const heldHost =
    (input: HeldHostInput, otherwise: () => CursorHost | Promise<CursorHost>): CursorHost =>
    async (resume, options) => {
        const { held, namespace } = input;
        const runtime = input.command ?? runtimeCommand();
        const args = [...runtime.args, input.sdkEntry ?? "", ON_LINES];
        // As cursor-host.ts enters it.
        const how =
            namespace === undefined
                ? { command: runtime.file, args, cwd: input.cwd }
                : nsenterArgv(namespaceTargetOf(namespace), namespace.cwd, runtime.file, args);
        const workload: Workload = { class: "agentRuntime", spawnDepth: input.spawnDepth };
        const env = { ...runtimeEnv(input.owner), [HELD_TURN_ENV]: input.hookKey };
        let printed: (text: string) => void = () => undefined;
        const child = held.spawn({
            workload,
            ...how,
            env,
            onStderr: (text) => printed(text),
            dispose: async () => undefined,
            tree: true,
            direct: () => endedWithDaemon(spawnAs(workload, how.command, how.args, { env, stdio: ["pipe", "pipe", "pipe"], detached: true, ...("cwd" in how ? { cwd: how.cwd } : {}) })),
        });
        if (child === undefined) {
            return (await otherwise())(resume, options);
        }
        const process = new LinesRuntime(child);
        printed = (text) => void process.stderr.write(text);
        return sessionIn(process, resume, serversHeld(options, held.relayOrigin), { sdk: input.sdk, logger: input.logger, begins: (call) => noteBegun(held, call), begun: begunBefore(held) });
    };
