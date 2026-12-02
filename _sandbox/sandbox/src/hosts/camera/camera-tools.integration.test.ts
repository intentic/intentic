import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Camera, WatchingSession } from "@intentic/sandbox-contract/schemas/camera";
import { unstubbed } from "@intentic/testing";
import sharp from "sharp";
import { z } from "zod";
import { sdkServerDoor } from "../../runtimes/daemon-tools/sdk-door.js";
import { CameraRefused } from "./camera-broker.js";
import { FOCUS, ZOOM } from "./camera-broker.testing.js";
import { type CameraToolDeps, cameraDevicesOf, createCameraServer, MODEL_IMAGE_EDGE } from "./camera-tools.js";
import { snapshotFiles } from "./watching-store.js";

// The `camera` tools as the model meets them: called by name through the server's own registry, a snapshot answered as
// an image the model can read (downscaled) with its full JPEG kept, a refusal saying which switch to ask the owner for
// and how, and nothing reaching a computer the turn was not given.

const PartSchema = z.object({ type: z.string(), text: z.string().optional(), data: z.string().optional(), mimeType: z.string().optional() });
const AnswerSchema = z.object({ result: z.object({ content: z.array(PartSchema), isError: z.boolean().optional() }) });

let root = "";
let big: Buffer;

beforeAll(async () => {
    big = await sharp({ create: { width: 3200, height: 1800, channels: 3, background: { r: 90, g: 140, b: 30 } } })
        .jpeg()
        .toBuffer();
});
beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "camera-tools-"));
});
afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

const call = async (deps: CameraToolDeps, name: string, args: Record<string, unknown>) => {
    const answer = AnswerSchema.parse(await sdkServerDoor(createCameraServer(deps)).handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }));
    return { parts: answer.result.content, text: answer.result.content.flatMap((part) => (part.text === undefined ? [] : [part.text])).join("\n"), error: answer.result.isError === true };
};

const camera = (over: Partial<Camera> & Pick<Camera, "ref" | "device" | "camera">): Camera => ({
    label: "ASUS FHD webcam",
    kind: "color",
    facing: "front",
    available: true,
    granted: true,
    live: false,
    readers: 0,
    ...over,
});

const SESSION: WatchingSession = {
    id: "watch-a1",
    camera: "rog:default",
    label: "ASUS FHD webcam",
    state: "starting",
    startedAt: "2026-12-02T09:00:00.000Z",
    wakeOnChange: true,
    onChange: 0.05,
    framesDir: "/workspace/.intentic/records/camera/watching/watch-a1/frames",
    eventsPath: "/workspace/.intentic/records/camera/watching/watch-a1/events.jsonl",
    frames: 0,
    changes: 0,
    endsAt: "2026-12-02T13:00:00.000Z",
};

const depsWith = (broker: Partial<CameraToolDeps["broker"]>, watching: Partial<CameraToolDeps["watching"]> = {}): CameraToolDeps => ({
    broker: unstubbed<CameraToolDeps["broker"]>("broker", {
        cameras: async () => [
            camera({ ref: "rog:asus-fhd-webcam-3f2a1c", device: "rog", camera: "asus-fhd-webcam-3f2a1c", formats: [{ width: 1920, height: 1080, fps: 30, encoding: "mjpeg" }], controls: [ZOOM] }),
            camera({ ref: "jurek:default", device: "jurek", camera: "default", label: "jurek's camera", granted: false, available: false, reason: `Turn on "See through its cameras" on jurek's card to let this sandbox see through its cameras.` }),
            camera({ ref: "omen:default", device: "omen", camera: "default" }),
        ],
        ...broker,
    }),
    watching: unstubbed<CameraToolDeps["watching"]>("watching", watching),
    snapshots: snapshotFiles(root),
    workspaceRoot: root,
    devices: ["rog", "jurek"],
    conversationId: "keen-otter-a1b2",
});

test("only computers granted to the turn whose agent can lend cameras get the server", () => {
    const features = new Map([
        ["rog", ["camera", "audio"]],
        ["omen", ["audio"]],
    ]);
    expect(cameraDevicesOf(["rog", "omen", "jurek"], (device) => ({ features: features.get(device) ?? [] }))).toEqual(["rog"]);
});

test("cameras lists the turn's computers alone, and for one not granted the switch to ask for", async () => {
    const { text } = await call(depsWith({}), "cameras", {});
    expect(text.split("\n")).toEqual([
        "rog:asus-fhd-webcam-3f2a1c — ASUS FHD webcam (color, front): granted; sizes 1920×1080; controls zoom",
        `jurek:default — jurek's camera (color, front): not granted. Turn on "See through its cameras" on jurek's card to let this sandbox see through its cameras. To ask the owner: \`capabilities request jurek --set seeCamera=on --why "…"\`. A switch they turned off is their decision: do not route around it.`,
    ]);
});

