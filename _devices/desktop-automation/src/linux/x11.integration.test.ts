import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { waitFor } from "@intentic/testing/bun";
import { requires } from "@intentic/testing/requires";
import { z } from "zod";
import { FrameLog, shoot } from "../frames.js";
import { decodePng } from "../png.js";
import { withEnvironment } from "../run.js";
import { capture, frame } from "../screen.js";
import { screenTools } from "../screen-tools.js";
import { ElementRefs } from "../view.js";
import { desktop } from "../index.js";
import { clickActs, dragActs, moveActs, scrollActs } from "../pointer-acts.js";
import { closeX11, x11CapturePixels, x11Displays, x11FocusWindow, x11Frame, x11Look, x11Point, x11WatchChanges, x11Windows } from "./x11.js";
import { helloMessage, parseSetupReply, setupReplyLength } from "./x11-wire.js";

/* Direct X11 wire client against a real Xvfb: geometry, full and cropped GetImage pixel fidelity, XTEST pointer input,
   pre-armed region-filtered XDamage settle, stale-damage immunity, MIT-MAGIC-COOKIE-1 .Xauthority authentication, and
   reconnection after Xvfb restarts. Uses its own ephemeral display numbers, never :99 or :100. */

const onPath = (command: string): boolean => spawnSync("sh", ["-c", `command -v ${command}`], { stdio: "ignore" }).status === 0;

const x11Env = requires(process.platform === "linux" && onPath("Xvfb"), "Xvfb on Linux", {
    absentOnCi: "the unit test lane runs without Xvfb",
});

const freeDisplay = (offset: number): number => {
    let taken = new Set<string>();
    try {
        taken = new Set(readdirSync("/tmp/.X11-unix").map((name) => name.replace(/^X/u, "")));
    } catch {
        taken = new Set();
    }
    let number = 220 + ((process.pid + offset) % 25);
    while (taken.has(String(number)) || number === 99 || number === 100) {
        number += 1;
    }
    return number;
};

interface LiveDisplay {
    readonly number: number;
    readonly name: string;
    readonly env: NodeJS.ProcessEnv;
    readonly stop: () => Promise<void>;
}

const startXvfb = async (number: number, extraArgs: readonly string[] = [], authFile?: string): Promise<LiveDisplay> => {
    const name = `:${number}`;
    const args = [name, "-screen", "0", "1280x800x24", "-nolisten", "tcp", ...extraArgs];
    const stderr: Buffer[] = [];
    const child: ChildProcess = spawn("Xvfb", args, { stdio: ["ignore", "ignore", "pipe"] });
    child.stderr?.on("data", (chunk: Buffer) => stderr.push(chunk));
    await waitFor(
        () => {
            if (child.exitCode !== null) {
                throw new Error(`Xvfb ${name} exited ${child.exitCode}: ${Buffer.concat(stderr).toString()}`);
            }
            if (!existsSync(`/tmp/.X11-unix/X${number}`)) {
                throw new Error(`Xvfb ${name} socket not ready`);
            }
        },
        { timeout: 5_000 },
    );
    const env: NodeJS.ProcessEnv = { ...process.env, DISPLAY: name, XDG_SESSION_TYPE: "x11" };
    delete env["WAYLAND_DISPLAY"];
    delete env["INTENTIC_X11_DIRECT"];
    if (authFile === undefined) {
        delete env["XAUTHORITY"];
    } else {
        env["XAUTHORITY"] = authFile;
    }
    return {
        number,
        name,
        env,
        stop: async () => {
            child.kill();
            await waitFor(
                () => {
                    if (child.exitCode === null && child.signalCode === null) {
                        throw new Error("Xvfb still running");
                    }
                },
                { timeout: 3_000 },
            ).catch(() => undefined);
        },
    };
};

// Minimal X11 client that paints a solid rectangle on root and queries pointer coordinates to verify XTEST moves.
interface ProbeClient {
    readonly paint: (x: number, y: number, width: number, height: number, rgb: number) => Promise<void>;
    readonly pointer: () => Promise<{ readonly x: number; readonly y: number }>;
    /** Whether the left button is down, whoever pressed it. */
    readonly pressed: () => Promise<boolean>;
    readonly close: () => void;
}

