import { spawn,execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, get as httpGet, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAdaptorServer } from "@hono/node-server";
import { packageRoot } from "@intentic/constants/node";
import { CamerasSchema } from "@intentic/sandbox-contract/schemas/camera";
import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import { DEVICE_CAMERA_CONTENT_TYPE, DEVICE_CAMERA_TEST_VECTOR, type DeviceCameraControl } from "@intentic/sandbox-contract/schemas/device-camera";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { requires } from "@intentic/testing/requires";
import { Hono } from "hono";
import sharp from "sharp";
import { z } from "zod";
import type { AppEnv } from "../../app-env.js";
import { serveRawRoutes } from "../../http/raw-route-server.js";
import { turnProof } from "../../seams/workload-stamp.js";
import { createCameraBroker } from "./camera-broker.js";
import { cameraRawRoutes, MJPEG_BOUNDARY } from "./camera.routes.js";
import type { DeviceCameraFrame } from "./device-camera-frames.js";
import { endFrame, helloFrame, monoAt, pictureFrame, testVectorBytes, tickFrame } from "./device-camera-frames.testing.js";
import { remotedCamera } from "./remoted-camera.js";
import type { WatchingSessions } from "./watching.js";

/* The whole daemon side of a computer's cameras against a fake remoted on a real Unix socket, the way netd serves the
   device's: the client reading frames off the socket however they arrive, the broker sharing one device stream among
   readers and closing it the moment the last goes, the routes answering JPEG and MJPEG, a stream revoked mid-way and
   one reopened after a drop, and `host-camera` driving every subcommand against those routes. */

const ffmpeg = requires(existsSync("/usr/bin/ffmpeg") && existsSync("/usr/bin/ffprobe"), "ffmpeg and ffprobe", {
    absentOnCi: "no CI job that runs the daemon's suites installs the browser pack; the sandbox image carries it",
});

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

interface FakeRemoted {
    readonly socket: string;
    // Each stream request remoted saw, and whether its connection has closed.
    readonly streams: { readonly url: string; closed: boolean }[];
    readonly posts: { readonly url: string; readonly body: string }[];
    handle: Handler;
}

let dir = "";
let server: Server | undefined;
let remoted: FakeRemoted;

beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "camera-remoted-"));
    const socket = join(dir, "rog.sock");
    remoted = { socket, streams: [], posts: [], handle: (_request, response) => response.writeHead(404).end() };
    server = createServer((request, response) => {
        if (request.url?.startsWith("/camera/stream") === true) {
            const seen = { url: request.url, closed: false };
            remoted.streams.push(seen);
            request.socket.on("close", () => {
                seen.closed = true;
            });
        }
        remoted.handle(request, response);
    });
    await new Promise<void>((resolve) => server?.listen(socket, resolve));
});

afterEach(async () => {
    server?.closeAllConnections();
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
});

// A real JPEG of one colour, as a camera's MJPEG would send it.
const jpegOf = (red: number, green: number, blue: number): Promise<Buffer> =>
    sharp({ create: { width: 64, height: 48, channels: 3, background: { r: red, g: green, b: blue } } })
        .jpeg()
        .toBuffer();

const ZOOM: DeviceCameraControl = { id: "zoom", label: "Zoom", type: "range", min: 100, max: 500, step: 10, default: 100, value: 100, autoCapable: false, auto: false };
const FOCUS: DeviceCameraControl = { id: "focus", label: "Focus (absolute)", type: "range", min: 0, max: 255, step: 5, default: 0, value: 30, autoCapable: true, auto: true };

const LISTING = {
    cameras: [
        { id: "asus-fhd-webcam-3f2a1c", label: "ASUS FHD webcam", kind: "color", facing: "front", available: true, granted: true, formats: [{ width: 1280, height: 720, fps: 30, encoding: "mjpeg" }], controls: [ZOOM, FOCUS], watchers: 0 },
    ],
};

