import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WORKSPACE_ROOT } from "@intentic/constants";
import {
    cachedScan,
    type ListeningPort,
    listenerFingerprint,
    preferredListeners,
    scanListeningPorts,
    socketHolders,
    withOwningSessions,
} from "./port-scan.js";

// procfs fixture: net/tcp{,6} tables plus /proc/<pid>/{fd,cmdline,cwd}; fd entries are dangling symlinks whose target
// string is the socket marker, as readlink returns on the real thing.
const HEADER = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";
const row = (local: string, st: string, inode: string): string =>
    `   0: ${local} 00000000:0000 ${st} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1 0000000000000000 100 0 0 10 0`;
const row6 = (local: string, st: string, inode: string): string =>
    `   0: ${local} ${"0".repeat(32)}:0000 ${st} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1 0000000000000000 100 0 0 10 0`;

// A proc tree holding only the listeners asked for, over no IPv6 ones.
const procRoot = (rows: readonly string[], rows6: readonly string[] = []): string => {
    const root = mkdtempSync(join(tmpdir(), "port-scan-"));
    mkdirSync(join(root, "net"));
    writeFileSync(join(root, "net", "tcp"), [HEADER, ...rows].join("\n"));
    writeFileSync(join(root, "net", "tcp6"), [HEADER, ...rows6].join("\n"));
    return root;
};

const fixture = (): string => {
    const root = procRoot(
        [
            row("0100007F:B26E", "0A", "1001"), // 127.0.0.1:45678 LISTEN — owned by pid 123
            row("00000000:0BB8", "0A", "1002"), // 0.0.0.0:3000 LISTEN — no owning fd anywhere
            row("010011AC:1538", "0A", "1010"), // 172.17.0.1:5432 LISTEN, not reachable at 127.0.0.1
            row("0100007F:1F40", "01", "1009"), // ESTABLISHED, not a listener: the kernel writes these after every listener
        ],
        [
            row6(`${"0".repeat(32)}:0BB8`, "0A", "1003"), // [::]:3000 — dual-stack twin of the tcp row
            row6(`${"0".repeat(24)}01000000:270F`, "0A", "1004"), // [::1]:9999 LISTEN — owned by pid 123 too
        ],
    );
    mkdirSync(join(root, "123", "fd"), { recursive: true });
    symlinkSync("socket:[1001]", join(root, "123", "fd", "3"));
    symlinkSync("socket:[1004]", join(root, "123", "fd", "4"));
    writeFileSync(join(root, "123", "cmdline"), "node\0/work/app/node_modules/.bin/vite\0");
    symlinkSync(`${WORKSPACE_ROOT}/app`, join(root, "123", "cwd"));
    return root;
};

test("reports loopback/wildcard LISTEN sockets once per port, attributed to their owning process", async () => {
    const sockets = await scanListeningPorts(fixture());
    expect(sockets.filter(({ port }) => port === 3000)).toHaveLength(2);
    const ports = preferredListeners(sockets).map(({ socket: _socket, ...summary }) => summary);
    expect(ports).toEqual([
        { port: 3000, host: "127.0.0.1", forwardable: true }, // no fd matched its inode — still listed, just unattributed
        // A ::1-only bind (bound to `localhost`, e.g. Vite) must be dialed at ::1, not 127.0.0.1.
        { port: 9999, host: "::1", forwardable: true, pid: 123, command: "node /work/app/node_modules/.bin/vite", cwd: "/work/app" },
        { port: 45678, host: "127.0.0.1", forwardable: true, pid: 123, command: "node /work/app/node_modules/.bin/vite", cwd: "/work/app" },
    ]);
});

test("an unreadable proc tree cannot retire existing mirrors", async () => {
    await expect(scanListeningPorts(join(tmpdir(), "port-scan-missing"))).rejects.toThrow("TCP listener");
});

test("service attribution and forwarding use the session and lifetime from the listener scan", async () => {
    const root = fixture();
    const sample = async (start: number) => {
        writeFileSync(join(root, "123", "stat"), `123 (node) S 99 123 99 ${"0 ".repeat(15)}${start}`);
        return (await scanListeningPorts(root)).find((listener) => listener.port === 45678);
    };
    const first = await sample(100);
    expect(first).toMatchObject({ pid: 123, kernelSession: 99 });
    expect((await sample(101))?.socket).not.toBe(first?.socket);
});