test("a snapshot comes back as an image a model reads, its full JPEG kept and saved where asked", async () => {
    const asked: unknown[] = [];
    const deps = depsWith({
        snapshot: async (ref, ask, by) => {
            asked.push([ref, ask, by]);
            return { ref, jpeg: big, wallMs: Date.parse("2026-12-02T09:15:03.120Z"), fromStream: false };
        },
    });
    const { parts, text, error } = await call(deps, "snapshot", { camera: "rog:default", width: 1920, save: "shots/desk.jpg" });
    expect(error).toBe(false);
    expect(asked).toEqual([["rog:default", { width: 1920 }, { conversationId: "keen-otter-a1b2", label: "the camera tools" }]]);
    const kept = join(root, ".intentic/records/camera/snapshots/rog-default-2026-12-02T09-15-03.120Z.jpg");
    expect(text).toContain(`Full JPEG: ${kept}`);
    expect(text).toContain(`Saved to: ${join(root, "shots/desk.jpg")}`);
    expect(text).toContain("3200×1800, shown here at 1568×882.");
    expect((await readFile(kept)).equals(big)).toBe(true);
    expect((await readFile(join(root, "shots/desk.jpg"))).equals(big)).toBe(true);
    const image = parts.find((part) => part.type === "image");
    expect(image?.mimeType).toBe("image/jpeg");
    const shown = await sharp(Buffer.from(image?.data ?? "", "base64")).metadata();
    expect(Math.max(shown.width ?? 0, shown.height ?? 0)).toBe(MODEL_IMAGE_EDGE);
});

test("a camera whose switch is off is refused with the request that asks for it; another computer and a save outside the workspace are refused", async () => {
    const deps = depsWith({
        snapshot: async () => {
            throw new CameraRefused(403, `Turn on "See through its cameras" on rog's card to let this sandbox see through its cameras.`);
        },
    });
    const off = await call(deps, "snapshot", { camera: "rog:default" });
    expect(off).toMatchObject({ error: true, text: expect.stringContaining('`capabilities request rog --set seeCamera=on --why "…"`') });
    expect(await call(deps, "snapshot", { camera: "omen:default" })).toMatchObject({ error: true, text: `"omen" is not among the computers this conversation may see through (rog, jurek).` });
    expect(await call(deps, "snapshot", { camera: "rog:default", save: "../../etc/x.jpg" })).toMatchObject({ error: true, text: expect.stringContaining("is outside the workspace") });
});

test("controls are read, and set with the turn's conversation named", async () => {
    const sets: unknown[] = [];
    const deps = depsWith({
        controls: async () => [ZOOM, FOCUS],
        setControls: async (_ref, set, by) => {
            sets.push([set, by.conversationId]);
            return [{ ...ZOOM, value: 200 }, FOCUS];
        },
    });
    expect((await call(deps, "controls", { camera: "rog:default" })).text).toBe(
        [
            "rog:default's controls:",
            "zoom — Zoom: 100 [100..500 step 10; default 100]",
            "focus — Focus (absolute): 30 [0..255 step 5; default 0, auto (the camera sets it)]",
        ].join("\n"),
    );
    expect((await call(deps, "controls", { camera: "rog:default", set: { zoom: 200 } })).text).toContain("Set zoom on rog:default. Its controls now:\nzoom — Zoom: 200");
    expect(sets).toEqual([[{ zoom: 200 }, "keen-otter-a1b2"]]);
});

test("watch starts a session for the turn's conversation, and stop and sessions answer it", async () => {
    const started: unknown[] = [];
    const deps = depsWith(
        {},
        {
            start: async (input, by) => {
                started.push([input, by]);
                return SESSION;
            },
            stop: async () => ({ ...SESSION, state: "stopped", stoppedAt: "2026-12-02T09:30:00.000Z", stopReason: "asked" }),
            list: async () => [SESSION],
        },
    );
    const { text } = await call(deps, "watch", { camera: "rog:default", onChange: 0.05, wakeOnChange: true });
    expect(text).toContain("watch-a1 — rog:default (ASUS FHD webcam): starting, ends by 2026-12-02T13:00:00.000Z; keeps changes past 0.05, wakes this conversation on a change");
    expect(started).toEqual([[{ camera: "rog:default", onChange: 0.05, wakeOnChange: true }, { conversationId: "keen-otter-a1b2", actor: { kind: "agent", conversationId: "keen-otter-a1b2" } }]]);
    expect((await call(deps, "stop", { id: "watch-a1" })).text).toContain("stopped 2026-12-02T09:30:00.000Z (asked)");
    expect((await call(deps, "sessions", {})).text).toContain("watch-a1 — rog:default");
});
