import { readdir, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";
import { mapPool } from "@intentic/base/async";
import { cachedAsync } from "@intentic/base/held";
import { listenerTables } from "../system/resources/proc/listener-tables.js";
import { parentPid, parseProcStat } from "../system/resources/proc-stat.js";

// Discovers every listening TCP socket via procfs, no lsof/ss dependency. The only way to see ports bound outside the
// managed-process registry: a terminal's dev servers, an agent's ad-hoc process, a docker-proxy.

// The address the proxy must dial to reach a listener; not always 127.0.0.1, a `localhost` bind can land on IPv6-only
// (Vite does this).
export type LoopbackHost = "127.0.0.1" | "::1";

export interface ListeningPort {
    readonly port: number;
    readonly host: LoopbackHost;
    // Whether dialing `host` actually reaches it; false for a loopback alias like Docker's 127.0.0.11 DNS.
    readonly forwardable: boolean;
    readonly pid?: number;
    readonly command?: string;
    readonly cwd?: string;
    // The tmux session it runs in, watchable/killable by the user; absent when nothing in its ancestry is a pane.
    readonly session?: string;
    // The pid leading the pane it runs under, which is how a background job (whose pane it leads) claims it.
    readonly pane?: number;
}

// Walks a socket's owner up its parents to the first tmux pane root, since the launched process (pnpm dev -> turbo ->
// vite) is rarely the listening one. Bounded and visited-guarded against a raced stat file looping the walk.
const ANCESTRY_LIMIT = 64;

// Annotates each listener with the tmux session it descends from; `panes` maps a pane's root pid to its session. An
// empty map annotates nothing. A listener whose launcher exited has been handed to init, which ends the walk; the
// kernel session it inherited from the pane's root still names that pane, so it is asked next.
export const withOwningSessions = async (
    listeners: readonly ListeningPort[],
    panes: ReadonlyMap<number, string>,
    procRoot = "/proc",
): Promise<ListeningPort[]> => {
    if (panes.size === 0) {
        return [...listeners];
    }
    // One read per pid for the whole scan; sibling dev servers under one pnpm dev share ancestors.
    const stats = new Map<number, string>();
    const statOf = async (pid: number): Promise<string> => {
        const known = stats.get(pid);
        if (known !== undefined) {
            return known;
        }
        const stat = await readFile(join(procRoot, String(pid), "stat"), "utf8").catch(() => "");
        stats.set(pid, stat);
        return stat;
    };
    const owned = (listener: ListeningPort, pane: number): ListeningPort => {
        const session = panes.get(pane);
        return session === undefined ? listener : { ...listener, session, pane };
    };
    return Promise.all(
        listeners.map(async (listener) => {
            const visited = new Set<number>();
            let pid = listener.pid;
            for (let hop = 0; pid !== undefined && hop < ANCESTRY_LIMIT && !visited.has(pid); hop++) {
                if (panes.has(pid)) {
                    return owned(listener, pid);
                }
                visited.add(pid);
                pid = parentPid(await statOf(pid));
            }
            const leader = listener.pid === undefined ? undefined : parseProcStat(await statOf(listener.pid))?.session;
            return leader === undefined ? listener : owned(listener, leader);
        }),
    );
};

// Resolves a hex bind address to the dial host and reachability; a non-loopback bind (docker bridge) is dropped.
// Wildcard and exact 127.0.0.1/::1 are forwardable; another 127/8 alias is listed but not-forwardable.
const loopbackBind = (hexAddress: string): { host: LoopbackHost; forwardable: boolean } | undefined => {
    if (hexAddress.length === 8) {
        if (hexAddress === "00000000" || hexAddress === "0100007F") {
            return { host: "127.0.0.1", forwardable: true }; // 0.0.0.0 or 127.0.0.1
        }
        return hexAddress.endsWith("7F") ? { host: "127.0.0.1", forwardable: false } : undefined; // 127/8 alias vs non-loopback
    }
    if (hexAddress === "0".repeat(32)) {
        return { host: "127.0.0.1", forwardable: true }; // ::
    }
    return hexAddress === `${"0".repeat(24)}01000000` ? { host: "::1", forwardable: true } : undefined; // ::1
};

// Whitespace-split fields of a /proc/net/tcp{,6} LISTEN row: [sl, local_address, rem_address, st, tx:rx, tr:tm,
// retrnsmt, uid, timeout, inode, ...]; st 0A means LISTEN.
const parseListeners = (table: string): { port: number; host: LoopbackHost; forwardable: boolean; address: string; inode: string }[] => {
    const listeners: { port: number; host: LoopbackHost; forwardable: boolean; address: string; inode: string }[] = [];
    for (const line of table.split("\n").slice(1)) {
        const fields = line.trim().split(/\s+/);
        const local = fields[1]?.split(":");
        const inode = fields[9];
        if (fields[3] !== "0A" || local?.[0] === undefined || local[1] === undefined || inode === undefined) {
            continue;
        }
        const address = local[0].toUpperCase();
        const bind = loopbackBind(address);
        if (bind === undefined) {
            continue;
        }
        listeners.push({ port: Number.parseInt(local[1], 16), host: bind.host, forwardable: bind.forwardable, address, inode });
    }
    return listeners;
};

// Naming what a listener is (port-identity.ts) needs the workspace root and extension process index, facts this scan
// doesn't have, so it takes them as arguments there.

/* WHO HOLDS EACH LISTENING SOCKET, WALKED FOR ONCE (2026-12-26). What `ss -p` does: read every process's fd table until each
   wanted socket is found. A scan ran after every socket opened or closed anywhere, and one socket held outside this PID
   namespace (Docker's resolver) is never found, so each walked every table there is: some five thousand links, one await
   each, which in a daemon with other work took from half a second to several. Now a socket found once is asked after where
   it was found, and only new ones are walked for, a process's links together rather than one after another: a walk is then
   as many turns of a busy loop as there are processes to a batch, not as there are links. */
interface SocketHolder {
    readonly pid: number;
    readonly fd: string;
}

// Processes read at once; a daemon's own table alone is hundreds of links, so not more of them together.
const WALK_CONCURRENCY = 16;
// A socket no process here holds is looked for again once this old: its holder may have been missed while it started.
const UNHELD_AGAIN_MS = 30_000;

// The socket a descriptor is, if it is one; undefined for a process that ended meanwhile, or whose table we may not read.
const socketAt = async (procRoot: string, pid: number, fd: string): Promise<string | undefined> => {
    // gone, or not ours to read: either way it holds nothing we can name.
    const target = await readlink(join(procRoot, String(pid), "fd", fd)).catch(() => undefined);
    return target?.match(/^socket:\[(\d+)\]$/)?.[1];
};

const walkHolders = async (procRoot: string, wanted: ReadonlySet<string>): Promise<Map<string, SocketHolder>> => {
    const holders = new Map<string, SocketHolder>();
    const pids = (await readdir(procRoot).catch(() => []))
        .filter((entry) => /^\d+$/.test(entry))
        .map(Number)
        .toSorted((a, b) => a - b);
    await mapPool(pids, WALK_CONCURRENCY, async (pid) => {
        if (holders.size >= wanted.size) {
            return;
        }
        const fds = await readdir(join(procRoot, String(pid), "fd")).catch(() => []);
        const sockets = await Promise.all(fds.map((fd) => socketAt(procRoot, pid, fd)));
        for (const [index, inode] of sockets.entries()) {
            const fd = fds[index];
            // A socket a fork shares is its opener's, the oldest process holding it, whichever of them answered first.
            if (fd !== undefined && inode !== undefined && wanted.has(inode) && pid < (holders.get(inode)?.pid ?? Number.POSITIVE_INFINITY)) {
                holders.set(inode, { pid, fd });
            }
        }
    });
    return holders;
};

/** The process holding each of the sockets asked for, by inode; one held outside this PID namespace has none. */
export type SocketHolders = (inodes: ReadonlySet<string>) => Promise<ReadonlyMap<string, number>>;

/** Remembers who held what between scans; a scanner that runs again and again keeps one. */
export const socketHolders = (procRoot = "/proc", now: () => number = Date.now): SocketHolders => {
    type Last = SocketHolder | { readonly missedAt: number };
    const held = new Map<string, Last>();
    const stands = async (inode: string, last: Last): Promise<boolean> =>
        "missedAt" in last ? now() - last.missedAt < UNHELD_AGAIN_MS : (await socketAt(procRoot, last.pid, last.fd)) === inode;
    return async (inodes) => {
        // A socket no longer listening is forgotten; the kernel may give its inode to another.
        for (const inode of held.keys()) {
            if (!inodes.has(inode)) {
                held.delete(inode);
            }
        }
        // This scan's own answer: another running beside it, asked of other sockets, may let go of what is held meanwhile.
        const answer = new Map<string, Last>();
        await Promise.all(
            [...inodes].map(async (inode) => {
                const last = held.get(inode);
                if (last !== undefined && (await stands(inode, last))) {
                    answer.set(inode, last);
                }
            }),
        );
        const sought = new Set([...inodes].filter((inode) => !answer.has(inode)));
        const found = sought.size === 0 ? new Map<string, SocketHolder>() : await walkHolders(procRoot, sought);
        const missedAt = now();
        for (const inode of sought) {
            const last = found.get(inode) ?? { missedAt };
            held.set(inode, last);
            answer.set(inode, last);
        }
        return new Map([...answer].flatMap(([inode, last]) => ("missedAt" in last ? [] : [[inode, last.pid] as const])));
    };
};

// Docker's embedded DNS answers outside the PID namespace, the one unowned listener nameable by address.
const DOCKER_EMBEDDED_DNS_ADDRESS = "0B00007F"; // 127.0.0.11, /proc/net/tcp little-endian hex

// What the listening sockets are, as one string: every LISTEN row's port and inode, sorted. Two reads of the kernel's
// tables and no fd walk, so it can be asked as often as the scan below is wanted: while it is the same, no socket
// opened or closed, and the scan's answer still stands.
export const listenerFingerprint = async (procRoot = "/proc"): Promise<string> =>
    (await listenerTables(procRoot))
        .flatMap(parseListeners)
        .map((listener) => `${String(listener.port)}:${listener.inode}`)
        .toSorted()
        .join(",");

/* THE SCAN, ASKED LESS (2026-10-10). The owner's computer polls `/ports` every five seconds for every sandbox it mirrors
   ports of, whether or not anyone is there, and each scan walks every process's fd table and lists tmux's panes: the
   largest share of an idle sandbox's CPU on rog. While the fingerprint is unchanged the last answer is the answer; it
   is scanned again anyway once it is `maxAgeMs` old, for an owner's pane that changed without a socket doing so. */
export const cachedScan = <T>(
    scan: () => Promise<T>,
    fingerprint: () => Promise<string>,
    { maxAgeMs = 30_000, now = Date.now }: { readonly maxAgeMs?: number; readonly now?: () => number } = {},
): (() => Promise<T>) => {
    // Keyed by the fingerprint, holding only the last: a socket opened or closed is a new key, and pollers asking at
    // once share one scan.
    const held = cachedAsync<string, T>({ ttlMs: maxAgeMs, maxEntries: 1, now });
    return async () => held.get(await fingerprint(), scan);
};

// Every forwardable TCP port in the sandbox's netns, attributed to its owning process where procfs allows. procRoot is
// injectable for test fixtures; dual-stack listeners collapse to one row.
export const scanListeningPorts = async (procRoot = "/proc", holdersOf: SocketHolders = socketHolders(procRoot)): Promise<ListeningPort[]> => {
    const tables = await listenerTables(procRoot);
    const byPort = new Map<number, { port: number; host: LoopbackHost; forwardable: boolean; address: string; inode: string }>();
    for (const listener of tables.flatMap(parseListeners)) {
        const existing = byPort.get(listener.port);
        // A dual-stack port collapses to one row, preferring the 127.0.0.1-dialable side.
        if (existing === undefined || (existing.host === "::1" && listener.host === "127.0.0.1")) {
            byPort.set(listener.port, listener);
        }
    }
    const owners = await holdersOf(new Set([...byPort.values()].map((listener) => listener.inode)));
    return Promise.all(
        [...byPort.values()]
            .toSorted((a, b) => a.port - b.port)
            .map(async ({ port, host, forwardable, address, inode }) => {
                const pid = owners.get(inode);
                if (pid === undefined) {
                    // Unowned in /proc/*/fd, likely outside this PID namespace; Docker's DNS is still nameable by
                    // address.
                    return address === DOCKER_EMBEDDED_DNS_ADDRESS
                        ? { port, host, forwardable, command: "Docker embedded DNS" }
                        : { port, host, forwardable };
                }
                // cmdline reads empty for kernel threads or a cleared argv, falling back to comm (truncated to 15
                // chars). cwd needs the daemon's own-user privilege; either read failing just drops that annotation.
                const cmdline = await readFile(join(procRoot, String(pid), "cmdline"), "utf8").catch(() => "");
                const command =
                    cmdline.split("\0").filter(Boolean).join(" ") ||
                    (await readFile(join(procRoot, String(pid), "comm"), "utf8").catch(() => "")).trim();
                const cwd = await readlink(join(procRoot, String(pid), "cwd")).catch(() => undefined);
                const listener: { port: number; host: LoopbackHost; forwardable: boolean; pid: number; command?: string; cwd?: string } = {
                    port,
                    host,
                    forwardable,
                    pid,
                };
                if (command !== "") {
                    listener.command = command;
                }
                if (cwd !== undefined) {
                    listener.cwd = cwd;
                }
                return listener;
            }),
    );
};
