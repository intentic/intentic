import { opt } from "../opt.js";
import { panelSession } from "@intentic/sandbox-contract/session-names";
import { isContainerPort } from "../ports/port-identity.js";
import { daemonListenerPorts, unambiguousListeners } from "../ports/port-vet.js";
import type { ServiceStatus } from "../processes/service-processes.js";
import type { Services } from "../composition.js";
import { join } from "node:path";
import { SingleFlight } from "@intentic/base/async";
import { cachedAsync } from "@intentic/base/held";
import type { ListeningPort } from "../ports/port-scan.js";
import { directoryOwner, oneServerPerDir, panelKey } from "./panels.js";

// What a panel's preview hostname serves, not what port the daemon assigned it: a repo may bind its own ports or run
// started by hand outside PORT, so listening sockets decide and the assigned port is only a first guess. The three
// states stay distinct since the panel shows a different screen for each.

interface PanelEndpoint {
    readonly port: number;
    readonly host?: "::1";
    readonly socket?: string;
}

const endpointOf = ({ port, host, socket }: ListeningPort): PanelEndpoint => ({
    port,
    ...opt("host", host === "::1" ? host : undefined),
    ...opt("socket", socket),
});

export interface PanelServer extends PanelEndpoint {
    // Which package inside the panel's directory bound this port (`_editor/web`); undefined at the directory root.
    readonly dir: string | undefined;
}

export type PanelUpstream =
    // `assigned`: whether this is the port the daemon handed the process. Only an assigned port may be forwarded
    // verbatim; a self-pinned port's host check may only accept localhost.
    | (PanelEndpoint & { readonly state: "serving"; readonly assigned: boolean })
    // Daemon-run, but nothing has bound a port yet: installing, compiling, or dying in its terminal.
    | { readonly state: "starting"; readonly unverified?: true }
    // Serving on several ports with no single preview port; names them all and lets the user pick.
    | { readonly state: "several"; readonly servers: readonly PanelServer[] }
    | { readonly state: "stopped"; readonly unverified?: true };

export type PanelUpstreamResolver = (key: string) => Promise<PanelUpstream>;

// Directory owning this panel's listeners: `<repo>`, or `<repo>/_apps/<app>` for a monorepo app. Matches by comparing
// DNS-safe keys (`panelKey`), since `--` can't be un-escaped unambiguously; undefined when no repo owns the key.
export const panelDirOf = (workspaceRoot: string, repos: readonly string[], key: string): string | undefined => {
    // Compares via `panelKey`, not a local escape: a name that can't form a hostname label never got one to claim.
    const own = repos.find((repo) => panelKey(repo) === key);
    if (own !== undefined) {
        return join(workspaceRoot, own);
    }
    const split = key.lastIndexOf("--");
    if (split <= 0) {
        return undefined;
    }
    const repo = repos.find((candidate) => panelKey(candidate) === key.slice(0, split));
    return repo === undefined ? undefined : join(workspaceRoot, repo, "_apps", key.slice(split + 2));
};

// The same exclusions apply when listing a panel and when opening its hostname.
export const panelListeners = async ({
    scanPorts,
    config,
    deviceTunnels,
}: Pick<Services, "scanPorts" | "config"> & { deviceTunnels: Pick<Services["deviceTunnels"], "ports"> }): Promise<ListeningPort[]> => {
    const rows = await scanPorts();
    const reserved = daemonListenerPorts(config);
    const tunnels = deviceTunnels.ports();
    return unambiguousListeners(rows).filter((row) => !reserved.has(row.port) && !tunnels.has(row.port));
};

// Every dev server answering under one panel's directory, one per package (a Vite binds its HMR channel and optimizer
// from the same dir); lowest port is the app's own, sidecars take whatever ephemeral port comes next.
const serversUnder = (dir: string, siblings: readonly string[], listeners: readonly ListeningPort[]): PanelServer[] => {
    const owner = directoryOwner([dir, ...siblings]);
    return oneServerPerDir(
        listeners
            .filter((listener) => listener.forwardable && listener.cwd !== undefined && owner(listener.cwd) === dir)
            .toSorted((a, b) => a.port - b.port)
            .map((listener) => ({
                ...endpointOf(listener),
                dir: listener.cwd === dir ? undefined : listener.cwd?.slice(dir.length + 1),
            })),
    );
};

