import { type ChildProcessWithoutNullStreams, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { type AddressInfo, connect, createServer, type Server, type Socket } from "node:net";
import { rm } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import { requires } from "@intentic/testing/requires";
import type { Services } from "../../composition.js";
import { testConfig } from "../../env.config.testing.js";
import type { ListeningPort } from "../../ports/port-scan.js";
import { startMirrorDoor } from "./mirror-door.js";
import { authorizedKeyLine } from "./mirror-key.js";

// What a computer paired for ports alone gets of a real sshd, on a port and with a configuration, keys and home of the
// test's own. The client of a forward is written here, saying what Mutagen's says (pkg/forwarding/endpoint/remote).
const ssh = requires(
    ["/usr/sbin/sshd", "/usr/bin/ssh", "/usr/bin/scp", "/usr/bin/ssh-keygen", "/run/sshd"].every(existsSync),
    "OpenSSH's sshd, ssh and scp",
);

const WORKSPACE = "/work";
let dir: string;
let sshPort: number;
let opened: (Server | ChildProcessWithoutNullStreams)[] = [];
let door: Awaited<ReturnType<typeof startMirrorDoor>> | undefined;
let listeners: ListeningPort[] = [];
let tunnels: ReadonlySet<number> = new Set();
const SOCKETS = new Set<Socket>();

const listening = async (
    answer: (socket: Socket) => void = () => undefined,
    at: string | { port: number; host: string } = { port: 0, host: "127.0.0.1" },
): Promise<number> => {
    const server = createServer({ allowHalfOpen: true }, (socket) => {
        SOCKETS.add(socket);
        socket.on("error", () => undefined);
        answer(socket);
    });
    opened.push(server);
    server.listen(at);
    await once(server, "listening");
    return typeof at === "string" ? 0 : (server.address() as AddressInfo).port;
};

const freePort = async (): Promise<number> => {
    const server = createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    server.close();
    await once(server, "close");
    return port;
};

// A server of the workspace's, as the scan finds one.
const inWorkspace = (port: number, more: Partial<ListeningPort> = {}): ListeningPort => ({
    port,
    host: "127.0.0.1",
    forwardable: true,
    pid: port,
    socket: `socket-${port}`,
    command: "node server.js",
    cwd: `${WORKSPACE}/app`,
    ...more,
});

const echo = (socket: Socket): void => void socket.pipe(socket);

const optionsOf = (key: "mirror" | "sync"): string[] => [
    "-F",
    "none",
    "-i",
    join(dir, key),
    ...[
        "IdentitiesOnly=yes",
        "IdentityAgent=none",
        "BatchMode=yes",
        "LogLevel=ERROR",
        "StrictHostKeyChecking=accept-new",
        `UserKnownHostsFile=${join(dir, "known_hosts")}`,
    ].flatMap((option) => ["-o", option]),
];
const target = `${userInfo().username}@127.0.0.1`;

const said = async (child: ChildProcessWithoutNullStreams): Promise<{ code: number | null; out: string; err: string }> => {
    const answer = { out: "", err: "" };
    child.stdout.on("data", (chunk: Buffer) => (answer.out += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (answer.err += chunk.toString()));
    child.stdin.end("id\n");
    const [code] = (await once(child, "close")) as [number | null];
    return { code, ...answer };
};
const over = (key: "mirror" | "sync", ...command: string[]) => said(spawn("ssh", [...optionsOf(key), "-p", String(sshPort), target, ...command]));

beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "mirror-door-"));
    listeners = [];
    tunnels = new Set();
    if (!ssh.runs) {
        return;
    }
    for (const key of ["host", "mirror", "sync"]) {
        spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", key, "-f", join(dir, key)]);
    }
    const lineOf = (key: "mirror" | "sync") =>
        authorizedKeyLine(
            { key: spawnSync("cat", [join(dir, `${key}.pub`)], { encoding: "utf8" }).stdout.trim(), mode: key },
            join(dir, "door.sock"),
        );
    writeFileSync(join(dir, "authorized_keys"), `${lineOf("mirror")}\n${lineOf("sync")}\n`, { mode: 0o600 });
    sshPort = await freePort();
    const config = [
        `Port ${sshPort}`,
        "ListenAddress 127.0.0.1",
        `HostKey ${join(dir, "host")}`,
        `AuthorizedKeysFile ${join(dir, "authorized_keys")}`,
        "PidFile none",
        "UsePAM no",
        "StrictModes no",
        "PasswordAuthentication no",
        "PermitRootLogin prohibit-password",
        "Subsystem sftp internal-sftp",
    ];
    writeFileSync(join(dir, "sshd_config"), `${config.join("\n")}\n`);
    const sshd = spawn("/usr/sbin/sshd", ["-D", "-e", "-f", join(dir, "sshd_config")]);
    opened.push(sshd);
    // Refused is not up yet.
    await waitFor(async () => {
        const socket = connect(sshPort, "127.0.0.1");
        await once(socket, "data").finally(() => socket.destroy());
    }, SETTLES);
    const services = {
        config: testConfig,
        workspace: unstubbed<Services["workspace"]>("workspace", { root: WORKSPACE }),
        scanPorts: async () => listeners,
        deviceTunnels: unstubbed<Services["deviceTunnels"]>("deviceTunnels", { ports: () => tunnels }),
        serviceProcesses: unstubbed<Services["serviceProcesses"]>("serviceProcesses", { list: () => [] }),
        files: unstubbed<Services["files"]>("files", { read: async () => undefined }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", { list: async () => [] }),
        logger: unstubbed<Services["logger"]>("logger", { info: () => undefined }),
    };
    door = await startMirrorDoor(services, join(dir, "door.sock"));
});

