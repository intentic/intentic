import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { advanceTimersByTimeAsync, SETTLES, waitFor } from "@intentic/testing/bun";
import { processAlive, type ServedProcess, type ServedServer, spawnOpencodeServe, waitForExit } from "./opencode-serve.js";

// `spawnOpencodeServe` against a stand-in `opencode`: a shell script in a temp dir that records what it was started with,
// says what the real one says (or fails as the real one can), then sleeps under the same pid until it is ended.

// What 2.0.26 prints once it accepts connections.
const LISTENING = "server listening on http://127.0.0.1:41235";

let dir = "";
const started: ServedServer[] = [];

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "opencode-serve-"));
});

afterEach(async () => {
    jest.useRealTimers();
    await Promise.all(
        started.splice(0).map(async (served) => {
            const exited = new Promise<void>((resolve) => served.onExit(() => resolve()));
            if (served.process !== undefined && processAlive(served.process.pid)) {
                process.kill(served.process.pid, "SIGKILL");
            }
            await exited;
        }),
    );
    await rm(dir, { recursive: true, force: true });
});

// The stand-in `opencode`: records its pid, arguments and the environment the spawn is meant to hand it, then runs `body`.
const standIn = async (body: string): Promise<string> => {
    const binary = join(dir, "opencode");
    const record = (name: string, value: string): string => `printf '%s' "${value}" > '${join(dir, name)}'`;
    const script = [
        "#!/bin/sh",
        record("pid", "$$"),
        record("args", "$*"),
        record("password", "$OPENCODE_SERVER_PASSWORD"),
        record("xdg", "$XDG_DATA_HOME"),
        body,
        "",
    ].join("\n");
    await writeFile(binary, script, { mode: 0o755 });
    return binary;
};

const recorded = (name: string): Promise<string> => readFile(join(dir, name), "utf8");

// Starts the stand-in; a server that came up is ended after the test.
const serve = async (binary: string, options: { readonly port?: number; readonly env?: Record<string, string>; readonly timeoutMs?: number } = {}) => {
    const served = await spawnOpencodeServe({ binary, port: options.port ?? 0, env: options.env ?? {}, timeoutMs: options.timeoutMs ?? 30_000 });
    started.push(served);
    return served;
};

// Whether a promise has settled yet, read without awaiting it.
const tracked = <T>(promise: Promise<T>): (() => boolean) => {
    let settled = false;
    promise.then(
        () => {
            settled = true;
        },
        () => {
            settled = true;
        },
    );
    return () => settled;
};

const exitOf = (served: ServedServer): Promise<string> => new Promise((resolve) => served.onExit(resolve));

const processOf = (served: ServedServer): ServedProcess => {
    if (served.process === undefined) {
        throw new Error("the stand-in was started without a pid");
    }
    return served.process;
};