// remoted streaming a frame every 40 ms until the reader hangs up, a tick in between; `after` ends it its own way.
const streaming =
    (pictures: readonly Buffer[], options: { readonly frames?: number; readonly after?: (response: ServerResponse) => void } = {}): Handler =>
    (_request, response) => {
        response.writeHead(200, { "content-type": DEVICE_CAMERA_CONTENT_TYPE });
        response.write(helloFrame(DEVICE_CAMERA_TEST_VECTOR.hello));
        let seq = 0;
        const timer = setInterval(() => {
            if (response.destroyed) {
                clearInterval(timer);
                return;
            }
            if (options.frames !== undefined && seq >= options.frames) {
                clearInterval(timer);
                options.after?.(response);
                return;
            }
            response.write(pictureFrame(seq, monoAt(seq * 40), pictures[seq % pictures.length] ?? Buffer.alloc(0)));
            response.write(tickFrame(monoAt(seq * 40 + 20)));
            seq += 1;
        }, 40);
        response.on("close", () => clearInterval(timer));
    };

// remoted's routes besides the stream: the listing, a snapshot, the controls read and set.
const answering =
    (stream: Handler, snapshot: Buffer): Handler =>
    (request, response) => {
        const url = request.url ?? "";
        if (url === "/camera/list") {
            response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(LISTING));
        } else if (url.startsWith("/camera/snapshot")) {
            response.writeHead(200, { "content-type": "image/jpeg", "x-intentic-captured": `5000000000 ${String(DEVICE_CAMERA_TEST_VECTOR.hello.clock.wallMs + 4_000)}` }).end(snapshot);
        } else if (url.startsWith("/camera/controls") && request.method === "GET") {
            response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ controls: [ZOOM, FOCUS] }));
        } else if (url.startsWith("/camera/controls")) {
            let body = "";
            request.on("data", (chunk: Buffer) => {
                body += chunk.toString();
            });
            request.on("end", () => {
                remoted.posts.push({ url, body });
                const set = z.object({ set: z.record(z.string(), z.union([z.number(), z.literal("auto")])) }).parse(JSON.parse(body)).set;
                const controls = [ZOOM, FOCUS].map((control) => {
                    const value = set[control.id];
                    return value === undefined ? control : value === "auto" ? { ...control, auto: true } : { ...control, value, auto: false };
                });
                response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ controls }));
            });
        } else {
            stream(request, response);
        }
    };

const routesOver = (audit: AuditEvent[] = []) => {
    const broker = createCameraBroker({
        devices: async () => ["rog"],
        advertises: () => true,
        refusal: () => undefined,
        cardSees: async () => true,
        listed: async () => remotedCamera(remoted.socket).list(),
        hold: () => ({ up: async () => "rog", release: () => undefined }),
        remoted: () => remotedCamera(remoted.socket),
        audit: (event) => audit.push(event),
        logger: { info: () => undefined },
    });
    const watching = unstubbed<WatchingSessions>("watching", { list: async () => [] });
    return { broker, app: serveRawRoutes(new Hono<AppEnv>(), cameraRawRoutes({ camera: broker, watching })) };
};

// The JPEGs of an MJPEG body, read until `count` came, then the caller hangs up.
const partsOf = async (response: Response, count: number): Promise<Buffer[]> => {
    const reader = response.body?.getReader();
    if (reader === undefined) {
        return [];
    }
    const parts: Buffer[] = [];
    let pending = Buffer.alloc(0);
    while (parts.length < count) {
        const read = await reader.read();
        if (read.done) {
            break;
        }
        pending = Buffer.concat([pending, read.value]);
        for (;;) {
            const headEnd = pending.indexOf("\r\n\r\n");
            const length = Number(/Content-Length: (\d+)/u.exec(pending.subarray(0, Math.max(0, headEnd)).toString())?.[1] ?? Number.NaN);
            if (headEnd === -1 || Number.isNaN(length) || pending.length < headEnd + 4 + length + 2) {
                break;
            }
            parts.push(pending.subarray(headEnd + 4, headEnd + 4 + length));
            pending = pending.subarray(headEnd + 4 + length + 2);
        }
    }
    await reader.cancel();
    return parts;
};