const openProbe = async (displayNumber: number): Promise<ProbeClient> => {
    const sock = connect({ path: `/tmp/.X11-unix/X${displayNumber}` });
    await new Promise<void>((resolve, reject) => {
        sock.once("connect", resolve);
        sock.once("error", reject);
    });
    let buf = Buffer.alloc(0);
    let wake: (() => void) | undefined;
    sock.on("data", (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        wake?.();
    });
    const readExact = (count: number): Promise<Buffer> =>
        new Promise((resolve) => {
            const check = (): void => {
                if (buf.length >= count) {
                    const out = buf.subarray(0, count);
                    buf = buf.subarray(count);
                    wake = undefined;
                    resolve(out);
                }
            };
            wake = check;
            check();
        });
    sock.write(helloMessage());
    const head = await readExact(8);
    const body = await readExact(setupReplyLength(head) - 8);
    const setup = parseSetupReply(Buffer.concat([head, body]), 0);
    const gcId = (setup.idBase | 1) >>> 0;
    const createGc = Buffer.alloc(16);
    createGc[0] = 55;
    createGc.writeUInt16LE(4, 2);
    createGc.writeUInt32LE(gcId, 4);
    createGc.writeUInt32LE(setup.root, 8);
    sock.write(createGc);

    const readReply = async (): Promise<Buffer> => {
        for (;;) {
            const packet = await readExact(32);
            if (packet[0] === 1) {
                const extra = packet.readUInt32LE(4) * 4;
                if (extra > 0) {
                    await readExact(extra);
                }
                return packet;
            }
        }
    };

    const queryPointer = async (): Promise<Buffer> => {
        const query = Buffer.alloc(8);
        query[0] = 38; // QueryPointer
        query.writeUInt16LE(2, 2);
        query.writeUInt32LE(setup.root, 4);
        sock.write(query);
        return await readReply();
    };

    return {
        paint: async (x, y, width, height, rgb) => {
            const fg = Buffer.alloc(16);
            fg[0] = 56;
            fg.writeUInt16LE(4, 2);
            fg.writeUInt32LE(gcId, 4);
            fg.writeUInt32LE(4, 8);
            fg.writeUInt32LE(rgb >>> 0, 12);
            const fill = Buffer.alloc(20);
            fill[0] = 70;
            fill.writeUInt16LE(5, 2);
            fill.writeUInt32LE(setup.root, 4);
            fill.writeUInt32LE(gcId, 8);
            fill.writeInt16LE(x, 12);
            fill.writeInt16LE(y, 14);
            fill.writeUInt16LE(width, 16);
            fill.writeUInt16LE(height, 18);
            const sync = Buffer.alloc(4);
            sync[0] = 43;
            sync.writeUInt16LE(1, 2);
            sock.write(Buffer.concat([fg, fill, sync]));
            await readReply();
        },
        pointer: async () => {
            const reply = await queryPointer();
            return { x: reply.readInt16LE(16), y: reply.readInt16LE(18) };
        },
        pressed: async () => ((await queryPointer()).readUInt16LE(24) & 0x100) !== 0,
        close: () => sock.destroy(),
    };
};

const writeXAuthority = async (path: string, displayNumber: number, cookie: Buffer): Promise<void> => {
    const field = (value: Buffer | string): Buffer => {
        const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value, "utf8");
        const len = Buffer.alloc(2);
        len.writeUInt16BE(bytes.length, 0);
        return Buffer.concat([len, bytes]);
    };
    const fam = Buffer.alloc(2);
    fam.writeUInt16BE(256, 0);
    await writeFile(path, Buffer.concat([fam, field(hostname()), field(String(displayNumber)), field("MIT-MAGIC-COOKIE-1"), field(cookie)]), { mode: 0o600 });
};

const ToolAnswerSchema = z.object({ content: z.array(z.object({ type: z.string(), data: z.string().optional() })) });