afterEach(async () => {
    await door?.close();
    door = undefined;
    for (const socket of SOCKETS) {
        socket.destroy();
    }
    SOCKETS.clear();
    for (const held of opened) {
        if ("kill" in held) {
            held.kill();
        } else {
            held.close();
        }
    }
    opened = [];
    await rm(dir, { recursive: true, force: true });
});

const varint = (value: number): number[] => (value < 0x80 ? [value] : [(value % 0x80) | 0x80, ...varint(Math.floor(value / 0x80))]);
const field = (number: number, text: string): number[] => [number * 8 + 2, ...varint(Buffer.byteLength(text)), ...Buffer.from(text)];

// One Mutagen forward over the mirror's key: opened, then a stream at a time as its client opens them.
const forward = async (address: string, { protocol = "tcp", listener = false, version = [0, 18, 1] } = {}) => {
    const child = spawn("ssh", [
        ...optionsOf("mirror"),
        "-p",
        String(sshPort),
        target,
        `.mutagen/agents/${version.join(".")}/mutagen-agent forwarder --log-level=info`,
    ]);
    opened.push(child);
    let held = Buffer.alloc(0);
    child.stdout.on("data", (chunk: Buffer) => (held = Buffer.concat([held, chunk])));
    const ended = once(child, "close").then(() => true);
    const bytes = async (count: number): Promise<Buffer> => {
        while (held.length < count) {
            if ((await Promise.race([ended, delay(5, false)])) && held.length < count) {
                throw new Error(`the forward ended after ${held.length} of ${count} bytes`);
            }
        }
        const taken = held.subarray(0, count);
        held = held.subarray(count);
        return taken;
    };
    const number = async (): Promise<number> => {
        const byte = (await bytes(1))[0] ?? 0;
        return byte < 0x80 ? byte : (byte & 0x7f) + 0x80 * (await number());
    };
    expect([...(await bytes(3))]).toEqual([0x05, 0x27, 0x87]);
    const ours = Buffer.alloc(12);
    for (const [index, part] of version.entries()) {
        ours.writeUInt32BE(part, index * 4);
    }
    child.stdin.write(Buffer.concat([Buffer.from([0x87, 0x27, 0x05]), ours]));
    expect(await bytes(12)).toEqual(ours);
    // The configuration (3) is what a client sends with nothing set: an empty message.
    const request = [2 * 8, 1, 3 * 8 + 2, 0, ...field(4, protocol), ...field(5, address), ...(listener ? [6 * 8, 1] : [])];
    child.stdin.write(Buffer.from([...varint(request.length), ...request]));
    const answer = await bytes(await number());
    const refused = answer.length === 0 ? undefined : answer.subarray(2).toString();

    // Every message but a heartbeat: its kind, its stream and what it carries.
    const next = async (): Promise<{ kind: number; stream: number; data?: Buffer; amount?: number }> => {
        const kind = (await bytes(1))[0] ?? 0;
        if (kind === 0) {
            return next();
        }
        const stream = await number();
        if (kind === 3) {
            return { kind, stream, data: await bytes((await bytes(2)).readUInt16BE()) };
        }
        return kind === 2 || kind === 4 ? { kind, stream, amount: await number() } : { kind, stream };
    };
    const send = (kind: number, stream: number, ...rest: number[]): void => void child.stdin.write(Buffer.from([kind, ...varint(stream), ...rest]));
    let streams = -1;
    return {
        refused,
        child,
        ended,
        send,
        next,
        open: async (window = 65_535): Promise<number> => {
            streams += 2;
            send(1, streams, ...varint(window));
            expect(await next()).toEqual({ kind: 2, stream: streams, amount: 65_535 });
            return streams;
        },
        data: (stream: number, data: Buffer): void =>
            void child.stdin.write(Buffer.concat([Buffer.from([3, ...varint(stream), data.length >> 8, data.length & 0xff]), data])),
        // What the stream carries back until the port says its last, its window widened as it is read.
        rest: async (stream: number): Promise<{ data: Buffer; ending: number }> => {
            const chunks: Buffer[] = [];
            for (;;) {
                const message = await next();
                if (message.kind === 3 && message.data !== undefined) {
                    chunks.push(message.data);
                    send(4, stream, ...varint(message.data.length));
                } else if (message.kind === 5 || message.kind === 6) {
                    return { data: Buffer.concat(chunks), ending: message.kind };
                }
            }
        },
    };
};

