import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createAdaptorServer } from "@hono/node-server";
import { packageRoot } from "@intentic/constants/node";
import { CamerasSchema } from "@intentic/sandbox-contract/schemas/camera";
import { DEVICE_CAMERA_CONTENT_TYPE, DEVICE_CAMERA_TEST_VECTOR, DeviceCameraControlsSetSchema } from "@intentic/sandbox-contract/schemas/device-camera";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../app-env.js";
import { serveRawRoutes } from "../../http/raw-route-server.js";
import { turnProof } from "../../seams/workload-stamp.js";
import { endFrame, helloFrame } from "../remote/device-frames.testing.js";
import { answerJson, type FakeRemoted, type Handler, playing, startRemoted } from "../remote/fake-remoted.testing.js";
import { createCameraBroker } from "./camera-broker.js";
import { controlsAfter, FOCUS, ZOOM } from "./camera-broker.testing.js";
import { cameraRawRoutes, MJPEG_BOUNDARY } from "./camera.routes.js";
import { remotedCamera } from "./remoted-camera.js";
import type { WatchingSessions } from "./watching.js";

/* The whole daemon side of a computer's cameras against a fake remoted on a real Unix socket: the routes answering JPEG
   and MJPEG, readers sharing one device stream that closes with the last of them, a stream revoked mid-way and one
   reopened after a drop, and `host-camera` driving its subcommands against those routes. How frames are read off the
   socket is audio.integration.test.ts's: the code is one (remote/remoted-socket.ts). */

const HELLO = helloFrame(DEVICE_CAMERA_TEST_VECTOR.hello);
const CAPTURED_MS = DEVICE_CAMERA_TEST_VECTOR.hello.clock.wallMs + 4_000;
const WEBCAM = "asus-fhd-webcam-3f2a1c";
const SWITCH_OFF = `Turn on "See through its cameras" on rog's card to let this sandbox see through its cameras.`;
// Stand-ins for JPEGs: nothing between the camera and the caller decodes one.
const [RED, BLUE] = [Buffer.from("a red picture"), Buffer.from("a blue picture")];
const streaming = (pictures: readonly Buffer[], options?: Parameters<typeof playing>[4]): Handler => playing(DEVICE_CAMERA_CONTENT_TYPE, HELLO, pictures, 40, options);

let remoted: FakeRemoted;
let posts: string[];

// remoted's routes, `stream` answering the one that streams.
const answering =
    (stream: Handler): Handler =>
    (request, response) => {
        const url = request.url ?? "";
        if (url === "/camera/list") {
            const camera = { id: WEBCAM, label: "ASUS FHD webcam", kind: "color", facing: "front", available: true, granted: true, formats: [{ width: 1280, height: 720, fps: 30, encoding: "mjpeg" }], watchers: 0 };
            answerJson(response, 200, { cameras: [camera, { id: "newer", kind: "radar" }] });
        } else if (url.startsWith("/camera/snapshot")) {
            response.writeHead(200, { "content-type": "image/jpeg", "x-intentic-captured": `5000000000 ${String(CAPTURED_MS)}` }).end(RED);
        } else if (url.startsWith("/camera/controls") && request.method === "GET") {
            answerJson(response, 200, { controls: [ZOOM, FOCUS] });
        } else if (url.startsWith("/camera/controls")) {
            const chunks: Buffer[] = [];
            request.on("data", (chunk: Buffer) => chunks.push(chunk));
            request.on("end", () => {
                const body = Buffer.concat(chunks).toString();
                posts.push(`${url} ${body}`);
                answerJson(response, 200, { controls: controlsAfter([ZOOM, FOCUS], DeviceCameraControlsSetSchema.parse(JSON.parse(body)).set) });
            });
        } else {
            stream(request, response);
        }
    };
const refusing: Handler = (_request, response) => answerJson(response, 403, { error: "off", switch: "seeCamera" });

