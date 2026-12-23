import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { uuidv7 } from "@intentic/sandbox-contract/s2s";
import { requires } from "@intentic/testing/requires";
import sharp from "sharp";
import { opt } from "../../opt.js";
import type { ContactRow } from "../contacts/contacts-store.js";
import { openS2sDb } from "../store/s2s-db.js";
import { createMessageLooks, lookedThreads } from "./message-looks.js";
import { attachmentsOf, sqliteThreadsStore, type StoredFile } from "./threads-store.js";

// What is worked out of a message's pictures and videos as it is filed, over the real store and the real encoders: the box
// each is listed with, the picture at the size a conversation draws, and which files nothing is made of.

const ffmpeg = requires(existsSync("/usr/bin/ffmpeg") && existsSync("/usr/bin/ffprobe") && existsSync("/dev/shm"), "ffmpeg, ffprobe and /dev/shm", {
    absentOnCi: "no CI job that runs the daemon's suites installs the browser pack; the sandbox image carries it",
});

// Noise, so its PNG is as large as a photograph's.
const noisy = async (width: number, height: number): Promise<Buffer> =>
    sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } })
        .png()
        .toBuffer();

const NOW = 1_800_000_000_000;
const world = (state: ContactRow["state"] = "accepted") => {
    const stored = sqliteThreadsStore(openS2sDb(join(mkdtempSync(join(tmpdir(), "s2s-looks-")), "history")));
    let changes = 0;
    const warned: string[] = [];
    const looks = createMessageLooks({
        threads: stored,
        // SAFETY: only a contact's standing is read of its row here.
        contacts: { get: async () => ({ state }) as ContactRow },
        changed: () => {
            changes += 1;
        },
        logger: {
            info: () => undefined,
            warn: (_fields: unknown, line?: string) => {
                warned.push(line ?? "");
            },
        },
    });
    let at = NOW;
    const receive = async (files: readonly StoredFile[], direction: "in" | "out" = "in", threads = stored): Promise<string> => {
        at += 1;
        const id = uuidv7(at);
        await threads.file(
            { contact: "c-1" },
            { id, direction, kind: "message", text: "", attachments: attachmentsOf(files), sentAt: at, ...opt("receivedAt", direction === "in" ? at : undefined), read: true },
            files,
        );
        return id;
    };
    const listed = async (id: string) => (await stored.placed(id))?.message.attachments ?? [];
    return { stored, looks, receive, listed, warned, changes: () => changes };
};

test("a large picture is listed with its box and a blur, and drawn from a picture that fits the conversation", async () => {
    const { looks, receive, listed, changes } = world();
    const bytes = await noisy(2400, 1600);
    const id = await receive([{ name: "poster.png", bytes }, { name: "facts.json", bytes: Buffer.from("{}") }]);
    await looks.prepare(id);

    const [poster, facts] = await listed(id);
    expect(poster).toEqual({ name: "poster.png", size: bytes.byteLength, frame: { width: 2400, height: 1600, blur: expect.any(String) } });
    expect(facts).toEqual({ name: "facts.json", size: 2 });
    const blur = await sharp(Buffer.from(poster?.frame?.blur ?? "", "base64")).metadata();
    expect([blur.format, blur.width, blur.height]).toEqual(["webp", 24, 16]);
    expect(changes()).toBe(1);

    for (const type of ["image/avif", "image/webp"] as const) {
        const drawn = await looks.picture(id, "poster.png", type);
        const { format, width, height } = await sharp(drawn).metadata();
        expect({ format: format === "heif" ? "avif" : format, width, height }).toEqual({ format: type.slice("image/".length), width: 1152, height: 768 });
        expect(drawn?.byteLength).toBeLessThan(bytes.byteLength);
    }
    expect(await looks.picture(id, "facts.json", "image/webp")).toBeUndefined();
    expect(await looks.picture(id, "nothing.png", "image/webp")).toBeUndefined();
});

test("a small picture and one that moves are listed with their box and drawn from the file", async () => {
    const { looks, receive, listed } = world();
    const small = await sharp({ create: { width: 64, height: 32, channels: 3, background: "teal" } }).png().toBuffer();
    const frames = await sharp(await noisy(200, 300), { animated: false }).resize(200, 300).raw().toBuffer();
    // Three frames of 200 by 100, stacked as sharp takes them.
    const moving = await sharp(frames, { raw: { width: 200, height: 300, channels: 3, pageHeight: 100 } })
        .gif({ delay: [100, 100, 100] })
        .toBuffer();
    const id = await receive([{ name: "dot.png", bytes: small }, { name: "loop.gif", bytes: moving }]);
    await looks.prepare(id);
    expect(await listed(id)).toMatchObject([{ frame: { width: 64, height: 32 } }, { frame: { width: 200, height: 100 } }]);
    expect(await looks.picture(id, "dot.png", "image/webp")).toBeUndefined();
    expect(await looks.picture(id, "loop.gif", "image/webp")).toBeUndefined();
});

