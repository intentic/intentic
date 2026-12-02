import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CameraSettingsSchema, type WatchEvent, WatchEventSchema, type WatchingSession } from "@intentic/sandbox-contract/schemas/camera";
import type { AuditEvent } from "@intentic/sandbox-contract/schemas/audit";
import { waitFor } from "@intentic/testing/bun";
import sharp from "sharp";
import { CameraRefused } from "./camera-broker.js";
import type { CameraItem } from "./camera-reader.js";
import { createWatchingSessions, type WatchingSessions } from "./watching.js";
import { sharpCompare } from "./watching-change.js";
import { watchingFiles } from "./watching-store.js";
import { fakeBroker } from "./watching.testing.js";
import { type WakeAsk, WAKE_EVERY_MS } from "./watching-wake.js";

/* Watching sessions over a fake broker, comparing real JPEGs with sharp and writing their real files into a temp
   workspace: interval frames and change frames kept and said in the events, the wake on a change and its minute's
   cooldown, the switch going off, the time limit, frames removed at the stop when the owner keeps none, a session a
   crash left running, and the retention sweep's expiry. */

const START_MS = Date.parse("2026-12-02T09:00:00.000Z");
const CONVERSATION = "keen-otter-a1b2";
const MEMBER = { kind: "member", email: "owner@example.com", role: "owner" } as const;

interface Timer {
    readonly at: number;
    readonly run: () => void;
    live: boolean;
}

let root: string;
let red: Buffer;
let blue: Buffer;

beforeAll(async () => {
    const solid = (r: number, g: number, b: number) => sharp({ create: { width: 160, height: 120, channels: 3, background: { r, g, b } } }).jpeg().toBuffer();
    [red, blue] = await Promise.all([solid(220, 20, 20), solid(20, 20, 220)]);
});

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "watching-"));
});

afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

const harness = (settings: Partial<Record<"maxWatchMinutes" | "keepFramesDays", number>> = {}) => {
    const source = fakeBroker();
    const files = watchingFiles(root);
    const audit: AuditEvent[] = [];
    const wakes: WakeAsk[] = [];
    const timers: Timer[] = [];
    let now = START_MS;
    const sessions: WatchingSessions = createWatchingSessions({
        broker: source.broker,
        compare: sharpCompare(),
        settings: async () => CameraSettingsSchema.parse(settings),
        files,
        audit: (event) => audit.push(event),
        logger: { info: () => undefined, warn: () => undefined },
        now: () => now,
        timer: (ms, run) => {
            const timer: Timer = { at: now + ms, run, live: true };
            timers.push(timer);
            return () => {
                timer.live = false;
            };
        },
    });
    sessions.useWake(async (ask) => {
        wakes.push(ask);
        return "continued the conversation";
    });
    return {
        sessions,
        source,
        files,
        audit,
        wakes,
        // Moves the clock, running every timer that falls due.
        advance: (ms: number) => {
            now += ms;
            for (const timer of timers.filter((due) => due.live && due.at <= now)) {
                timer.live = false;
                timer.run();
            }
        },
    };
};

const START: CameraItem = { type: "start", label: "ASUS FHD webcam", width: 160, height: 120, fps: 30 };
const frame = (seq: number, atMs: number, jpeg: Buffer): CameraItem => ({ type: "frame", seq, wallMs: START_MS + atMs, jpeg, width: 160, height: 120 });

const eventsOf = async (session: WatchingSession): Promise<WatchEvent[]> =>
    (await readFile(session.eventsPath, "utf8"))
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => WatchEventSchema.parse(JSON.parse(line)));

// Until the session's state is as wanted: its file and listing are written in the background of the reader's items.
const settled = (sessions: WatchingSessions, id: string, wanted: (session: WatchingSession) => boolean): Promise<WatchingSession> =>
    waitFor(
        async () => {
            const session = await sessions.get(id);
            if (session === undefined || !wanted(session)) {
                throw new Error(`session ${id} never settled: ${JSON.stringify(session)}`);
            }
            return session;
        },
        { timeout: 10_000, interval: 5 },
    );