const routes = () => {
    const camera = createCameraBroker({
        devices: async () => ["rog"],
        advertises: () => true,
        refusal: () => undefined,
        cardSees: async () => true,
        listed: async () => remotedCamera(remoted.socket).list(),
        hold: () => ({ up: async () => "rog", release: () => undefined }),
        remoted: () => remotedCamera(remoted.socket),
        audit: () => undefined,
        logger: { info: () => undefined },
    });
    const watching = unstubbed<WatchingSessions>("watching", { list: async () => [] });
    return { camera, app: serveRawRoutes(new Hono<AppEnv>(), cameraRawRoutes({ camera, watching })) };
};

// The pictures of an MJPEG body, read until `count` came (or it ended), then the caller hangs up.
const partsOf = async (response: Response, count: number): Promise<Buffer[]> => {
    const parts: Buffer[] = [];
    let pending = Buffer.alloc(0);
    for await (const chunk of response.body ?? []) {
        pending = Buffer.concat([pending, chunk]);
        for (;;) {
            const start = pending.indexOf("\r\n\r\n") + 4;
            const length = Number(/Content-Length: (\d+)/u.exec(pending.subarray(0, start).toString())?.[1]);
            // NaN, for a head not all here yet, is no part either.
            if (!(pending.length >= start + length + 2)) {
                break;
            }
            parts.push(pending.subarray(start, start + length));
            pending = pending.subarray(start + length + 2);
        }
        if (parts.length >= count) {
            break;
        }
    }
    return parts;
};

beforeEach(async () => {
    remoted = await startRemoted();
    remoted.handle = answering(streaming([RED, BLUE]));
    posts = [];
});
afterEach(() => remoted.close());

test("the listing, a snapshot with its capture time and the controls go through the routes to the computer and back", async () => {
    const { app } = routes();
    const shot = await app.request("/camera/snapshot?camera=rog:default&width=640");
    expect([shot.status, shot.headers.get("content-type"), shot.headers.get("x-intentic-captured")]).toEqual([200, "image/jpeg", String(CAPTURED_MS)]);
    expect(Buffer.from(await shot.arrayBuffer()).equals(RED)).toBe(true);
    const controls = "/camera/controls?camera=rog:default";
    expect(await (await app.request(controls)).json()).toEqual({ camera: "rog:default", controls: [ZOOM, FOCUS] });
    const set = await app.request(controls, { method: "POST", body: JSON.stringify({ set: { zoom: 300, focus: "auto" } }) });
    expect(await set.json()).toMatchObject({ controls: [{ id: "zoom", value: 300 }, { id: "focus", auto: true }] });
    expect(posts).toEqual([`/camera/controls?camera=default {"set":{"zoom":300,"focus":"auto"}}`]);
    expect((await app.request(controls, { method: "POST", body: JSON.stringify({ set: { Zoom: 1 } }) })).status).toBe(400);
    // The entry of a kind this daemon does not know is left out.
    expect(CamerasSchema.parse(await (await app.request("/camera/list")).json()).cameras.map((camera) => camera.ref)).toEqual([`rog:${WEBCAM}`]);
});

test("two MJPEG readers share one stream on the computer, and it closes the moment the last one hangs up", async () => {
    const { app, camera } = routes();
    const open = () => app.request("/camera/stream?camera=rog:default&width=640&fps=7.5");
    const [first, second] = await Promise.all([open(), open()]);
    expect([first.status, first.headers.get("content-type"), first.headers.get("x-intentic-camera-width")]).toEqual([200, `multipart/x-mixed-replace; boundary=${MJPEG_BOUNDARY}`, "1280"]);
    const read = await Promise.all([partsOf(first, 3), partsOf(second, 3)]);
    expect(new Set(read.flat().map(String))).toEqual(new Set([String(RED), String(BLUE)]));
    expect(remoted.streams.map((stream) => stream.url)).toEqual(["/camera/stream?camera=default&width=640&fps=7.5"]);
    await waitFor(() => expect(remoted.streams[0]?.closed).toBe(true));
    expect(camera.streams()).toEqual([]);
});