describe("the client on the device's socket", () => {
    test("reads the listing, a snapshot with its capture time, the controls set and read back, and the vector however the socket splits it", async () => {
        const picture = await jpegOf(200, 30, 30);
        const bytes = testVectorBytes();
        remoted.handle = answering((_request, response) => {
            response.writeHead(200, { "content-type": DEVICE_CAMERA_CONTENT_TYPE });
            // Three bytes at a time, as a slow uplink might.
            let at = 0;
            const timer = setInterval(() => {
                response.write(bytes.subarray(at, at + 3));
                at += 3;
                if (at >= bytes.length) {
                    clearInterval(timer);
                    response.end();
                }
            }, 1);
        }, picture);
        const client = remotedCamera(remoted.socket);
        expect((await client.list())?.map((camera) => camera.id)).toEqual(["asus-fhd-webcam-3f2a1c"]);
        const taken = await client.snapshot({ camera: "default", width: 640 });
        expect(taken).toEqual({ ok: true, jpeg: picture, monoNs: 5_000_000_000n, wallMs: DEVICE_CAMERA_TEST_VECTOR.hello.clock.wallMs + 4_000 });
        expect(await client.setControls("asus-fhd-webcam-3f2a1c", { zoom: 200, focus: "auto" })).toMatchObject({ ok: true, controls: [{ id: "zoom", value: 200 }, { id: "focus", auto: true }] });
        expect(remoted.posts).toEqual([{ url: "/camera/controls?camera=asus-fhd-webcam-3f2a1c", body: `{"set":{"zoom":200,"focus":"auto"}}` }]);
        const opened = await client.stream({ camera: "default", width: 640, fps: 7.5, signal: new AbortController().signal });
        const frames: DeviceCameraFrame[] = [];
        if (opened.ok) {
            for await (const frame of opened.frames) {
                frames.push(frame);
            }
        }
        expect(remoted.streams.map((stream) => stream.url)).toEqual(["/camera/stream?camera=default&width=640&fps=7.5"]);
        expect(frames.map((frame) => frame.type)).toEqual(["hello", "frame", "tick", "end"]);
    });

    test("a refusal names its switch, a body cut short is lost, and a stream that goes quiet is cut", async () => {
        remoted.handle = (request, response) => {
            if (request.url?.includes("camera=default") === true) {
                response.writeHead(403, { "content-type": "application/json" }).end(JSON.stringify({ error: "seeCamera is off", switch: "seeCamera" }));
                return;
            }
            response.writeHead(200, { "content-type": DEVICE_CAMERA_CONTENT_TYPE });
            response.write(helloFrame(DEVICE_CAMERA_TEST_VECTOR.hello));
            if (request.url?.includes("c920") === true) {
                response.write(tickFrame(1n));
                setTimeout(() => response.destroy(), 20);
            }
            // Otherwise: nothing more, not even a tick.
        };
        const client = remotedCamera(remoted.socket, { stallMs: 300 });
        const signal = new AbortController().signal;
        expect(await client.stream({ camera: "default", signal })).toEqual({ ok: false, status: 403, error: "seeCamera is off", switch: "seeCamera" });
        const types = async (camera: string): Promise<unknown[]> => {
            const opened = await client.stream({ camera, signal });
            const read: unknown[] = [];
            if (opened.ok) {
                for await (const frame of opened.frames) {
                    read.push(frame.type === "end" ? frame : frame.type);
                }
            }
            return read;
        };
        expect(await types("hd-pro-webcam-c920-0a1b2c")).toEqual(["hello", "tick", { type: "end", reason: "lost", cut: true }]);
        expect(await types("asus-fhd-webcam-3f2a1c")).toEqual(["hello", { type: "end", reason: "lost", cut: true }]);
        await waitFor(() => expect(remoted.streams.filter((stream) => !stream.closed).map((stream) => stream.url)).toEqual([]), { timeout: 3_000 });
    });
});