test("a session keeps a frame each interval and each change, says why in its events, and wakes its conversation once a minute", async () => {
    const { sessions, source, wakes, audit, advance } = harness();
    const session = await sessions.start({ camera: "rog:default", everySeconds: 10, onChange: 0.2, wakeOnChange: true }, { conversationId: CONVERSATION, actor: { kind: "agent", conversationId: CONVERSATION } });
    expect(session).toMatchObject({ camera: "rog:default", label: "rog's camera", state: "starting", everySeconds: 10, onChange: 0.2, wakeOnChange: true, frames: 0 });
    expect(session.framesDir).toBe(join(root, ".intentic/records/camera/watching", session.id, "frames"));
    const [reader] = source.opened;
    expect(reader?.options).toMatchObject({ fps: 5, by: { conversationId: CONVERSATION, label: "a watching session" } });
    // The first frame starts the interval; the same picture a second later is nothing; blue is a change, and red back is
    // another, inside the minute, so it wakes nobody; 10.5 s after the first, the interval keeps one again.
    reader?.push(START, frame(1, 0, red), frame(2, 1_000, red), frame(3, 2_000, blue), frame(4, 3_000, red), frame(5, 10_500, red));
    const kept = await settled(sessions, session.id, (now) => now.frames === 4);
    expect(kept).toMatchObject({ state: "watching", label: "ASUS FHD webcam", frames: 4, changes: 2 });
    // The wake's outcome is a note of its own, written whenever the delivery answers.
    const events = await waitFor(async () => {
        const read = await eventsOf(kept);
        expect(read.filter((event) => event.type === "note").map((event) => (event.type === "note" ? event.text : ""))).toEqual(["The scene changed: continued the conversation"]);
        return read;
    });
    expect(events.filter((event) => event.type !== "note").map((event) => (event.type === "frame" ? [event.why, event.file, event.change] : event.type))).toEqual([
        "started",
        ["interval", "2026-12-02T09-00-00.000Z.jpg", undefined],
        ["change", "2026-12-02T09-00-02.000Z.jpg", 1],
        ["change", "2026-12-02T09-00-03.000Z.jpg", 1],
        ["interval", "2026-12-02T09-00-10.500Z.jpg", 0],
    ]);
    expect((await readdir(kept.framesDir)).toSorted()).toHaveLength(4);
    expect((await readFile(join(kept.framesDir, "2026-12-02T09-00-02.000Z.jpg"))).equals(blue)).toBe(true);
    expect(wakes).toHaveLength(1);
    expect(wakes[0]).toMatchObject({ conversationId: CONVERSATION, outside: "camera:rog:default", messageId: `${session.id}-wake-2026-12-02T09:00:02.000Z` });
    expect(wakes[0]?.prompt).toContain(`<untrusted-content source="camera:rog:default"`);
    expect(wakes[0]?.prompt).toContain(join(kept.framesDir, "2026-12-02T09-00-02.000Z.jpg"));
    // A minute on, the next change wakes it again.
    advance(WAKE_EVERY_MS);
    reader?.push(frame(6, 70_000, blue));
    await settled(sessions, session.id, (now) => now.changes === 3);
    expect(wakes).toHaveLength(2);
    const stopped = await sessions.stop(session.id, "asked", MEMBER);
    expect(stopped).toMatchObject({ state: "stopped", stopReason: "asked", frames: 5 });
    expect(reader?.closed()).toBe(true);
    expect((await eventsOf(kept)).at(-1)).toMatchObject({ type: "stopped", reason: "asked" });
    expect(audit.map((event) => [event.action, event.actor.kind])).toEqual([
        ["camera.watch.start", "agent"],
        ["camera.watch.stop", "member"],
    ]);
});