let display: LiveDisplay | undefined;
let probe: ProbeClient | undefined;
let scratchDir = "";

beforeAll(async () => {
    if (!x11Env.runs) {
        return;
    }
    scratchDir = await mkdtemp(join(tmpdir(), "x11-wire-live-"));
    display = await startXvfb(freeDisplay(0), ["-ac"]);
    probe = await openProbe(display.number);
});

afterAll(async () => {
    closeX11();
    probe?.close();
    await display?.stop();
    if (scratchDir !== "") {
        await rm(scratchDir, { recursive: true, force: true });
    }
});

test.skipIf(!x11Env.runs)(x11Env.title("direct X11 reads geometry, grabs full and cropped pixels accurately, and moves the pointer"), async () => {
    const live = display;
    const painter = probe;
    if (live === undefined || painter === undefined) {
        throw new Error("live Xvfb was not started");
    }
    await painter.paint(40, 60, 80, 50, 0x2040ff);
    await withEnvironment(live.env, async () => {
        expect(await x11Frame()).toEqual({ width: 1280, height: 800, origin: { x: 0, y: 0 } });
        expect(await frame()).toEqual({ width: 1280, height: 800, origin: { x: 0, y: 0 } });

        const full = await x11CapturePixels();
        if (full === undefined) {
            throw new Error("x11CapturePixels returned undefined");
        }
        expect([full.width, full.height]).toEqual([1280, 800]);
        const at = (60 * 1280 + 40) * 3;
        expect([full.data[at], full.data[at + 1], full.data[at + 2]]).toEqual([0x20, 0x40, 0xff]);

        // Server-side crop returns only the requested region with matching RGB values.
        const cropped = await x11CapturePixels({ x: 40, y: 60, width: 80, height: 50 });
        if (cropped === undefined) {
            throw new Error("x11CapturePixels(region) returned undefined");
        }
        expect([cropped.width, cropped.height]).toEqual([80, 50]);
        expect([cropped.data[0], cropped.data[1], cropped.data[2]]).toEqual([0x20, 0x40, 0xff]);

        // PNG capture round-trips cleanly.
        const png = decodePng(await capture());
        expect([png.width, png.height]).toEqual([1280, 800]);
        expect([png.data[at], png.data[at + 1], png.data[at + 2]]).toEqual([0x20, 0x40, 0xff]);

        // XTEST pointer actions move the real cursor in-process.
        expect(await x11Point(moveActs({ x: 123, y: 234 }))).toBe(true);
        expect(await painter.pointer()).toEqual({ x: 123, y: 234 });
        expect(await x11Point(clickActs({ x: 300, y: 400 }, "left", { holding: ["ctrl", "super"] }))).toBe(true);
        expect(await painter.pointer()).toEqual({ x: 300, y: 400 });
        expect(await x11Point(clickActs({ x: 310, y: 410 }, "left", { times: 2 }, 40))).toBe(true);
        expect(await painter.pointer()).toEqual({ x: 310, y: 410 });
        expect(await x11Point(dragActs([{ x: 100, y: 100 }, { x: 250, y: 220 }]))).toBe(true);
        expect(await painter.pointer()).toEqual({ x: 250, y: 220 });
        expect(await x11Point(scrollActs({ x: 50, y: 70 }, "down", 3))).toBe(true);
        expect(await painter.pointer()).toEqual({ x: 50, y: 70 });
    });
});

/* Whoever asked for a drag may be killed in the middle of it, and a button left down drags whatever the person touches next.
   With xdotool the drag goes on without them; without it, the next agent to connect lets go of the button. */
