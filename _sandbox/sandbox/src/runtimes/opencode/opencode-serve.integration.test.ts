import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { type ServedServer, spawnOpencodeServe, waitForExit } from "./opencode-serve.js";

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
    for (const served of started.splice(0)) {
        served.kill("SIGKILL");
        await served.exited;
    }
    await rm(dir, { recursive: true, force: true });
});

// The stand-in `opencode`: records its pid, arguments and password, then runs `body`.
const standIn = async (body: string): Promise<string> => {
    const binary = join(dir, "opencode");
    const record = (name: string, value: string): string => `printf '%s' "${value}" > '${join(dir, name)}'`;
    await writeFile(binary, ["#!/bin/sh", record("pid", "$$"), record("args", "$*"), record("password", "$OPENCODE_SERVER_PASSWORD"), body, ""].join("\n"), {
        mode: 0o755,
    });
    return binary;
};

const recorded = (name: string): Promise<string> => readFile(join(dir, name), "utf8");

// Starts the stand-in; a server that came up is ended after the test.
const serve = async (binary: string, timeoutMs = 30_000) => {
    const served = await spawnOpencodeServe({ binary, env: {}, timeoutMs });
    started.push(served);
    return served;
};

test("a server is handed back at the address it prints, on loopback, behind a credential of its own each boot", async () => {
    const binary = await standIn(`echo 'Warning: a plugin is slow to load' >&2\necho '${LISTENING}'\nexec sleep 60`);
    const first = await serve(binary);

    const served = await serve(binary);

    expect(served.url).toBe("http://127.0.0.1:41235");
    expect(await recorded("args")).toBe("serve --hostname 127.0.0.1 --port 0");
    expect(served.headers).toEqual({ authorization: `Basic ${Buffer.from(`opencode:${await recorded("password")}`).toString("base64")}` });
    expect(served.headers).not.toEqual(first.headers);
    // Handed to the child alone: the daemon's own environment never holds the password.
    expect(process.env).not.toHaveProperty("OPENCODE_SERVER_PASSWORD");
});

// The stand-in exits straight after writing: the exit event can come before the last of the output is read, and a boot
// that rejected on it once lost the tail about 1 run in 40.
test("a server that exits before it is ready rejects with its exit and the tail of what it said", async () => {
    const binary = await standIn("echo 'Error: listen EADDRINUSE: address already in use 127.0.0.1:4096' >&2\nexit 3");

    await expect(serve(binary)).rejects.toThrow(
        new Error("OpenCode exited before it was ready (code 3). It said: Error: listen EADDRINUSE: address already in use 127.0.0.1:4096"),
    );
});

test("a server that never says where it listens is killed at its timeout, and the boot rejects with what it did say", async () => {
    const binary = await standIn("echo 'Performing one time database migration...'\nexec sleep 60");

    await expect(serve(binary, 1_000)).rejects.toThrow(new Error("OpenCode did not start within 1s. It said: Performing one time database migration..."));
});

test("a binary that cannot be started rejects saying why", async () => {
    await expect(serve(join(dir, "no-such-opencode"))).rejects.toThrow(/^OpenCode could not be started: .*ENOENT/);
});

// The OOM killer took `opencode serve` and the daemon kept handing out its client, so every Gemini turn after failed on a
// bare "fetch failed" until a restart.
test("a server that dies says so, how, and no longer reads as running", async () => {
    const served = await serve(await standIn(`echo '${LISTENING}'\nexec sleep 60`));
    expect(served.running()).toBe(true);

    process.kill(Number(await recorded("pid")), "SIGKILL");

    expect(await served.exited).toBe(`OpenCode's server exited (SIGKILL). It said: ${LISTENING}`);
    expect(served.running()).toBe(false);
});

// On CI the real server ran the SIGTERM handlers it had installed and stayed up; the stand-in ignores SIGTERM outright.
test("a server that outlives SIGTERM is killed once the three-second grace is over, and its exit ends the wait", async () => {
    const served = await serve(await standIn(`trap '' TERM\necho '${LISTENING}'\nexec sleep 60`));
    jest.useFakeTimers();

    served.kill("SIGTERM");
    const waiting = waitForExit(served);
    await advanceTimersByTimeAsync(2_999);
    expect(served.running()).toBe(true);
    await advanceTimersByTimeAsync(1);

    await waiting;
    expect(await served.exited).toBe(`OpenCode's server exited (SIGKILL). It said: ${LISTENING}`);
});