describe("the broker and the routes over it", () => {
    test("two MJPEG readers share one stream on the computer, and it closes the moment the last one hangs up", async () => {
        const pictures = [await jpegOf(255, 0, 0), await jpegOf(0, 0, 255)];
        remoted.handle = answering(streaming(pictures), pictures[0] ?? Buffer.alloc(0));
        const audit: AuditEvent[] = [];
        const { app, broker } = routesOver(audit);
        const first = await app.request("/camera/stream?camera=rog:default");
        const second = await app.request("/camera/stream?camera=rog:default");
        expect([first.status, first.headers.get("content-type"), first.headers.get("x-intentic-camera-width")]).toEqual([200, `multipart/x-mixed-replace; boundary=${MJPEG_BOUNDARY}`, "1280"]);
        const [a, b] = await Promise.all([partsOf(first, 3), partsOf(second, 3)]);
        for (const part of [...a, ...b]) {
            expect(pictures.some((picture) => picture.equals(part))).toBe(true);
        }
        expect(remoted.streams).toHaveLength(1);
        await waitFor(() => expect(remoted.streams[0]?.closed).toBe(true));
        expect(broker.streams()).toEqual([]);
        expect(audit.map((event) => event.action)).toEqual(["device.camera.stream.open", "device.camera.stream.close"]);
    });

    test("a snapshot answers the computer's JPEG with its capture time, and the controls are read and set through the routes", async () => {
        const picture = await jpegOf(10, 200, 10);
        remoted.handle = answering(streaming([picture]), picture);
        const { app } = routesOver();
        const shot = await app.request("/camera/snapshot?camera=rog:default&width=640");
        expect([shot.status, shot.headers.get("content-type"), shot.headers.get("x-intentic-camera-source")]).toEqual([200, "image/jpeg", "camera"]);
        expect(Buffer.from(await shot.arrayBuffer()).equals(picture)).toBe(true);
        expect(Number(shot.headers.get("x-intentic-captured"))).toBe(DEVICE_CAMERA_TEST_VECTOR.hello.clock.wallMs + 4_000);
        const read = await app.request("/camera/controls?camera=rog:default");
        expect(await read.json()).toEqual({ camera: "rog:default", controls: [ZOOM, FOCUS] });
        const set = await app.request("/camera/controls?camera=rog:default", { method: "POST", body: JSON.stringify({ set: { zoom: 300 } }), headers: { "content-type": "application/json" } });
        expect(await set.json()).toMatchObject({ camera: "rog:default", controls: [{ id: "zoom", value: 300 }, { id: "focus", value: 30 }] });
        const bad = await app.request("/camera/controls?camera=rog:default", { method: "POST", body: JSON.stringify({ set: { Zoom: 1 } }) });
        expect(bad.status).toBe(400);
        const listed = CamerasSchema.parse(await (await app.request("/camera/list")).json());
        expect(listed.cameras.map((camera) => [camera.ref, camera.label])).toEqual([["rog:asus-fhd-webcam-3f2a1c", "ASUS FHD webcam"]]);
    });

    test("the switch turned off mid-stream ends the body, and a stream refused at its start answers 403 in the card's words", async () => {
        const picture = await jpegOf(50, 50, 50);
        remoted.handle = answering(streaming([picture], { frames: 2, after: (response) => response.end(endFrame({ reason: "revoked" })) }), picture);
        const { app, broker } = routesOver();
        const response = await app.request("/camera/stream?camera=rog:default");
        expect(response.status).toBe(200);
        // The body ends by itself after the frames remoted sent before the switch went off.
        const parts = await partsOf(response, 10);
        expect(parts.length).toBeLessThanOrEqual(2);
        await waitFor(() => expect(broker.streams()).toEqual([]));
        remoted.handle = (_request, refused) => refused.writeHead(403, { "content-type": "application/json" }).end(JSON.stringify({ error: "off", switch: "seeCamera" }));
        const refusedNow = await app.request("/camera/stream?camera=rog:default");
        expect([refusedNow.status, await refusedNow.json()]).toEqual([
            403,
            { error: `Turn on "See through its cameras" on rog's card to let this sandbox see through its cameras.`, reason: "refused" },
        ]);
    });

    test("a stream that drops is opened again, and the MJPEG body carries on across it", async () => {
        const [before, after] = [await jpegOf(255, 255, 0), await jpegOf(0, 255, 255)];
        let connection = 0;
        remoted.handle = (request, response) => {
            connection += 1;
            // The first connection sends two frames and breaks; the second carries on.
            streaming([connection === 1 ? before : after], connection === 1 ? { frames: 2, after: (cut) => cut.destroy() } : {})(request, response);
        };
        const { app } = routesOver();
        const response = await app.request("/camera/stream?camera=rog:default");
        const parts = await partsOf(response, 4);
        expect(parts.some((part) => part.equals(before))).toBe(true);
        expect(parts.at(-1)?.equals(after)).toBe(true);
        expect(remoted.streams.length).toBe(2);
    });
});