describe.skipIf(!ssh.runs)(ssh.title("a computer paired for ports alone"), () => {
    test("proves the path as setup does, and gets no shell, no command, no copy and no terminal, where a file sync's key gets them", async () => {
        expect(await over("mirror", "true")).toEqual({ code: 0, out: "", err: "" });
        const refused = { code: 1, out: "", err: expect.stringContaining("paired with this sandbox for its ports alone") };
        expect(await over("mirror")).toEqual(refused);
        expect(await over("mirror", "id")).toEqual(refused);
        expect(await over("mirror", ".mutagen/agents/0.18.1/mutagen-agent", "synchronizer", "--log-level=info")).toEqual(refused);
        expect((await over("mirror", "-tt")).out).toBe("");

        for (const legacy of [["-O"], ["-s"]]) {
            const copy = await said(
                spawn("scp", [
                    ...legacy,
                    ...optionsOf("mirror"),
                    "-P",
                    String(sshPort),
                    join(dir, "sshd_config"),
                    `${target}:${join(dir, "planted")}`,
                ]),
            );
            expect(copy.code).not.toBe(0);
        }
        expect(existsSync(join(dir, "planted"))).toBe(false);

        expect((await over("sync", "echo here")).out).toBe("here\n");
    });

    test("opens no port through sshd itself", async () => {
        const secret = await listening((socket) => void socket.end("reached"));
        const local = await freePort();
        const tunnel = spawn("ssh", [...optionsOf("mirror"), "-p", String(sshPort), "-N", "-L", `${local}:127.0.0.1:${secret}`, target]);
        opened.push(tunnel);
        const reached = async (): Promise<string | undefined> => {
            const socket = connect(local, "127.0.0.1");
            let heard = "";
            socket.on("data", (chunk) => (heard += chunk.toString()));
            // refused is a tunnel that is not up yet
            return await once(socket, "close").then(
                () => heard,
                () => undefined,
            );
        };
        await waitFor(async () => expect(await reached()).toBe(""), SETTLES);
    });

    test("mirrors a port of the workspace both ways, more than a window of it, and each end closing for itself", async () => {
        const port = await listening(echo);
        listeners = [inWorkspace(port)];
        const mirror = await forward(`127.0.0.1:${port}`);
        expect(mirror.refused).toBeUndefined();
        const stream = await mirror.open();
        mirror.data(stream, Buffer.from("hello"));
        mirror.send(5, stream);
        expect(await mirror.rest(stream)).toEqual({ data: Buffer.from("hello"), ending: 5 });

        // A page that sends more than the client's window holds, a wide one and then a narrow one.
        const big = await listening((socket) => void socket.end(Buffer.alloc(1_000_000, "x")));
        listeners = [inWorkspace(big)];
        const pages = await forward(`127.0.0.1:${big}`);
        const page = await pages.open();
        expect((await pages.rest(page)).data.equals(Buffer.alloc(1_000_000, "x"))).toBe(true);
        const again = await pages.open(5_000);
        expect((await pages.rest(again)).data.length).toBe(1_000_000);
    });

    test("is served whichever Mutagen its agent runs, and one asking for 127.0.0.1 reaches a server on ::1 alone", async () => {
        const port = await listening(echo, { port: 0, host: "::1" });
        listeners = [inWorkspace(port, { host: "::1" })];
        const mirror = await forward(`127.0.0.1:${port}`, { version: [0, 16, 6] });
        const stream = await mirror.open();
        mirror.data(stream, Buffer.from("hello"));
        mirror.send(5, stream);
        expect((await mirror.rest(stream)).data.toString()).toBe("hello");
    });

    test("reaches nothing but the workspace's ports: not the sandbox's own, a computer's tunnel, or one nobody listens on", async () => {
        const reached: string[] = [];
        const note = (what: string) => (socket: Socket) => {
            reached.push(what);
            socket.end(what);
        };
        const [daemon, helper, browser, tunnel, unlisted] = [
            await listening(note("daemon")),
            await listening(note("helper")),
            await listening(note("browser")),
            await listening(note("tunnel")),
            await listening(note("unlisted")),
        ];
        tunnels = new Set([tunnel]);
        listeners = [
            inWorkspace(daemon, { command: "/opt/sandbox/dist/main.js", cwd: "/" }),
            inWorkspace(helper, { command: "cloudflared", cwd: "/" }),
            inWorkspace(browser, { command: "/usr/bin/chromium --remote-debugging-port=9222" }),
            inWorkspace(tunnel),
        ];
        for (const port of [daemon, helper, browser, tunnel, unlisted, testConfig.sandbox.port, 22]) {
            const mirror = await forward(`127.0.0.1:${port}`);
            const stream = await mirror.open();
            expect(await mirror.rest(stream)).toEqual({ data: Buffer.alloc(0), ending: 6 });
        }
        expect(reached).toEqual([]);
    });

    test("a port that starts later, or comes back, is reached over the mirror already open", async () => {
        const port = await freePort();
        const mirror = await forward(`127.0.0.1:${port}`);
        expect((await mirror.rest(await mirror.open())).ending).toBe(6);
        await listening(echo, { port, host: "127.0.0.1" });
        listeners = [inWorkspace(port)];
        const stream = await mirror.open();
        mirror.data(stream, Buffer.from("back"));
        mirror.send(5, stream);
        expect((await mirror.rest(stream)).data.toString()).toBe("back");
    });

    test.each([
        ["a unix socket", { protocol: "unix" }, (): string => join(dir, "secret.sock")],
        ["another machine", {}, (): string => "10.0.0.1:80"],
        ["a port of the sandbox's to listen on", { listener: true }, (): string => "127.0.0.1:8080"],
    ])(
        "asking for %s is refused before anything is opened",
        async (_what, asked, address) => {
            await listening(undefined, join(dir, "secret.sock"));
            const mirror = await forward(address(), asked);
            expect(mirror.refused).toMatch(/ports/);
            expect(await mirror.ended).toBe(true);
        },
        30_000,
    );
});