test("a photograph held sideways is listed and drawn the way up its camera says", async () => {
    const { looks, receive, listed } = world();
    const bytes = await sharp(await noisy(1200, 800)).withMetadata({ orientation: 6 }).jpeg({ quality: 95 }).toBuffer();
    const id = await receive([{ name: "photo.jpg", bytes }]);
    await looks.prepare(id);
    expect(await listed(id)).toMatchObject([{ frame: { width: 800, height: 1200 } }]);
    const drawn = await sharp(await looks.picture(id, "photo.jpg", "image/webp")).metadata();
    expect([drawn.width, drawn.height]).toEqual([512, 768]);
});

test("nothing is decoded that is not what its name says, or that came from a contact not accepted", async () => {
    const markup = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"><image href="http://127.0.0.1:9/x"/></svg>`);
    const accepted = world();
    const disguised = await accepted.receive([{ name: "shot.png", bytes: markup }, { name: "clip.mp4", bytes: Buffer.from("#EXTM3U\nhttp://127.0.0.1:9/x\n") }]);
    await accepted.looks.prepare(disguised);
    expect((await accepted.listed(disguised)).every((file) => file.frame === undefined)).toBe(true);
    expect(await accepted.looks.picture(disguised, "shot.png", "image/webp")).toBeUndefined();
    expect(accepted.changes()).toBe(0);

    const stranger = world("pending-in");
    const bytes = await noisy(900, 900);
    const theirs = await stranger.receive([{ name: "poster.png", bytes }]);
    await stranger.looks.prepare(theirs);
    expect(await stranger.looks.picture(theirs, "poster.png", "image/webp")).toBeUndefined();
    expect((await stranger.listed(theirs))[0]?.frame).toBeUndefined();
    // Its own words sent from here are this sandbox's, whoever they went to.
    const ours = await stranger.receive([{ name: "poster.png", bytes }], "out");
    expect(await stranger.looks.picture(ours, "poster.png", "image/webp")).toBeInstanceOf(Buffer);
    expect([...accepted.warned, ...stranger.warned]).toEqual([]);
});

test("a message's looks are worked out once it is filed, and an older one's in the background", async () => {
    const { stored, looks, receive, listed } = world();
    const bytes = await noisy(400, 300);
    const older = await receive([{ name: "old.png", bytes }]);
    const prepared: string[] = [];
    const arrived = await receive([{ name: "new.png", bytes }], "in", lookedThreads(stored, { prepare: async (id) => void prepared.push(id) }));
    const words = await receive([{ name: "a.txt", bytes: Buffer.from("a") }], "in", lookedThreads(stored, { prepare: async (id) => void prepared.push(id) }));
    // Not before whoever filed it has its answer.
    expect(prepared).toEqual([]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(prepared).toEqual([arrived]);
    expect(words).not.toBe(arrived);

    await looks.catchUp(AbortSignal.abort());
    expect((await listed(older))[0]?.frame).toBeUndefined();
    await looks.catchUp(new AbortController().signal);
    expect((await listed(older))[0]?.frame).toMatchObject({ width: 400, height: 300 });
    expect((await listed(arrived))[0]?.frame).toMatchObject({ width: 400, height: 300 });
});

describe.skipIf(!ffmpeg.runs)(ffmpeg.title("a video"), () => {
    test("is listed with its box and length, drawn as a frame of it, and leaves nothing in memory", async () => {
        const { looks, receive, listed } = world();
        const file = join(mkdtempSync(join(tmpdir(), "s2s-looks-clip-")), "clip.mp4");
        execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=s=640x360:d=3:r=10", "-pix_fmt", "yuv420p", file]);
        const id = await receive([{ name: "clip.mp4", bytes: readFileSync(file) }]);
        await looks.prepare(id);
        const frame = (await listed(id))[0]?.frame;
        expect(frame).toMatchObject({ width: 640, height: 360, blur: expect.any(String) });
        expect(frame?.seconds).toBeCloseTo(3, 0);
        const still = await sharp(await looks.picture(id, "clip.mp4", "image/webp")).metadata();
        expect([still.width, still.height]).toEqual([640, 360]);
        expect(readdirSync("/dev/shm").filter((name) => name.startsWith("s2s-video-"))).toEqual([]);
    });
});