// Neither is reachable at the dialed 127.0.0.1. dockerd's resolver answers outside this PID namespace, so it is unowned
// but named by its address.
test.each([
    ["Docker's embedded DNS (127.0.0.11), by name", "0B00007F:B25D", { port: 45661, host: "127.0.0.1", forwardable: false, command: "Docker embedded DNS" }],
    ["another 127/8 alias, unnamed", "0500007F:251C", { port: 9500, host: "127.0.0.1", forwardable: false }],
] as const)("lists %s, not forwardable", async (_name, local, listed) => {
    await expect(scanListeningPorts(procRoot([row(local, "0A", "1005")]))).resolves.toMatchObject([listed]);
});

test("falls back to /proc/<pid>/comm when a listening process has an empty cmdline", async () => {
    const root = procRoot([row("0100007F:1F91", "0A", "1006")]); // 127.0.0.1:8081
    mkdirSync(join(root, "200", "fd"), { recursive: true });
    symlinkSync("socket:[1006]", join(root, "200", "fd", "5"));
    writeFileSync(join(root, "200", "cmdline"), ""); // argv cleared — nothing to join
    writeFileSync(join(root, "200", "comm"), "cloudflared\n"); // kernel-maintained executable name, the fallback
    await expect(scanListeningPorts(root)).resolves.toMatchObject([
        { port: 8081, host: "127.0.0.1", forwardable: true, pid: 200, command: "cloudflared" },
    ]);
});

// Traced to the terminal, not the process: the listening pid may be generations below what a person launched, so the
// pane is found by walking parents. comm is parenthesized and may itself contain spaces and parens.
// `session` is the kernel session it keeps from whatever led it; its own pid when it leads one.
const processes = (...stats: readonly (readonly [pid: number, comm: string, ppid: number, session?: number])[]): string => {
    const root = mkdtempSync(join(tmpdir(), "port-scan-"));
    for (const [pid, comm, ppid, session = pid] of stats) {
        mkdirSync(join(root, String(pid)));
        writeFileSync(join(root, String(pid), "stat"), `${pid} (${comm}) S ${ppid} ${pid} ${session} 0 -1 4194304 0 0`);
    }
    return root;
};
const owned = (pid?: number): ListeningPort => ({ port: 4321, host: "127.0.0.1", forwardable: true, ...(pid === undefined ? {} : { pid }) });

test.each([
    // vite ← turbo ← pnpm ← the pane's shell (397), which tmux reports for `web-3f2a`.
    ["up its ancestry", 400, [[400, "node (vite)", 399], [399, "turbo", 398], [398, "pnpm dev", 397], [397, "bash", 1]]],
    // A panel running its dev server directly.
    ["as the pane's own root process", 397, [[397, "dockerd", 1]]],
    // What left fair-marsh-rft7's demo server unattributed: its `pnpm` launcher exited, init took the vite process, and
    // the walk up from it ends at pid 1. The pane's session is what it kept.
    ["by the session it kept once its launcher left it to init", 600, [[600, "node", 1, 397]]],
] as const)("a listener is traced to its tmux pane %s", async (_name, pid, stats) => {
    await expect(withOwningSessions([owned(pid)], new Map([[397, "web-3f2a"]]), processes(...stats))).resolves.toEqual([
        { ...owned(pid), session: "web-3f2a", pane: 397 },
    ]);
});

test("a listener no pane leads, or no process owns, claims none, and a stat file that lies about its parent can't loop the walk", async () => {
    // A cycle (500↔501): kernel links never do this, but a raced recycled-pid read could; the walk must end.
    const root = processes([500, "node", 501], [501, "node", 500], [600, "node", 1, 397]);
    const listeners = [owned(500), owned(600), owned(397_000), owned()];
    await expect(withOwningSessions(listeners, new Map([[999, "web-1"]]), root)).resolves.toEqual(listeners);
    await expect(withOwningSessions(listeners, new Map(), root)).resolves.toEqual(listeners);
});