describe("an agent killed in the middle of a drag", () => {
    const xdotoolToo = requires(process.platform === "linux" && onPath("Xvfb") && onPath("xdotool"), "Xvfb and xdotool on Linux", {
        absentOnCi: "the unit test lane runs without Xvfb",
    });

    const killedInTheMiddle = async (env: NodeJS.ProcessEnv): Promise<ProbeClient> => {
        const watcher = probe;
        if (watcher === undefined) {
            throw new Error("live Xvfb was not started");
        }
        const module = JSON.stringify(new URL("../index.ts", import.meta.url).href);
        const script = `const { desktop } = await import(${module}); await desktop().drag([{ x: 200, y: 200 }, { x: 600, y: 500 }], { holdMs: 400 });`;
        const agent = spawn(process.execPath, ["--conditions=@intentic/src", "-e", script], { env, stdio: ["ignore", "ignore", "inherit"] });
        await eventually(watcher, true).finally(() => agent.kill("SIGKILL"));
        return watcher;
    };
    const eventually = async (watcher: ProbeClient, down: boolean): Promise<void> =>
        await waitFor(async () => expect(await watcher.pressed()).toBe(down), { timeout: 10_000, interval: 5 });

    test.skipIf(!xdotoolToo.runs)(xdotoolToo.title("has its drag finished for it"), async () => {
        const watcher = await killedInTheMiddle(display?.env ?? {});
        await eventually(watcher, false);
        expect(await watcher.pointer()).toEqual({ x: 600, y: 500 });
    });

    test.skipIf(!x11Env.runs)(x11Env.title("leaves nothing down once another connects, where there is no xdotool"), async () => {
        const env = { ...display?.env, PATH: scratchDir };
        const watcher = await killedInTheMiddle(env);
        closeX11();
        await withEnvironment(env, async () => expect(await x11Point(moveActs({ x: 5, y: 6 }))).toBe(true));
        expect(await watcher.pressed()).toBe(false);
    });
});

/* A press while a button is down already is no press to the server, and the release after it lets go of what the person drags. */
describe("a button somebody holds", () => {
    const xdotoolToo = requires(process.platform === "linux" && onPath("Xvfb") && onPath("xdotool"), "Xvfb and xdotool on Linux", {
        absentOnCi: "the unit test lane runs without Xvfb",
    });
    const another = (env: NodeJS.ProcessEnv, ...words: readonly string[]): void => {
        expect(spawnSync("xdotool", words, { env, stdio: "ignore" }).status).toBe(0);
    };

    test.skipIf(!xdotoolToo.runs)(xdotoolToo.title("is waited for, and the click comes after it"), async () => {
        const { env, watcher } = { env: display?.env ?? {}, watcher: probe };
        const desk = desktop({ env });
        await desk.move({ x: 20, y: 20 });
        another(env, "mousedown", "1");
        let done = false;
        const click = desk.click({ x: 700, y: 300 }, "left").then(() => (done = true));
        await waitFor(async () => expect(await watcher?.pressed()).toBe(true));
        // allow(timing-hazards): what must not happen meanwhile has no end to wait for
        await new Promise((resolve) => setTimeout(resolve, 150));
        expect(done).toBe(false);
        expect(await watcher?.pointer()).toEqual({ x: 20, y: 20 });
        another(env, "mouseup", "1");
        const letGoAt = performance.now();
        await click;
        // It heard of the release, and did not wait out the three seconds it gives a person.
        // allow(timing-hazards): hearing takes a millisecond and not hearing almost three seconds, and the end is the same
        expect(performance.now() - letGoAt).toBeLessThan(1_000);
        expect(await watcher?.pointer()).toEqual({ x: 700, y: 300 });
        expect(await watcher?.pressed()).toBe(false);
    });

    test.skipIf(!xdotoolToo.runs)(xdotoolToo.title("is let go of where the program that held it is gone"), async () => {
        const { env, watcher } = { env: display?.env ?? {}, watcher: probe };
        const desk = desktop({ env });
        await desk.move({ x: 20, y: 20 });
        another(env, "mousedown", "1");
        await desk.click({ x: 640, y: 320 }, "left");
        expect(await watcher?.pointer()).toEqual({ x: 640, y: 320 });
        expect(await watcher?.pressed()).toBe(false);
    });
});

