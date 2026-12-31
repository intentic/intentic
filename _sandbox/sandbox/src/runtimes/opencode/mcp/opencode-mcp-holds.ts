import { keyedLock } from "@intentic/base/async";
import type { OpenCodeClient } from "@opencode/client";
import { lookOnEvents, type OpenCodeEvents } from "../opencode-events.js";
import type { McpRemoteConfig, OpenCodeMcpServer } from "../opencode-mcp.js";

// How long a just-added server gets to connect; past it the turn goes without its tools rather than waiting longer. Its
// status is asked once after the add, then again each time OpenCode says it changed (`mcp.status.changed`).
const MCP_CONNECT_MS = 15_000;
// OpenCode rebuilds a directory's tool list 100ms after a server's tools change (2.0.26), and a session created before
// that sees the old list. So a turn whose servers just changed waits past the connect for that rebuild, which republishes
// the directory's registries (`agent.updated` among them, ~180ms after the connect on 2.4.5), and at most this long.
const MCP_SETTLE_MS = 300;

// The server a mount talks to: its client, and its event stream, which says when a server's status or a directory's
// tools changed.
interface McpServerHost {
    readonly client: OpenCodeClient;
    readonly events: Pick<OpenCodeEvents, "listen">;
}

// Resolves at the directory's next rebuild heard from now on, or once `ms` pass, or once the stream is gone.
const rebuilt = async (events: McpServerHost["events"], directory: string, ms: number): Promise<void> => {
    let heard = false;
    await lookOnEvents(
        events,
        (event) => {
            heard ||= event.type === "agent.updated" && event.location?.directory === directory;
            return heard;
        },
        () => heard,
        ms,
    );
};

// The MCP servers turns hold in each directory. OpenCode keeps one client per server name there, and two turns of one
// conversation can hold the same name at once, so each name's client carries its newest holder's config (that turn's
// bearer) and is removed once the last holder lets go. Changes to one name run in order, so the client ends on the
// newest holder whichever call lands first.
export const mcpHolds = (host: () => Promise<McpServerHost>) => {
    const holders = new Map<string, { readonly id: symbol; readonly config: McpRemoteConfig }[]>();
    // Which holder each name's client was last set to; absent once removed.
    const applied = new Map<string, symbol>();
    let inTurn = keyedLock();
    const keyOf = (directory: string, name: string): string => `${directory}\u0000${name}`;

    const connectedOrGone = async ({ client: opencode, events }: McpServerHost, directory: string, name: string): Promise<void> => {
        await lookOnEvents(
            events,
            (event) => event.type === "mcp.status.changed" && event.data.server === name,
            async () => {
                const listed = await opencode.mcp.list({ location: { directory } });
                const status = listed.data.find((server) => server.name === name)?.status.status;
                // add() schedules reconciliation: the name can be absent before its pending entry appears.
                return status !== undefined && status !== "pending";
            },
            MCP_CONNECT_MS,
        );
    };

    // Brings one name's client in line with its newest holder, after whatever change to it is already under way.
    // Resolves to whether this call changed what the directory offers.
    const settle = (server: McpServerHost, directory: string, name: string): Promise<boolean> => {
        const opencode = server.client;
        const key = keyOf(directory, name);
        return inTurn(key, async () => {
            const newest = holders.get(key)?.at(-1);
            if (applied.get(key) === newest?.id) {
                return false;
            }
            if (newest === undefined) {
                applied.delete(key);
                await opencode.mcp.remove({ server: name, location: { directory } });
                return true;
            }
            applied.set(key, newest.id);
            await opencode.mcp.add({ server: name, location: { directory }, config: newest.config });
            await connectedOrGone(server, directory, name);
            return true;
        })
            // a server OpenCode could not mount is a tool the turn goes without, not a failed turn
            .catch(() => false);
    };

    // The servers of a directory that are connected already, as an earlier daemon's turn mounted them.
    const connected = async ({ client: opencode }: McpServerHost, directory: string): Promise<ReadonlySet<string>> => {
        // a list that cannot be read has every server mounted afresh
        const listed = await opencode.mcp.list({ location: { directory } }).catch(() => undefined);
        return new Set((listed?.data ?? []).flatMap(({ name, status }) => (status.status === "connected" ? [name] : [])));
    };

    return {
        // `goesOn`: the turn is one an earlier daemon mounted these for, whose session may be in a call to one right now, so
        // those still connected stay as they are.
        mount: async (directory: string, servers: readonly OpenCodeMcpServer[], goesOn = false): Promise<() => Promise<void>> => {
            if (servers.length === 0) {
                return async () => {};
            }
            const served = await host();
            const id = Symbol("mount");
            const standing = goesOn ? await connected(served, directory) : undefined;
            for (const server of servers) {
                const key = keyOf(directory, server.name);
                holders.set(key, [...(holders.get(key) ?? []), { id, config: server.config }]);
                if (standing?.has(server.name) === true) {
                    applied.set(key, id);
                }
            }
            const changed = await Promise.all(servers.map((server) => settle(served, directory, server.name)));
            if (changed.some(Boolean)) {
                await rebuilt(served.events, directory, MCP_SETTLE_MS);
            }
            let released = false;
            return async () => {
                if (released) {
                    return;
                }
                released = true;
                for (const server of servers) {
                    const key = keyOf(directory, server.name);
                    const left = (holders.get(key) ?? []).filter((holder) => holder.id !== id);
                    if (left.length === 0) {
                        holders.delete(key);
                    } else {
                        holders.set(key, left);
                    }
                }
                await Promise.all(servers.map((server) => settle(served, directory, server.name)));
            };
        },
        // A stopped server took every client with it.
        forget: (): void => {
            holders.clear();
            applied.clear();
            inTurn = keyedLock();
        },
    };
};
