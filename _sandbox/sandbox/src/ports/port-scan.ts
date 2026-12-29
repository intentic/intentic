import { opt } from "../opt.js";
import { nativeAccel } from "../seams/native-accel.js";
import { readPids } from "../seams/session-processes.js";
import { readdir, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";
import { mapPool, SingleFlight } from "@intentic/base/async";
import { cachedAsync } from "@intentic/base/held";
import { listenerTables, tcpRows } from "../system/resources/proc/listener-tables.js";
import { parseProcStat } from "@intentic/base/proc-stat";

// Discovers every listening TCP socket via procfs, no lsof/ss dependency. The only way to see ports bound outside the
// managed-process registry: a terminal's dev servers, an agent's ad-hoc process, a docker-proxy.

// The address the proxy must dial to reach a listener; not always 127.0.0.1, a `localhost` bind can land on IPv6-only
// (Vite does this).
export type LoopbackHost = "127.0.0.1" | "::1";

export interface ListeningPort {
    // Internal to this network namespace. A socket replacement invalidates the previous forward.
    readonly socket?: string;
    readonly port: number;
    readonly host: LoopbackHost;
    // Whether dialing `host` actually reaches it; false for a loopback alias like Docker's 127.0.0.11 DNS.
    readonly forwardable: boolean;
    readonly pid?: number;
    // The kernel session leader of a detached service, separate from a tmux session name.
    readonly kernelSession?: number;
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
    const stats = new Map<number, Promise<ReturnType<typeof parseProcStat>>>();
    const statOf = (pid: number) => {
        let reading = stats.get(pid);
        if (!reading) {
            reading = readFile(join(procRoot, String(pid), "stat"), "utf8").then(parseProcStat, () => undefined);
            stats.set(pid, reading);
        }
        return reading;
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
                const child = await statOf(pid);
                if (!child?.ppid) {
                    break;
                }
                const parent = await statOf(child.ppid);
                if ((parent?.startTimeTicks ?? 0) > (child.startTimeTicks ?? Infinity)) {
                    return listener;
                }
                pid = child.ppid;
            }
            const leader = listener.pid === undefined ? undefined : (await statOf(listener.pid))?.session;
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
        return { host: "::1", forwardable: true }; // IPv6 wildcard also works on v6-only kernels
    }
    return hexAddress === `${"0".repeat(24)}01000000` ? { host: "::1", forwardable: true } : undefined; // ::1
};

// The kernel's own process table; any other root is a fixture, which only the files under it describe.
const PROC = "/proc";

const listenerRow = (address: string, port: number, inode: string) => {
    const bind = loopbackBind(address);
    return bind === undefined ? [] : [{ port, ...bind, address, inode }];
};

const parseListeners = (table: string) =>
    tcpRows(table, "0A").flatMap(({ address, port, inode }) => (inode === undefined ? [] : listenerRow(address, port, inode)));

export type ListenerRows = ReturnType<typeof parseListeners>;

// The addon answers in threes: what a flat list of them says, one after another.
const threes = function* (flat: readonly (string | number)[]): Generator<[string, string | number, string | number]> {
    for (let at = 0; at + 2 < flat.length; at += 3) {
        yield [String(flat[at]), flat[at + 1] ?? "", flat[at + 2] ?? ""];
    }
};

// The same rows asked of the kernel's socket tables in one request, which skips writing them out as text and reading that
// back. Undefined where there is no addon, or the kernel does not answer it (gVisor, a kernel without inet_diag).
const kernelListeners = (): ListenerRows | undefined => {
    const sockets = nativeAccel()?.listeningSockets();
    return sockets === undefined ? undefined : [...threes(sockets)].flatMap(([address, port, inode]) => listenerRow(address, Number(port), String(inode)));
};

const reading = new SingleFlight<string, ListenerRows>();
export const listenerRows = (procRoot = PROC): Promise<ListenerRows> =>
    reading.run(procRoot, async () => (procRoot === PROC ? kernelListeners() : undefined) ?? (await listenerTables(procRoot)).flatMap(parseListeners));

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

// The whole walk in one piece on a thread of its own, no link of it a turn of this process's loop.
const nativeHolders = async (wanted: ReadonlySet<string>): Promise<Map<string, SocketHolder> | undefined> => {
    // a walk that could not be started is walked here instead
    const found = await nativeAccel()
        ?.findSocketHolders([...wanted])
        .catch(() => undefined);
    return found === undefined ? undefined : new Map([...threes(found)].map(([inode, pid, fd]) => [inode, { pid: Number(pid), fd: String(fd) }]));
};