test.skipIf(!x11Env.runs)(x11Env.title("XDamage settle ignores stale paints, filters by region, and settles fast on a live paint"), async () => {
    const live = display;
    const painter = probe;
    if (live === undefined || painter === undefined) {
        throw new Error("live Xvfb was not started");
    }
    // Paint BEFORE arming the watch: stale damage must never trigger a false settle.
    await painter.paint(500, 500, 40, 40, 0x112233);
    await withEnvironment(live.env, async () => {
        const quiet = await x11WatchChanges();
        if (quiet === undefined) {
            throw new Error("x11WatchChanges returned undefined");
        }
        try {
            const started = Date.now();
            expect(await quiet.wait({ noneMs: 160, quietMs: 30, movingMs: 100 })).toBe("unchanged");
            expect(Date.now() - started).toBeGreaterThanOrEqual(130);
        } finally {
            quiet.close();
        }

        // Paint outside the watched region must be ignored.
        const croppedWatch = await x11WatchChanges({ x: 600, y: 600, width: 100, height: 100 });
        if (croppedWatch === undefined) {
            throw new Error("cropped x11WatchChanges returned undefined");
        }
        try {
            await painter.paint(0, 0, 50, 50, 0x445566);
            expect(await croppedWatch.wait({ noneMs: 150, quietMs: 30, movingMs: 100 })).toBe("unchanged");
        } finally {
            croppedWatch.close();
        }

        // Paint inside the watched region (even BEFORE wait() begins) settles cleanly right after quietMs.
        const activeWatch = await x11WatchChanges({ x: 600, y: 600, width: 100, height: 100 });
        if (activeWatch === undefined) {
            throw new Error("active x11WatchChanges returned undefined");
        }
        try {
            await painter.paint(610, 610, 20, 20, 0x778899);
            const started = Date.now();
            expect(await activeWatch.wait({ noneMs: 1_000, quietMs: 40, movingMs: 300 })).toBe("settled");
            expect(Date.now() - started).toBeLessThan(400);
            // What it settled on is over: the next wait hears only of what is drawn after it.
            expect(await activeWatch.wait({ noneMs: 120, quietMs: 40, movingMs: 300 })).toBe("unchanged");
            await painter.paint(620, 620, 20, 20, 0x99aabb);
            expect(await activeWatch.wait({ noneMs: 1_000, quietMs: 40, movingMs: 300 })).toBe("settled");
        } finally {
            activeWatch.close();
        }
    });
});

test.skipIf(!x11Env.runs)(x11Env.title("direct X11 authenticates via MIT-MAGIC-COOKIE-1 .Xauthority and reconnects after server restart"), async () => {
    const authNumber = freeDisplay(10);
    const authFile = join(scratchDir, "xauth");
    await writeXAuthority(authFile, authNumber, randomBytes(16));
    const authed = await startXvfb(authNumber, ["-auth", authFile], authFile);
    try {
        await withEnvironment(authed.env, async () => {
            expect(await x11Frame()).toEqual({ width: 1280, height: 800, origin: { x: 0, y: 0 } });
            const shot = await x11CapturePixels({ x: 0, y: 0, width: 32, height: 32 });
            expect([shot?.width, shot?.height]).toEqual([32, 32]);
        });
        // Restart Xvfb on the same display number: the cached connection drops and the next call reconnects cleanly.
        await authed.stop();
        const restarted = await startXvfb(authNumber, ["-auth", authFile], authFile);
        try {
            await withEnvironment(restarted.env, async () => {
                // One call may notice the closed socket and evict it; the next (or same) reconnects cleanly.
                const first = (await x11Frame()) ?? (await x11Frame());
                expect(first).toEqual({ width: 1280, height: 800, origin: { x: 0, y: 0 } });
            });
        } finally {
            await restarted.stop();
        }
    } finally {
        await authed.stop();
    }
});