test("a change-only session compares against its first frame without keeping it, and reads back through events", async () => {
    const { sessions, source } = harness();
    const session = await sessions.start({ camera: "rog:default", onChange: 0.05 }, { actor: MEMBER });
    expect(session.everySeconds).toBeUndefined();
    source.opened[0]?.push(START, frame(1, 0, red), frame(2, 5_000, red), frame(3, 9_000, blue));
    await settled(sessions, session.id, (now) => now.frames === 1);
    const read = await sessions.events(session.id, {});
    expect(read?.events.map((event) => event.type)).toEqual(["started", "frame"]);
    const after = await sessions.events(session.id, { since: "2026-12-02T09:00:05.000Z" });
    expect(after?.events).toEqual([{ type: "frame", at: "2026-12-02T09:00:09.000Z", file: "2026-12-02T09-00-09.000Z.jpg", why: "change", change: 1 }]);
    expect((await sessions.events(session.id, { limit: 1 }))?.more).toBe(true);
    expect(await sessions.events("watch-nope", {})).toBeUndefined();
    await sessions.stop(session.id, "asked");
});

test("the switch going off stops it as revoked; a pause is a gap; the time limit stops one by itself", async () => {
    const { sessions, source, advance } = harness({ maxWatchMinutes: 30 });
    const revoked = await sessions.start({ camera: "rog:default", everySeconds: 1 }, { actor: MEMBER });
    source.opened[0]?.push(START, { type: "paused", wallMs: START_MS + 1_000 }, { type: "resumed", wallMs: START_MS + 4_000 });
    source.opened[0]?.end("revoked", `Turn on "See through its cameras" on rog's card to let this sandbox see through its cameras.`);
    const ended = await settled(sessions, revoked.id, (now) => now.state === "stopped");
    expect(ended.stopReason).toBe("revoked");
    expect((await eventsOf(ended)).map((event) => event.type)).toEqual(["started", "gap", "stopped"]);
    const limited = await sessions.start({ camera: "rog:default", maxMinutes: 120 }, { actor: MEMBER });
    // The setting caps what the session asked for.
    expect(Date.parse(limited.endsAt) - START_MS).toBe(30 * 60_000);
    advance(30 * 60_000);
    expect(await settled(sessions, limited.id, (now) => now.state === "stopped")).toMatchObject({ stopReason: "time-limit" });
});

test("with keepFramesDays at zero a session's frames go as it stops; a refused start keeps nothing", async () => {
    const { sessions, source } = harness({ keepFramesDays: 0 });
    const session = await sessions.start({ camera: "rog:default", everySeconds: 1 }, { actor: MEMBER });
    source.opened[0]?.push(START, frame(1, 0, red));
    await settled(sessions, session.id, (now) => now.frames === 1);
    await sessions.stop(session.id, "asked");
    expect(existsSync(session.framesDir)).toBe(false);
    expect((await eventsOf(session)).map((event) => event.type)).toEqual(["started", "frame", "note", "stopped"]);
    source.refuse("rog:default", new CameraRefused(403, "Turn it on."));
    await expect(sessions.start({ camera: "rog:default" }, { actor: MEMBER })).rejects.toEqual(new CameraRefused(403, "Turn it on."));
    expect(await sessions.list()).toHaveLength(1);
});

test("a session a crash left running is marked stopped at boot, and the sweep removes stopped ones past their days", async () => {
    const { files, sessions } = harness();
    const left: WatchingSession = {
        id: "watch-left",
        camera: "rog:default",
        label: "ASUS FHD webcam",
        state: "watching",
        startedAt: "2026-12-01T09:00:00.000Z",
        wakeOnChange: false,
        everySeconds: 10,
        framesDir: files.framesDir("watch-left"),
        eventsPath: files.eventsPath("watch-left"),
        frames: 3,
        changes: 0,
        endsAt: "2026-12-01T13:00:00.000Z",
    };
    await files.writeSession(left);
    await files.writeFrame("watch-left", "2026-12-01T09-00-00.000Z.jpg", red);
    expect(await sessions.recover()).toEqual(["watch-left"]);
    const recovered = await sessions.get("watch-left");
    expect(recovered).toMatchObject({ state: "stopped", stopReason: "error", stoppedAt: new Date(START_MS).toISOString() });
    expect((await eventsOf(left)).at(-1)).toMatchObject({ type: "stopped", reason: "error" });
    expect(await sessions.recover()).toEqual([]);
    expect(await sessions.expire(START_MS)).toEqual([]);
    expect(await sessions.expire(START_MS + 1)).toEqual(["watch-left"]);
    expect(await sessions.get("watch-left")).toBeUndefined();
});