describe("host-camera against the routes", () => {
    const CLI = join(packageRoot(import.meta.url), "bin", "host-camera");
    let daemon: { readonly port: number; readonly close: () => void } | undefined;
    let picture: Buffer = Buffer.alloc(0);

    beforeEach(async () => {
        picture = await jpegOf(120, 60, 200);
        remoted.handle = answering(streaming([picture]), picture);
        const { app } = routesOver();
        const listening = createAdaptorServer({ fetch: app.fetch });
        listening.listen(0, "127.0.0.1");
        await once(listening, "listening");
        const { port } = z.object({ port: z.number() }).parse(listening.address());
        daemon = { port, close: () => listening.close() };
        await writeFile(join(dir, ".token"), "token\n");
    });
    afterEach(() => daemon?.close());

    const run = (args: readonly string[], options: { readonly untilBytes?: number } = {}): Promise<{ code: number; out: Buffer; err: string }> =>
        new Promise((done) => {
            const child = spawn(process.execPath, [CLI, ...args], {
                cwd: dir,
                env: {
                    PATH: process.env["PATH"] ?? "",
                    HOME: process.env["HOME"] ?? "",
                    SANDBOX_PORT: String(daemon?.port ?? 0),
                    INTENTIC_AGENT_TOKEN_PATH: join(dir, ".token"),
                    INTENTIC_TURN_OWNER: "conv-a",
                    INTENTIC_TURN_PROOF: turnProof("conv-a"),
                },
                stdio: ["ignore", "pipe", "pipe"],
            });
            const out: Buffer[] = [];
            let size = 0;
            let err = "";
            child.stdout.on("data", (chunk: Buffer) => {
                out.push(chunk);
                size += chunk.length;
                if (options.untilBytes !== undefined && size >= options.untilBytes) {
                    child.kill("SIGINT");
                }
            });
            child.stderr.on("data", (chunk) => {
                err += String(chunk);
            });
            child.on("exit", (code) => done({ code: code ?? -1, out: Buffer.concat(out), err }));
        });

    test("list, snap, controls and status each make their one call and say what came back", async () => {
        const listed = await run(["list"]);
        expect([listed.code, listed.out.toString()]).toEqual([0, expect.stringContaining("rog:asus-fhd-webcam-3f2a1c")]);
        expect(listed.out.toString()).toContain("sizes: 1280x720");
        expect(JSON.parse((await run(["list", "--json"])).out.toString())).toMatchObject({ cameras: [{ ref: "rog:asus-fhd-webcam-3f2a1c" }] });
        const snapped = await run(["snap", "rog:default", "-o", "shot.jpg", "--width", "640"]);
        expect([snapped.code, snapped.out.toString()]).toEqual([0, expect.stringContaining("shot.jpg:")]);
        expect((await readFile(join(dir, "shot.jpg"))).equals(picture)).toBe(true);
        const toStdout = await run(["snap", "rog:default", "-o", "-"]);
        expect(toStdout.out.equals(picture)).toBe(true);
        const set = await run(["controls", "rog:default", "--set", "zoom=200", "--set", "focus=auto"]);
        expect(set.code).toBe(0);
        expect(set.out.toString()).toMatch(/^zoom +200 +\[100\.\.500 step 10; default 100\]/mu);
        expect(remoted.posts.map((post) => post.body)).toEqual([`{"set":{"zoom":200,"focus":"auto"}}`]);
        expect((await run(["controls", "rog:default", "--set", "zoom"])).code).toBe(2);
        const status = await run(["status"]);
        expect([status.code, status.out.toString()]).toEqual([0, "No camera is open now.\n"]);
    });

    test("stream writes whole JPEGs to stdout until it is stopped, and the computer's stream closes after it", async () => {
        const streamed = await run(["stream", "rog:default"], { untilBytes: picture.length * 3 });
        expect(streamed.code).toBe(0);
        expect(streamed.out.subarray(0, picture.length).equals(picture)).toBe(true);
        await waitFor(() => expect(remoted.streams.every((stream) => stream.closed)).toBe(true));
    });

    test("a refusal exits 1 with the daemon's words", async () => {
        remoted.handle = (_request, response) => response.writeHead(403, { "content-type": "application/json" }).end(JSON.stringify({ error: "off", switch: "seeCamera" }));
        const refused = await run(["snap", "rog:default", "-o", "x.jpg"]);
        expect([refused.code, refused.out.toString()]).toEqual([1, `host-camera: Turn on "See through its cameras" on rog's card to let this sandbox see through its cameras.\n`]);
    });

    test("serve hands each local reader the MJPEG stream and a snapshot, opening the camera only while something reads", async () => {
        const port = 20_000 + Math.floor(Math.random() * 20_000);
        const child = spawn(process.execPath, [CLI, "serve", "rog:default", "--port", String(port)], {
            cwd: dir,
            env: { PATH: process.env["PATH"] ?? "", SANDBOX_PORT: String(daemon?.port ?? 0), INTENTIC_AGENT_TOKEN_PATH: join(dir, ".token") },
            stdio: ["ignore", "pipe", "pipe"],
        });
        try {
            await new Promise<void>((resolve) => child.stdout.once("data", () => resolve()));
            expect(remoted.streams).toEqual([]);
            const body = await new Promise<Buffer>((resolve, reject) => {
                httpGet(`http://127.0.0.1:${String(port)}/`, (response) => {
                    expect(response.headers["content-type"]).toBe("multipart/x-mixed-replace; boundary=host-camera-frame");
                    const chunks: Buffer[] = [];
                    response.on("data", (chunk: Buffer) => {
                        chunks.push(chunk);
                        if (Buffer.concat(chunks).length > picture.length * 2) {
                            response.destroy();
                            resolve(Buffer.concat(chunks));
                        }
                    });
                }).on("error", reject);
            });
            expect(body.includes(picture)).toBe(true);
            await waitFor(() => expect(remoted.streams.length > 0 && remoted.streams.every((stream) => stream.closed)).toBe(true));
            const snapshot = await fetch(`http://127.0.0.1:${String(port)}/snapshot.jpg`);
            expect(Buffer.from(await snapshot.arrayBuffer()).equals(picture)).toBe(true);
        } finally {
            child.kill("SIGINT");
        }
    });

    test.skipIf(!ffmpeg.runs)(ffmpeg.title("record muxes the camera's JPEG frames into the file without re-encoding them"), async () => {
        const recorded = await run(["record", "rog:default", "--seconds", "1", "-o", "clip.mkv"]);
        expect([recorded.code, recorded.out.toString()]).toEqual([0, expect.stringContaining("the camera's JPEG frames as they came")]);
        const probed = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name,width,height", "-of", "csv=p=0", join(dir, "clip.mkv")]).toString().trim();
        expect(probed).toBe("mjpeg,64,48");
    });
});
