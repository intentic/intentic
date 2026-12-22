import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { waitFor } from "@intentic/testing/bun";
import { CAST_SCREEN_HEIGHT, CAST_SCREEN_WIDTH, displayAnswers, ensureDisplay, holdDisplay, presenceOf, releaseDisplay, screenNow } from "./display.js";
import { segmentsNow } from "./screen-memory.js";

// Which display numbers the allocator may claim. Getting this wrong is silent: claiming a number a live server still
// owns unlinks that server's socket, and every respawn then dies on "server already running" with the number gone for
// good — the display picks no new number, so every browser after it fails.

// Outside FIRST..LAST, so a real allocation in this sandbox can never race the sockets bound here.
const FILE_ONLY = 901;
const ABSTRACT_ONLY = 902;
const STALE = 903;
const NOBODY = 904;

const SOCKET_DIR = "/tmp/.X11-unix";

const socketPath = (number: number): string => `${SOCKET_DIR}/X${number}`;

// The directory an X server creates on its first start, mode 1777; a machine that has never run one — every CI
// container — has none, and a bind under a missing parent is reported by node as EACCES, not ENOENT.
beforeAll(() => {
    mkdirSync(SOCKET_DIR, { recursive: true, mode: 0o1777 });
});

const listeners: Server[] = [];

const listenAt = async (path: string): Promise<void> => {
    const server = createServer();
    listeners.push(server);
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(path, resolve);
    });
};

afterEach(async () => {
    await Promise.all(listeners.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
    for (const number of [FILE_ONLY, ABSTRACT_ONLY, STALE, NOBODY]) {
        rmSync(socketPath(number), { force: true });
    }
});

describe("presenceOf", () => {
    test("a number nothing is bound on is free", async () => {
        await expect(presenceOf(NOBODY)).resolves.toBe("free");
    });

    test("a live server on the socket file is usable", async () => {
        await listenAt(socketPath(FILE_ONLY));
        await expect(presenceOf(FILE_ONLY)).resolves.toBe("usable");
    });

    // The regression: Xvfb binds the abstract socket too, and only that one survives its file being unlinked. Probing
    // the file alone called this number free, and claiming it left a live display nothing could reach.
    test("a server holding only the abstract socket still owns the number", async () => {
        await listenAt(`\0${socketPath(ABSTRACT_ONLY)}`);
        await expect(presenceOf(ABSTRACT_ONLY)).resolves.toBe("usable");
    });

    // The case the file probe exists for: /tmp outlives a container stop, so a socket with no listener behind it is a
    // number to reclaim, not to skip forever. SIGKILL because a closed server unlinks its file, leaving nothing stale.
    test("a socket file with nothing behind it is free", async () => {
        const path = socketPath(STALE);
        const child = spawn(process.execPath, ["-e", `require("node:net").createServer().listen(${JSON.stringify(path)},()=>console.log("up"))`]);
        const refused: string[] = [];
        child.stderr.on("data", (chunk: Buffer) => refused.push(chunk.toString()));
        // Exit is raced with the greeting: a holder that dies before it listens would otherwise be waited on until the
        // test timeout, two silent minutes in place of the reason it died.
        await new Promise<void>((resolve, reject) => {
            child.stdout.once("data", () => resolve());
            child.once("exit", (code) =>
                reject(new Error(`the socket holder exited (${code}) without listening on ${path}: ${refused.join("").trim()}`)),
            );
        });
        child.kill("SIGKILL");
        await new Promise<void>((resolve) => child.once("exit", () => resolve()));
        expect(existsSync(path)).toBe(true);
        await expect(presenceOf(STALE)).resolves.toBe("free");
    });
});

// browser_close ends Chromium and the session releases its display, but the @playwright/mcp backend lives on with
// DISPLAY=:N and relaunches there on its next call: the X server must outlive the release while the backend holds it.
describe("a held display", () => {
    const KEY = `display-hold-test-${process.pid}`;
    const gone = async (display: Parameters<typeof displayAnswers>[0]): Promise<boolean> => {
        for (let waited = 0; waited < 3_000; waited += 50) {
            if (!(await displayAnswers(display))) {
                return true;
            }
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        return false;
    };

    afterEach(() => releaseDisplay(KEY));

    test("survives a release while held, and goes once the last hold does", async () => {
        if (!existsSync("/usr/bin/Xvfb")) {
            return;
        }
        const display = await ensureDisplay(KEY);
        const first = holdDisplay(KEY);
        const second = holdDisplay(KEY);
        releaseDisplay(KEY);
        expect(await displayAnswers(display)).toBe(true);
        first();
        first();
        expect(await displayAnswers(display)).toBe(true);
        second();
        expect(await gone(display)).toBe(true);
    });

    test("a release nobody asked for while held stops nothing when the hold goes", async () => {
        if (!existsSync("/usr/bin/Xvfb")) {
            return;
        }
        const display = await ensureDisplay(KEY);
        const hold = holdDisplay(KEY);
        releaseDisplay(KEY);
        // Wanted again (a login window on the same profile) after the deferred release: that release no longer stands.
        expect(await ensureDisplay(KEY)).toEqual(display);
        hold();
        expect(await displayAnswers(display)).toBe(true);
    });
});

describe("screenNow", () => {
    const KEY = `display-screen-test-${process.pid}`;

    afterEach(() => releaseDisplay(KEY));

    test("a cast screen is read off its server, which castd's RandR may have shrunk; any other display is the size it started at", async () => {
        if (!existsSync("/usr/bin/Xvfb") || !existsSync("/usr/bin/xdotool")) {
            return;
        }
        // A server smaller than the cast screen its display says it was started at: what castd leaves once it has sized
        // the screen to a viewer's box.
        const shrunk = await ensureDisplay(KEY, { width: 1538, height: 782 });
        expect(await screenNow({ ...shrunk, width: CAST_SCREEN_WIDTH, height: CAST_SCREEN_HEIGHT })).toEqual({ width: 1538, height: 782 });
        // Nothing resizes any other display: it is not asked.
        expect(await screenNow({ ...shrunk, width: 2560, height: 1600 })).toEqual({ width: 2560, height: 1600 });
        // A cast screen whose server cannot be asked is taken at the size it started at.
        expect(await screenNow({ name: `:${NOBODY}`, width: CAST_SCREEN_WIDTH, height: CAST_SCREEN_HEIGHT })).toEqual({ width: CAST_SCREEN_WIDTH, height: CAST_SCREEN_HEIGHT });
    });
});

// Xvfb leaves its screen's shared memory behind however it ends, a clean stop included: 35 MB a browser until the
// container went (2026-12-21).
describe("a display's memory", () => {
    const KEY = `display-memory-test-${process.pid}`;
    // A size nothing else starts a screen at, which is how its segment is told from the others here.
    const SIZE = { width: 1234, height: 566 };
    const screens = async () => (await segmentsNow()).filter(({ bytes }) => bytes >= SIZE.width * SIZE.height * 4 && bytes < SIZE.width * (SIZE.height + 2) * 4);

    afterEach(() => releaseDisplay(KEY));

    test("is freed when the display is released", async () => {
        if (!existsSync("/usr/bin/Xvfb")) {
            return;
        }
        const display = await ensureDisplay(KEY, SIZE);
        expect((await screens()).map(({ attached }) => attached)).toEqual([1]);
        expect(await displayAnswers(display)).toBe(true);
        releaseDisplay(KEY);
        await waitFor(async () => expect(await screens()).toEqual([]), { timeout: 3_000 });
    });
});