const walkHolders = async (procRoot: string, wanted: ReadonlySet<string>): Promise<Map<string, SocketHolder>> => {
    const native = procRoot === PROC ? await nativeHolders(wanted) : undefined;
    if (native !== undefined) {
        return native;
    }
    const holders = new Map<string, SocketHolder>();
    const pids = (await readPids(procRoot)).sort((a, b) => a - b);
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
export type SocketHolders = (inodes: ReadonlySet<string>, live?: ReadonlySet<string>) => Promise<ReadonlyMap<string, number>>;

/** Remembers who held what between scans; a scanner that runs again and again keeps one. */
export const socketHolders = (procRoot = "/proc", now: () => number = Date.now): SocketHolders => {
    type Last = SocketHolder | { readonly missedAt: number };
    const held = new Map<string, Last>();
    const stands = async (inode: string, last: Last): Promise<boolean> =>
        "missedAt" in last ? now() - last.missedAt < UNHELD_AGAIN_MS : (await socketAt(procRoot, last.pid, last.fd)) === inode;
    return async (inodes, live = inodes) => {
        // A socket no longer listening is forgotten; the kernel may give its inode to another.
        for (const inode of held.keys()) {
            if (!live.has(inode)) {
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

export const fingerprintOf = (rows: ListenerRows): string =>
    rows
        .map(({ port, address, inode }) => `${port}:${address}:${inode}`)
        .toSorted()
        .join(",");
export const listenerFingerprint = async (procRoot = "/proc"): Promise<string> => fingerprintOf(await listenerRows(procRoot));

/* THE SCAN, ASKED LESS (2026-10-10). The owner's computer polls `/ports` every five seconds for every sandbox it mirrors
   ports of, whether or not anyone is there, and each scan walks every process's fd table and lists tmux's panes: the
   largest share of an idle sandbox's CPU on rog. While the fingerprint is unchanged the last answer is the answer; it
   is scanned again anyway once it is `maxAgeMs` old, for an owner's pane that changed without a socket doing so. */
export const cachedScan = <T, Sample = string>(
    scan: (sample: Sample) => Promise<T>,
    sample: () => Promise<Sample>,
    {
        maxAgeMs = 30_000,
        now = Date.now,
        key = String,
    }: { readonly maxAgeMs?: number; readonly now?: () => number; readonly key?: (sample: Sample) => string } = {},
): (() => Promise<T>) => {
    const sampling = new SingleFlight<undefined, Sample>();
    const held = cachedAsync<string, T>({ ttlMs: maxAgeMs, maxEntries: 1, now });
    return async () => {
        const observed = await sampling.run(undefined, sample);
        return held.get(key(observed), () => scan(observed));
    };
};

// Keep distinct endpoints through attribution. The number-only API chooses a reachable IPv4 endpoint first.
export const preferredListeners = (listeners: readonly ListeningPort[]): ListeningPort[] => {
    const preferred = new Map<number, ListeningPort>();
    const score = (row: ListeningPort) => Number(row.forwardable) * 2 + Number(row.host === "127.0.0.1");
    for (const listener of listeners) {
        const previous = preferred.get(listener.port);
        if (!previous || score(listener) > score(previous)) {
            preferred.set(listener.port, listener);
        }
    }
    return [...preferred.values()];
};

export const scanListeningPorts = async (
    procRoot = "/proc",
    holdersOf: SocketHolders = socketHolders(procRoot),
    sample?: ListenerRows,
): Promise<ListeningPort[]> => {
    const rows = sample ?? (await listenerRows(procRoot));
    const owners = await holdersOf(new Set(rows.map(({ inode }) => inode)));
    return Promise.all(
        rows
            .toSorted((a, b) => a.port - b.port)
            .map(async ({ port, host, forwardable, address, inode }) => {
                const endpoint = `${address}:${inode}`;
                const pid = owners.get(inode);
                if (pid === undefined) {
                    // Unowned in /proc/*/fd, likely outside this PID namespace; Docker's DNS is still nameable by
                    // address.
                    return address === DOCKER_EMBEDDED_DNS_ADDRESS
                        ? { port, host, forwardable, socket: endpoint, command: "Docker embedded DNS" }
                        : { port, host, forwardable, socket: endpoint };
                }
                // cmdline reads empty for kernel threads or a cleared argv, falling back to comm (truncated to 15
                // chars). cwd needs the daemon's own-user privilege; either read failing just drops that annotation.
                const [cmdline, stat, cwd] = await Promise.all([
                    readFile(join(procRoot, String(pid), "cmdline"), "utf8").catch(() => ""),
                    readFile(join(procRoot, String(pid), "stat"), "utf8").then(parseProcStat, () => undefined),
                    readlink(join(procRoot, String(pid), "cwd")).catch(() => undefined),
                ]);
                const socket = [endpoint, pid, stat?.startTimeTicks].join(":");
                const command =
                    cmdline.split("\0").filter(Boolean).join(" ") ||
                    (await readFile(join(procRoot, String(pid), "comm"), "utf8").catch(() => "")).trim();
                return { socket, port, host, forwardable, pid, ...opt("kernelSession", stat?.session), ...opt("command", command || undefined), ...opt("cwd", cwd) };
            }),
    );
};