test.skipIf(!x11Env.runs)(x11Env.title("screenTools click -> live paint -> confirmingLook settles end-to-end and shoots via raw pixels"), async () => {
    const live = display;
    const painter = probe;
    if (live === undefined || painter === undefined) {
        throw new Error("live Xvfb was not started");
    }
    const desk = desktop({ env: live.env });
    const frames = new FrameLog();
    const refs = new ElementRefs();
    // Initial shot establishes baseline frame.
    const first = await shoot(desk, frames);
    expect([first.frame.width, first.frame.height]).toEqual([1280, 800]);
    const wrapped = {
        ...desk,
        click: async (at: { readonly x: number; readonly y: number }, button: "left" | "middle" | "right") => {
            await desk.click(at, button);
            await painter.paint(200, 200, 60, 60, 0xaa33cc);
        },
    };
    const tools = screenTools(
        { open: async () => ({ screen: wrapped }), frames, refs, pointerTool: "input", place: "desktop", displays: false, readsClipboard: true },
        { drive: () => undefined },
    );
    const started = Date.now();
    const answer = await tools.pointer.run({ action: "left_click", coordinate: [220, 220], frame: first.frame.id }, undefined);
    expect(Date.now() - started).toBeLessThan(600);
    const parts = ToolAnswerSchema.parse(answer).content;
    const image = parts.find((part) => part.type === "image");
    if (image?.data === undefined) {
        throw new Error("expected a confirming screenshot image after the click painted");
    }
    // The part that was painted, with what is around it: 240×120 at (110, 170).
    const decoded = decodePng(Buffer.from(image.data, "base64"));
    expect([decoded.width, decoded.height]).toEqual([240, 120]);
    const at = ((200 - 170) * 240 + (200 - 110)) * 3;
    expect([decoded.data[at], decoded.data[at + 1], decoded.data[at + 2]]).toEqual([0xaa, 0x33, 0xcc]);
});

test.skipIf(!x11Env.runs)(x11Env.title("direct X11 lists monitors via RandR 1.5 and shrinks BGRX directly via x11Look"), async () => {
    const live = display;
    const painter = probe;
    if (live === undefined || painter === undefined) {
        throw new Error("live Xvfb was not started");
    }
    await painter.paint(0, 0, 1280, 800, 0x1080c0);
    await withEnvironment(live.env, async () => {
        const listed = await x11Displays();
        expect(listed?.[0]?.bounds).toEqual({ x: 0, y: 0, width: 1280, height: 800 });

        const looked = await x11Look(undefined, () => ({ width: 320, height: 200 }));
        expect(looked?.area).toEqual({ x: 0, y: 0, width: 1280, height: 800 });
        expect([looked?.shown.width, looked?.shown.height]).toEqual([320, 200]);
        expect([looked?.shown.data[0], looked?.shown.data[1], looked?.shown.data[2]]).toEqual([0x10, 0x80, 0xc0]);
    });
});

const openboxEnv = requires(process.platform === "linux" && onPath("Xvfb") && onPath("openbox"), "Xvfb and openbox on Linux", {
    absentOnCi: "the unit test lane runs without Xvfb/openbox",
});