test("the switch turned off mid-stream ends the body, and a stream refused at its start answers 403 in the card's words", async () => {
    remoted.handle = streaming([RED], { frames: 2, after: (response) => response.end(endFrame({ reason: "revoked" })) });
    const { app, camera } = routes();
    expect((await partsOf(await app.request("/camera/stream?camera=rog:default"), 10)).length).toBeLessThanOrEqual(2);
    expect(camera.streams()).toEqual([]);
    remoted.handle = refusing;
    const refused = await app.request("/camera/stream?camera=rog:default");
    expect([refused.status, await refused.json()]).toEqual([403, { error: SWITCH_OFF, reason: "refused" }]);
});

test("a stream that drops is opened again, and the MJPEG body carries on across it", async () => {
    remoted.handle = (request, response) =>
        (remoted.streams.length === 1 ? streaming([RED], { frames: 2, after: (cut) => cut.destroy() }) : streaming([BLUE]))(request, response);
    const parts = (await partsOf(await routes().app.request("/camera/stream?camera=rog:default"), 4)).map(String);
    expect([parts[0], parts.at(-1), remoted.streams.length]).toEqual([String(RED), String(BLUE), 2]);
});

describe("host-camera against the routes", () => {
    let server: ReturnType<typeof createAdaptorServer>;
    let port = 0;

    beforeEach(async () => {
        server = createAdaptorServer({ fetch: routes().app.fetch });
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        ({ port } = z.object({ port: z.number() }).parse(server.address()));
        await writeFile(join(remoted.dir, ".token"), "token\n");
    });
    afterEach(() => server.close());

    const run = async (args: readonly string[], untilBytes = Number.POSITIVE_INFINITY): Promise<{ readonly code: number; readonly out: Buffer }> => {
        const child = spawn(process.execPath, [join(packageRoot(import.meta.url), "bin", "host-camera"), ...args], {
            cwd: remoted.dir,
            env: {
                PATH: process.env["PATH"] ?? "",
                SANDBOX_PORT: String(port),
                INTENTIC_AGENT_TOKEN_PATH: join(remoted.dir, ".token"),
                INTENTIC_TURN_OWNER: "conv-a",
                INTENTIC_TURN_PROOF: turnProof("conv-a"),
            },
            stdio: ["ignore", "pipe", "inherit"],
        });
        let out = Buffer.alloc(0);
        child.stdout.on("data", (chunk: Buffer) => {
            out = Buffer.concat([out, chunk]);
            if (out.length >= untilBytes) {
                child.kill("SIGINT");
            }
        });
        const [code] = await once(child, "close");
        return { code: z.number().parse(code), out };
    };

    test("list, snap and controls each make their one call, and controls refuses a set it cannot read", async () => {
        const [listed, snapped, set, bad] = await Promise.all([
            run(["list", "--json"]),
            run(["snap", "rog:default", "-o", "shot.jpg", "--width", "640"]),
            run(["controls", "rog:default", "--set", "zoom=200", "--set", "focus=auto"]),
            run(["controls", "rog:default", "--set", "zoom"]),
        ]);
        expect([listed.code, snapped.code, set.code, bad.code]).toEqual([0, 0, 0, 2]);
        expect(JSON.parse(listed.out.toString())).toMatchObject({ cameras: [{ ref: `rog:${WEBCAM}` }] });
        expect((await readFile(join(remoted.dir, "shot.jpg"))).equals(RED)).toBe(true);
        expect(posts).toEqual([`/camera/controls?camera=default {"set":{"zoom":200,"focus":"auto"}}`]);
    });

    test("stream writes whole JPEGs to stdout until it is stopped, and the computer's stream closes after it", async () => {
        const { code, out } = await run(["stream", "rog:default"], RED.length * 3);
        expect(code).toBe(0);
        expect([RED, BLUE].some((picture) => out.subarray(0, picture.length).equals(picture))).toBe(true);
        await waitFor(() => expect(remoted.streams.map((stream) => stream.closed)).toEqual([true]));
    });

    test("a refusal exits 1 with the daemon's words", async () => {
        remoted.handle = refusing;
        const { code, out } = await run(["snap", "rog:default", "-o", "x.jpg"]);
        expect([code, out.toString()]).toEqual([1, `host-camera: ${SWITCH_OFF}\n`]);
    });
});