// A scan runs after every socket opened or closed anywhere, and walked every process's fd table each time.
describe("who holds a socket, remembered between scans", () => {
    const process = (root: string, pid: number, fds: Readonly<Record<string, string>>): void => {
        mkdirSync(join(root, String(pid), "fd"), { recursive: true });
        for (const [fd, inode] of Object.entries(fds)) {
            symlinkSync(`socket:[${inode}]`, join(root, String(pid), "fd", fd));
        }
    };

    test("a socket stands with its holder while the holder keeps it, and is looked for again once it lets go", async () => {
        const root = procRoot([]);
        process(root, 10, { "3": "1001" });
        const holders = socketHolders(root);
        expect(await holders(new Set(["1001"]))).toEqual(new Map([["1001", 10]]));
        // An older process holding it now is not asked after: nothing walks while the last answer is still true.
        process(root, 5, { "3": "1001" });
        expect(await holders(new Set(["1001"]))).toEqual(new Map([["1001", 10]]));
        // Its opener ended and a process it forked holds the socket on.
        rmSync(join(root, "10"), { recursive: true });
        expect(await holders(new Set(["1001"]))).toEqual(new Map([["1001", 5]]));
    });

    test("a socket nobody here holds is looked for again only after a while, and a new one at once", async () => {
        const root = procRoot([]);
        process(root, 10, { "3": "1001" });
        let clock = 0;
        const holders = socketHolders(root, () => clock);
        expect(await holders(new Set(["9999"]))).toEqual(new Map());
        process(root, 11, { "4": "9999" });
        expect(await holders(new Set(["9999", "1001"]))).toEqual(new Map([["1001", 10]]));
        clock = 30_000;
        expect(await holders(new Set(["9999", "1001"]))).toEqual(new Map([["9999", 11], ["1001", 10]]));
    });

    test("a socket a fork shares is its opener's: the oldest process holding it", async () => {
        const root = procRoot([]);
        process(root, 200, { "7": "1001" });
        process(root, 30, { "3": "1001" });
        expect(await socketHolders(root)(new Set(["1001"]))).toEqual(new Map([["1001", 30]]));
    });
});

describe("the scan, asked less", () => {
    test("the fingerprint names every listener by port and inode, and nothing that is not listening", async () => {
        expect(await listenerFingerprint(fixture())).toBe(
            "3000:00000000000000000000000000000000:1003,3000:00000000:1002,45678:0100007F:1001,9999:00000000000000000000000001000000:1004",
        );
    });

    // The kernel walks its whole hash of connections to write them, so a reader that wants the listeners leaves there.
    test("every listener is read however many there are, and no page past the first connection", async () => {
        const hex = (port: number): string => port.toString(16).toUpperCase().padStart(4, "0");
        const listening = Array.from({ length: 100 }, (_, at) => row(`0100007F:${hex(4000 + at)}`, "0A", String(2000 + at)));
        const connections = Array.from({ length: 200 }, (_, at) => row(`0100007F:${hex(9000 + at)}`, "01", String(5000 + at)));
        // No kernel writes a listener down here: it is only how a reader that went on would be told apart.
        const root = procRoot([...listening, ...connections, row("0100007F:FFFF", "0A", "9999")]);
        const ports = (await scanListeningPorts(root)).map((listener) => listener.port);
        expect(ports).toEqual(Array.from({ length: 100 }, (_, at) => 4000 + at));
    });

    test("one table sample and one holder walk per change, including simultaneous readers", async () => {
        let inode = "old";
        const sample = jest.fn(async () => inode);
        const walk = jest.fn(async (key: string) => key);
        const scan = cachedScan(walk, sample);
        expect(await Promise.all([scan(), scan(), scan()])).toEqual(["old", "old", "old"]);
        await scan();
        inode = "new";
        expect(await scan()).toBe("new");
        expect(sample).toHaveBeenCalledTimes(3);
        expect(walk).toHaveBeenCalledTimes(2);
    });

    test("an unchanged fingerprint answers from the last scan until it is too old; a changed one scans at once", async () => {
        let print = "a";
        let clock = 0;
        let scans = 0;
        const scan = cachedScan(
            () => {
                scans += 1;
                return Promise.resolve(scans);
            },
            () => Promise.resolve(print),
            { maxAgeMs: 30_000, now: () => clock },
        );
        expect(await scan()).toBe(1);
        clock = 29_999;
        expect(await scan()).toBe(1);
        print = "b";
        expect(await scan()).toBe(2);
        clock = 29_999 + 30_000;
        expect(await scan()).toBe(3);
    });
});

test("a loopback alias does not hide a reachable IPv6 socket", async () => {
    const root = procRoot([row("0B00007F:1F90", "0A", "11")], [row6("00000000000000000000000001000000:1F90", "0A", "22")]);
    expect(preferredListeners(await scanListeningPorts(root))).toMatchObject([{ port: 8080, forwardable: true, host: "::1" }]);
});