interface PanelSockets {
    // Where this panel's own processes run: `<repo>`, or `<repo>/_apps/<app>` for one app instance.
    readonly dir: string | undefined;
    // Every other directory that could claim a socket, so the most specific match wins over a nested repo.
    readonly siblings: readonly string[];
    readonly listeners: readonly ListeningPort[];
    readonly assignedPort: number | undefined;
    readonly session?: string | undefined;
}

// Only fall back to cwd when the managed pane is unknown. A different pane on the
// assigned number is an independent server, even if it runs from the same directory. A container's says nothing of who
// started it, and one publishing the very number this panel was handed is this panel's.
export const assignedListener = (panel: PanelSockets): ListeningPort | undefined => {
    if (panel.assignedPort === undefined) {
        return undefined;
    }
    const candidates = panel.listeners.filter((row) => row.port === panel.assignedPort && row.forwardable);
    const exact = (panel.session === undefined ? undefined : candidates.find((row) => row.session === panel.session)) ?? candidates.find(isContainerPort);
    if (exact || panel.dir === undefined) {
        return exact;
    }
    const owner = directoryOwner([...panel.siblings, panel.dir]);
    return candidates.find((row) => (panel.session === undefined || row.session === undefined) && row.cwd !== undefined && owner(row.cwd) === panel.dir);
};

export const resolvePanelUpstream = (panel: PanelSockets): PanelUpstream => {
    const { assignedPort } = panel;
    const assigned = assignedListener(panel);
    if (assigned) {
        return { state: "serving", assigned: true, ...endpointOf(assigned) };
    }
    // Do not rediscover a rejected assignment by cwd alone.
    const servers =
        panel.dir === undefined
            ? []
            : serversUnder(
                  panel.dir,
                  panel.siblings,
                  panel.listeners.filter((row) => row.port !== assignedPort),
              );
    if (servers.length === 1 && servers[0] !== undefined) {
        const { dir: _dir, ...endpoint } = servers[0];
        return { state: "serving", assigned: false, ...endpoint };
    }
    if (servers.length > 1) {
        return { state: "several", servers };
    }
    return assignedPort === undefined ? { state: "stopped" } : { state: "starting" };
};

// Cache repository discovery, never the live destination. The socket scanner shares in-flight reads
// and skips the descriptor walk until a listener or its owning pane changes.
export const createPanelUpstreamResolver = (deps: {
    readonly workspaceRoot: string;
    readonly repos: () => Promise<readonly string[]>;
    readonly listeners: () => Promise<readonly ListeningPort[]>;
    readonly portOf: (key: string) => number | undefined;
    readonly serviceOf?: (key: string) => Pick<ServiceStatus, "leader" | "port"> | undefined;
    readonly ttlMs?: number;
    // The clock the scan window is read on; a test passes its own, since the suite's wall clock is shared and can be set.
    readonly now?: () => number;
}): PanelUpstreamResolver => {
    const repos = cachedAsync<undefined, readonly string[]>({ ttlMs: deps.ttlMs ?? 2000, now: deps.now ?? Date.now });
    const scans = new SingleFlight<undefined, readonly ListeningPort[]>();
    return async (key) => {
        const snapshot = await Promise.all([repos.get(undefined, deps.repos), scans.run(undefined, deps.listeners)]).catch(() => undefined);
        const assigned = deps.portOf(key);
        // Extension processes have a kernel session and no tmux pane or repository.
        const service = assigned === undefined ? deps.serviceOf?.(key) : undefined;
        if (snapshot === undefined) {
            return { state: assigned === undefined && !service ? "stopped" : "starting", unverified: true };
        }
        if (service) {
            const row = snapshot[1].find((item) => item.port === service.port && service.leader !== undefined && item.kernelSession === service.leader);
            return row ? { state: "serving", assigned: true, ...endpointOf(row) } : { state: "starting" };
        }
        return resolvePanelUpstream({
            dir: panelDirOf(deps.workspaceRoot, snapshot[0], key),
            siblings: snapshot[0].map((repo) => join(deps.workspaceRoot, repo)),
            listeners: snapshot[1],
            assignedPort: assigned,
            session: panelSession(key),
        });
    };
};