test.skipIf(!openboxEnv.runs)(openboxEnv.title("direct X11 lists EWMH windows and switches focus over the wire"), async () => {
    const num = freeDisplay(20);
    const wmDisplay = await startXvfb(num, ["-ac"]);
    const wmEnv = { ...wmDisplay.env, XDG_CONFIG_HOME: join(scratchDir, "obcfg") };
    const wm = spawn("openbox", [], { env: wmEnv, stdio: "ignore" });
    const sock = connect({ path: `/tmp/.X11-unix/X${num}` });
    try {
        await new Promise<void>((res, rej) => {
            sock.once("connect", res);
            sock.once("error", rej);
        });
        let buf = Buffer.alloc(0);
        let wake: (() => void) | undefined;
        sock.on("data", (chunk: Buffer) => {
            buf = Buffer.concat([buf, chunk]);
            wake?.();
        });
        const readExact = (n: number): Promise<Buffer> =>
            new Promise((res) => {
                const go = (): void => {
                    if (buf.length >= n) {
                        const out = buf.subarray(0, n);
                        buf = buf.subarray(n);
                        wake = undefined;
                        res(out);
                    }
                };
                wake = go;
                go();
            });
        sock.write(helloMessage());
        const head = await readExact(8);
        const body = await readExact(setupReplyLength(head) - 8);
        const setup = parseSetupReply(Buffer.concat([head, body]), 0);
        const pad4 = (n: number): number => (4 - (n & 3)) & 3;
        const propStr = (wid: number, atom: number, value: string): Buffer => {
            const bytes = Buffer.from(value, "latin1");
            const len = 24 + bytes.length + pad4(bytes.length);
            const req = Buffer.alloc(len);
            req[0] = 18;
            req.writeUInt16LE(len / 4, 2);
            req.writeUInt32LE(wid >>> 0, 4);
            req.writeUInt32LE(atom, 8);
            req.writeUInt32LE(31, 12);
            req[16] = 8;
            req.writeUInt32LE(bytes.length, 20);
            bytes.copy(req, 24);
            return req;
        };
        // Wait for openbox to publish _NET_CLIENT_LIST before mapping windows.
        await waitFor(
            async () => {
                const listed = await withEnvironment(wmEnv, () => x11Windows());
                expect(Array.isArray(listed)).toBe(true);
            },
            { timeout: 3_000 },
        );
        for (let i = 1; i <= 2; i += 1) {
            const wid = (setup.idBase | i) >>> 0;
            const cw = Buffer.alloc(32);
            cw[0] = 1;
            cw.writeUInt16LE(8, 2);
            cw.writeUInt32LE(wid, 4);
            cw.writeUInt32LE(setup.root, 8);
            cw.writeInt16LE(40 * i, 12);
            cw.writeInt16LE(40 * i, 14);
            cw.writeUInt16LE(320, 16);
            cw.writeUInt16LE(200, 18);
            cw.writeUInt16LE(1, 22);
            sock.write(Buffer.concat([cw, propStr(wid, 39, `Win ${i}`), propStr(wid, 67, `inst${i}\0App${i}\0`)]));
        }
        const show = (): void => {
            for (let i = 1; i <= 2; i += 1) {
                const mw = Buffer.alloc(8);
                mw[0] = 8;
                mw.writeUInt16LE(2, 2);
                mw.writeUInt32LE((setup.idBase | i) >>> 0, 4);
                sock.write(mw);
            }
        };
        await withEnvironment(wmEnv, async () => {
            const listed = await waitFor(
                async () => {
                    // Asked again each time: openbox loses what is asked of it between its first list and the end of its own start.
                    show();
                    const wins = await x11Windows();
                    expect(wins?.length).toBe(2);
                    return wins!;
                },
                { timeout: 3_000 },
            );
            expect(listed.map((w) => [w.app, w.title, w.bounds.width, w.bounds.height])).toEqual([
                ["App1", "Win 1", 320, 200],
                ["App2", "Win 2", 320, 200],
            ]);
            const first = listed[0]!;
            const second = listed[1]!;
            expect(await x11FocusWindow(first.id)).toBe(true);
            expect((await x11Windows())?.find((w) => w.focused)?.id).toBe(first.id);
            expect(await x11FocusWindow(second.id)).toBe(true);
            expect((await x11Windows())?.find((w) => w.focused)?.id).toBe(second.id);
        });
    } finally {
        sock.destroy();
        wm.kill();
        await wmDisplay.stop();
    }
});

test.skipIf(!x11Env.runs)(x11Env.title("INTENTIC_X11_DIRECT=0 disables direct X11 cleanly"), async () => {
    const live = display;
    if (live === undefined) {
        throw new Error("live Xvfb was not started");
    }
    await withEnvironment({ ...live.env, INTENTIC_X11_DIRECT: "0" }, async () => {
        expect(await x11Frame()).toBeUndefined();
        expect(await x11CapturePixels()).toBeUndefined();
        expect(await x11Look(undefined, (size) => size)).toBeUndefined();
        expect(await x11Displays()).toBeUndefined();
        expect(await x11Windows()).toBeUndefined();
        expect(await x11FocusWindow("0x1")).toBe(false);
        expect(await x11WatchChanges()).toBeUndefined();
        expect(await x11Point(clickActs({ x: 10, y: 10 }, "left"))).toBe(false);
    });
});