test("a server that prints its address is handed back with it, a per-boot basic credential, and its pid", async () => {
    const binary = await standIn(`echo '${LISTENING}'\nexec sleep 60`);

    const served = await serve(binary, { env: { XDG_DATA_HOME: "/data/xdg" } });

    expect(served.url).toBe("http://127.0.0.1:41235");
    const password = await recorded("password");
    // 24 random bytes, base64url: nothing a header or a shell would need escaped.
    expect(password).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(served.headers).toEqual({ authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` });
    expect(served.process?.pid).toBe(Number(await recorded("pid")));
    expect(await recorded("args")).toBe("serve --hostname 127.0.0.1 --port 0");
    expect(await recorded("xdg")).toBe("/data/xdg");
    // Handed to the child alone: the daemon's own environment never holds the password.
    expect(Object.keys(process.env).filter((key) => key === "OPENCODE_SERVER_PASSWORD")).toEqual([]);
});

test("every boot mints its own password, and asks for the port it is given", async () => {
    const binary = await standIn(`echo '${LISTENING}'\nexec sleep 60`);
    await serve(binary);
    const firstPassword = await recorded("password");

    const second = await serve(binary, { port: 4096 });

    expect(await recorded("args")).toBe("serve --hostname 127.0.0.1 --port 4096");
    const secondPassword = await recorded("password");
    expect(secondPassword).not.toBe(firstPassword);
    expect(second.headers).toEqual({ authorization: `Basic ${Buffer.from(`opencode:${secondPassword}`).toString("base64")}` });
});

test("the address counts on stderr too, after whatever the server said first", async () => {
    const binary = await standIn("echo 'Warning: a plugin is slow to load' >&2\necho 'opencode server listening on http://127.0.0.1:41236' >&2\nexec sleep 60");

    const served = await serve(binary);

    expect(served.url).toBe("http://127.0.0.1:41236");
});

// A line that reaches the pipe in two reads once resolved with the address cut short. 2.0.26 writes the line in one
// write, under PIPE_BUF, which is why boots worked.
test("an address split across two writes is read whole", async () => {
    const binary = await standIn("printf 'server listening on http://127.0.0.1:41'\nsleep 0.2\nprintf '237\\n'\nexec sleep 60");

    const served = await serve(binary);

    expect(served.url).toBe("http://127.0.0.1:41237");
});

// The stand-ins below exit straight after writing: the exit event can come before the last of the output is read, and a
// boot that rejected on it once lost the tail about 1 run in 40.
test("a server that exits before it is ready rejects with its exit and the tail of what it said", async () => {
    const binary = await standIn("echo 'Error: listen EADDRINUSE: address already in use 127.0.0.1:4096' >&2\nexit 3");

    await expect(serve(binary)).rejects.toThrow(
        new Error("OpenCode exited before it was ready (code 3). It said: Error: listen EADDRINUSE: address already in use 127.0.0.1:4096"),
    );
});

test("the tail a failed boot quotes is the last thousand characters", async () => {
    const said = `${"a".repeat(500)}${"b".repeat(1_000)}`;
    const binary = await standIn(`printf '%s' '${said}'\nexit 1`);

    await expect(serve(binary)).rejects.toThrow(new Error(`OpenCode exited before it was ready (code 1). It said: ${"b".repeat(1_000)}`));
});

test.each([
    ["says nothing", "exec sleep 60", "OpenCode did not start within 1s."],
    ["never says where it listens", "echo 'Performing one time database migration...'\nexec sleep 60", "OpenCode did not start within 1s. It said: Performing one time database migration..."],
])("a server that %s past its timeout is killed and the boot rejects", async (_case, body, sentence) => {
    const binary = await standIn(body);

    await expect(serve(binary, { timeoutMs: 1_000 })).rejects.toThrow(new Error(sentence));

    const pid = Number(await recorded("pid"));
    // Killed outright, so gone as soon as the runtime has reaped it.
    await waitFor(() => expect(processAlive(pid)).toBe(false), SETTLES);
});

test("a binary that cannot be started rejects saying why", async () => {
    await expect(serve(join(dir, "no-such-opencode"))).rejects.toThrow(/^OpenCode could not be started: .*ENOENT/);
});

test("onExit hears the exit and its cause, and a listener that comes after it hears at once", async () => {
    const binary = await standIn(`echo '${LISTENING}'\nexec sleep 60`);
    const served = await serve(binary);
    const first = exitOf(served);

    process.kill(served.process?.pid ?? 0, "SIGKILL");

    const summary = `OpenCode's server exited (SIGKILL). It said: ${LISTENING}`;
    expect(await first).toBe(summary);
    const late: string[] = [];
    served.onExit((said) => void late.push(said));
    expect(late).toEqual([summary]);
});

test("close sends SIGTERM, and waitForExit returns once the server is gone", async () => {
    const binary = await standIn(`echo '${LISTENING}'\nexec sleep 60`);
    const served = await serve(binary);
    const exited = exitOf(served);

    served.close();
    await waitForExit(processOf(served));

    expect(await exited).toBe(`OpenCode's server exited (SIGTERM). It said: ${LISTENING}`);
    expect(processAlive(served.process?.pid ?? 0)).toBe(false);
});

// On CI the real server ran the SIGTERM handlers it had installed and stayed up; the stand-in ignores SIGTERM outright.
test("waitForExit kills a server that outlives SIGTERM once the three-second grace is over, and returns on its exit", async () => {
    const binary = await standIn(`trap '' TERM\necho '${LISTENING}'\nexec sleep 60`);
    const served = await serve(binary);
    const exited = exitOf(served);
    const pid = processOf(served).pid;
    jest.useFakeTimers();

    served.close();
    const waiting = waitForExit(processOf(served));
    await advanceTimersByTimeAsync(2_999);
    expect(processAlive(pid)).toBe(true);
    await advanceTimersByTimeAsync(1);

    // The kill is sent the moment the grace ends, and the exit it causes ends the wait: nothing is looked at again.
    expect(await exited).toBe(`OpenCode's server exited (SIGKILL). It said: ${LISTENING}`);
    await waiting;
});

// A stand-in for the served process, whose exit the test decides and whose kills it counts.
const heldProcess = () => {
    const exit = Promise.withResolvers<void>();
    const kills: NodeJS.Signals[] = [];
    const served: ServedProcess = { pid: 0, exited: exit.promise, kill: (signal) => void kills.push(signal) };
    return { served, kills, exit: () => exit.resolve() };
};

test("waitForExit leaves a server that exits within the grace unkilled", async () => {
    jest.useFakeTimers();
    const held = heldProcess();

    const waiting = waitForExit(held.served);
    const settled = tracked(waiting);
    await advanceTimersByTimeAsync(2_000);
    expect(settled()).toBe(false);
    held.exit();
    await waiting;

    expect(held.kills).toEqual([]);
    expect(jest.getTimerCount()).toBe(0);
});

test("waitForExit gives up ten seconds in when even the kill does not end the server", async () => {
    jest.useFakeTimers();
    const held = heldProcess();

    const waiting = waitForExit(held.served);
    const settled = tracked(waiting);
    await advanceTimersByTimeAsync(2_999);
    expect(held.kills).toEqual([]);
    await advanceTimersByTimeAsync(1);
    expect(held.kills).toEqual(["SIGKILL"]);
    await advanceTimersByTimeAsync(6_999);
    expect(settled()).toBe(false);
    await advanceTimersByTimeAsync(1);

    await expect(waiting).rejects.toThrow(new Error("OpenCode's previous runtime has not finished stopping. Retry once it exits."));
    expect(held.kills).toEqual(["SIGKILL"]);
});

test("processAlive reads a running process as alive, one that may not be signalled too, and an ended one as gone", async () => {
    const binary = await standIn("exit 0");
    await expect(serve(binary)).rejects.toThrow(new Error("OpenCode exited before it was ready (code 0)."));
    const ended = Number(await recorded("pid"));

    // pid 1 is init: signalling it is refused (EPERM) unless this runs as root, and either way it is there.
    expect([processAlive(process.pid), processAlive(1), processAlive(ended)]).toEqual([true, true, false]);
});
