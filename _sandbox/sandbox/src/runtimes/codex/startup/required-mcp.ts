import { whenAborted } from "@intentic/base/async";
import { z } from "zod";
import type { CodexAppServerConnection } from "../codex-app-server.js";

// The MCP servers a Codex turn may not start without (the hooks' gate, codex-hooks.ts): Codex calls a hook's server
// without waiting for it, so the turn waits for each to connect before turn/start instead.

const McpStatusSchema = z.object({ data: z.array(z.object({ name: z.string(), runtimeStatus: z.string().nullish().catch(undefined) }).loose()) });
// What Codex says as each MCP server's startup on a thread moves on (mcpServer/startupStatus/updated): starting, then
// ready, failed or cancelled. Checked against 0.174.
const McpStartupSchema = z.object({ threadId: z.string().nullish(), name: z.string(), status: z.string() }).loose();
const STARTUP_ENDED = new Set(["ready", "failed", "cancelled"]);

// How long a required server may take to connect. A door server is the daemon's own and connects in milliseconds; past
// this something is wrong, and the turn must not run without it.
const REQUIRED_MCP_WAIT_MS = 30_000;
const NOT_CONNECTING = new Set(["failed", "cancelled", "disabled", "authenticationRequired"]);

export const requiredMcpMissing = (name: string, state: string | undefined): string =>
    `The sandbox's ${name} server did not connect to Codex (${state ?? "no status"}), and this turn's safety policy runs through it, so the turn was not started. Send the message again; if it keeps happening, the daemon's log says why.`;

// Each server's last startup state on the thread, heard from the moment this is made: a server that turns ready
// between the status ask and its answer is in here, so no ending falls between the two.
const startupWatch = (connection: CodexAppServerConnection, threadId: string) => {
    const states = new Map<string, string>();
    const waiters = new Set<() => void>();
    const unwatch = connection.watch((notification) => {
        const update = notification.method === "mcpServer/startupStatus/updated" ? McpStartupSchema.safeParse(notification.params) : undefined;
        if (update?.success === true && (update.data.threadId ?? threadId) === threadId) {
            states.set(update.data.name, update.data.status);
            for (const waiter of waiters) {
                waiter();
            }
        }
    });
    return {
        // How the server's startup ended, once it has: undefined if the deadline passes or the turn is stopped first.
        ended: (name: string, deadline: number, signal: AbortSignal): Promise<string | undefined> =>
            new Promise((resolve) => {
                let done = false;
                let unwatchAbort = (): void => {};
                const settle = (state: string | undefined): void => {
                    done = true;
                    clearTimeout(timer);
                    unwatchAbort();
                    waiters.delete(look);
                    resolve(state);
                };
                const look = (): void => {
                    const state = states.get(name);
                    if (state !== undefined && STARTUP_ENDED.has(state)) {
                        settle(state);
                    }
                };
                const timer = setTimeout(() => settle(undefined), Math.max(0, deadline - Date.now()));
                waiters.add(look);
                look();
                if (!done) {
                    unwatchAbort = whenAborted(signal, () => settle(undefined));
                }
            }),
        stop: unwatch,
    };
};

// What the thread's own MCP runtime says of the server now.
const runtimeState = async (connection: CodexAppServerConnection, threadId: string, name: string): Promise<string | undefined> => {
    const listed = McpStatusSchema.safeParse(await connection.request("mcpServerStatus/list", { threadId, serverName: name, detail: "toolsAndAuthOnly" }));
    return listed.success ? (listed.data.data.find((server) => server.name === name)?.runtimeStatus ?? undefined) : undefined;
};

// Waits until every required server reads connected on the thread's own MCP runtime; throws when one cannot. Each is
// asked once; one still starting is then waited on through the startup Codex reports for it, and asked once more only
// if the deadline passes unreported, so a Codex that sends no startup reports still starts a server that connected.
export const requiredServers = async (
    connection: CodexAppServerConnection,
    threadId: string,
    names: readonly string[],
    signal: AbortSignal,
): Promise<void> => {
    if (names.length === 0) {
        return;
    }
    const deadline = Date.now() + REQUIRED_MCP_WAIT_MS;
    const startup = startupWatch(connection, threadId);
    try {
        for (const name of names) {
            const state = await runtimeState(connection, threadId, name);
            if (state === "connected") {
                continue;
            }
            const ended = state !== undefined && NOT_CONNECTING.has(state) ? undefined : await startup.ended(name, deadline, signal);
            const last = ended === undefined && !signal.aborted && !NOT_CONNECTING.has(state ?? "") ? await runtimeState(connection, threadId, name) : undefined;
            if (ended !== "ready" && last !== "connected") {
                throw new Error(requiredMcpMissing(name, ended ?? last ?? state));
            }
        }
    } finally {
        startup.stop();
    }
};
