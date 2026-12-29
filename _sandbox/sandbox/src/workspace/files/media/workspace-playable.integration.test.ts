import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { requires } from "@intentic/testing/requires";
import { createApp } from "../../../app.js";
import { services } from "../../../harness/route-services.testing.js";
import { diskTree } from "../../disk-tree.testing.js";
import { makePipe, unlessWaitingOn } from "../../named-pipe.testing.js";
import { workspacePaths } from "../../workspace.js";
import { fakeFiles } from "../../workspace-slice.testing.js";
import { statWorkspaceFileSize } from "../workspace-files.js";
import { playableMedia, type Playable } from "./workspace-playable.js";

/* A recording or video the browser can't decode plays anyway: the case that started this was a folder of WAVs, and the
   ones a browser refuses are the ADPCM and 64-bit-float kinds, AIFF, CAF, WMA and AMR; for video, AVI, WMV, FLV, MPEG
   and pictures in HEVC, 10-bit or 4:4:4. Needs ffmpeg, which the browser pack brings. */

const ffmpeg = requires(existsSync("/usr/bin/ffmpeg") && existsSync("/usr/bin/ffprobe"), "ffmpeg and ffprobe", {
    absentOnCi: "no CI job that runs the daemon's suites installs the browser pack; the sandbox image carries it",
});

// One second of a tone in `codec`, the encoding no browser decodes inside a WAV.
const writeTone = (path: string, codec: string): void => {
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", codec, path]);
};

// Two seconds of a test card `size` big with a tone under it, the picture made by `picture` (an encoder and its settings),
// boxed by the name's extension.
const writeClip = (path: string, size: string, picture: readonly string[]): void => {
    const sources = [`testsrc=size=${size}:rate=10:duration=2`, "sine=frequency=440:duration=2"].flatMap((source) => ["-f", "lavfi", "-i", source]);
    execFileSync("ffmpeg", ["-v", "error", "-y", ...sources, ...picture, "-c:a", "mp3", path]);
};

const probe = (path: string, stream: string, entries: string): string =>
    execFileSync("ffprobe", ["-v", "error", "-select_streams", stream, "-show_entries", `stream=${entries}`, "-of", "csv=p=0", path])
        .toString()
        .trim();
const codecOf = (path: string): string => probe(path, "a:0", "codec_name");

// A rendition that was ready within the wait; the tests' files are seconds long, so anything else is a failure.
const made = (answer: Playable | "rendering" | undefined): Playable => {
    if (answer === undefined || answer === "rendering") {
        throw new Error(`expected a rendition, got ${String(answer)}`);
    }
    return answer;
};

describe.skipIf(!ffmpeg.runs)(ffmpeg.title("a recording or video the browser can't decode"), () => {
    test("is rendered once as AAC, and the same rendition is handed back until the file changes", async () => {
        const root = await mkdtemp(join(tmpdir(), "ws-playable-"));
        const take = join(root, "take.wav");
        writeTone(take, "adpcm_ima_wav");
        const first = made(await playableMedia(root, take));
        expect(first.path).toMatch(/\.m4a$/);
        expect(first.type).toBe("audio/mp4");
        expect(codecOf(first.path)).toBe("aac");
        expect(made(await playableMedia(root, take)).path).toBe(first.path);

        writeTone(take, "pcm_f64le");
        const changed = made(await playableMedia(root, take));
        expect(changed.path).not.toBe(first.path);
        expect(codecOf(changed.path)).toBe("aac");
    });

    test("a video is re-encoded to H.264 in 8-bit 4:2:0 with AAC, its sides even, when its picture won't decode", async () => {
        const root = await mkdtemp(join(tmpdir(), "ws-playable-"));
        // 4:4:4 H.264 (what an encoder fed RGB frames writes by default) is refused by Chrome and Firefox alike.
        const clip = join(root, "clip.mkv");
        writeClip(clip, "321x241", ["-c:v", "libx264", "-pix_fmt", "yuv444p"]);
        const rendition = made(await playableMedia(root, clip));
        expect(rendition.path).toMatch(/\.mp4$/);
        expect(rendition.type).toBe("video/mp4");
        expect(probe(rendition.path, "v:0", "codec_name,pix_fmt,width,height")).toBe("h264,320,240,yuv420p");
        expect(codecOf(rendition.path)).toBe("aac");
    });

    test("a video whose picture already decodes is only moved into an MP4, not re-encoded", async () => {
        const root = await mkdtemp(join(tmpdir(), "ws-playable-"));
        const clip = join(root, "clip.avi");
        writeClip(clip, "320x240", ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "40"]);
        const rendition = made(await playableMedia(root, clip));
        expect(probe(rendition.path, "v:0", "codec_name,pix_fmt")).toBe("h264,yuv420p");
        // x264 writes its settings into the stream: a copy still carries the source's, a re-encode would say crf=23.
        expect((await readFile(rendition.path)).includes("crf=40.0")).toBe(true);
    });

    test("a browser that plays no licensed codec is handed Opus, and VP9 with Opus, beside the others' rendition", async () => {
        const root = await mkdtemp(join(tmpdir(), "ws-playable-"));
        const take = join(root, "take.wav");
        writeTone(take, "adpcm_ima_wav");
        const sound = made(await playableMedia(root, take, "free"));
        expect([sound.type, codecOf(sound.path)]).toEqual(["audio/webm", "opus"]);

        const clip = join(root, "clip.mp4");
        writeClip(clip, "321x241", ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-vf", "crop=320:240"]);
        const video = made(await playableMedia(root, clip, "free"));
        expect(video.type).toBe("video/webm");
        expect(probe(video.path, "v:0", "codec_name,pix_fmt,width,height")).toBe("vp9,320,240,yuv420p");
        expect(codecOf(video.path)).toBe("opus");
        expect(made(await playableMedia(root, clip)).type).toBe("video/mp4");

        // VP8 in a Matroska is what such a browser decodes already: moved, not made VP9.
        const moved = join(root, "clip.mkv");
        writeClip(moved, "320x240", ["-c:v", "libvpx", "-pix_fmt", "yuv420p"]);
        expect(probe(made(await playableMedia(root, moved, "free")).path, "v:0", "codec_name")).toBe("vp8");
    });

    test("answers that it is still being made when it takes longer than one request waits", async () => {
        const root = await mkdtemp(join(tmpdir(), "ws-playable-"));
        const clip = join(root, "clip.wmv");
        writeClip(clip, "320x240", ["-c:v", "wmv2"]);
        expect(await playableMedia(root, clip, "licensed", 0)).toBe("rendering");
        // The render went on without the request that started it; the next ask finds it.
        expect(made(await playableMedia(root, clip)).type).toBe("video/mp4");
    });
});

/* A picture only Safari draws (HEIC, TIFF) is drawn everywhere as a WebP. ImageMagick renders it where it is installed;
   without it sharp renders a TIFF and a HEIC has none, so here the TIFF cases exercise whichever of the two is present. */

const magick = requires(existsSync("/usr/bin/magick"), "ImageMagick 7", {
    absentOnCi: "no CI job that runs the daemon's suites installs ImageMagick; without it a TIFF goes to sharp, which the TIFF tests cover",
});

// A TIFF `width` by `height` in LZW, its left half red and its right half blue, so a turn shows which way it went;
// `alpha` makes it half transparent and `orientation` tags it as stored on its side.
const writeTiff = async (path: string, width: number, height: number, options: { alpha?: boolean; orientation?: number } = {}): Promise<void> => {
    const channels = options.alpha === true ? 4 : 3;
    const pixels = Buffer.alloc(width * height * channels);
    for (let at = 0; at < width * height; at += 1) {
        pixels[at * channels + (at % width < width / 2 ? 0 : 2)] = 255;
        if (channels === 4) {
            pixels[at * channels + 3] = 128;
        }
    }
    const picture = sharp(pixels, { raw: { width, height, channels } });
    await (options.orientation === undefined ? picture : picture.withMetadata({ orientation: options.orientation })).tiff({ compression: "lzw" }).toFile(path);
};

// The red and blue of one pixel of a rendition, each above half or not, which is all a lossy WebP keeps exactly.
const colourAt = async (path: string, x: number, y: number): Promise<"red" | "blue" | "other"> => {
    const { data, info } = await sharp(path).raw().toBuffer({ resolveWithObject: true });
    const at = (y * info.width + x) * info.channels;
    const [red = 0, green = 0, blue = 0] = [data[at], data[at + 1], data[at + 2]];
    return red > 128 && green < 128 && blue < 128 ? "red" : blue > 128 && red < 128 && green < 128 ? "blue" : "other";
};

// 48 by 32 stored, left half red and right half blue, with an irot turning it a quarter clockwise and an EXIF orientation
// of 6 saying the same, as an iPhone writes both: drawn right it stands 32 by 48, red on top. Made with pillow-heif.
const ROTATED_HEIC = Buffer.from(
    [
        "AAAAHGZ0eXBoZWljAAAAAG1pZjFoZWljbWlhZgAAAchtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAADRpbG9jAAAA",
        "AERAAAIAAQAAAAAB7AABAAAAAAAAACoAAgAAAAACFgABAAAAAAAAACQAAAA4aWluZgAAAAAAAgAAABVpbmZlAgAAAAABAABodmMxAAAAABVpbmZl",
        "AgAAAQACAABFeGlmAAAAAA5waXRtAAAAAAABAAABB2lwcnAAAADmaXBjbwAAAHZodmNDAQNwAAAAkAAAAAAAHvAA/P34+AAADwNgAAEAGEABDAH/",
        "/wNwAAADAJAAAAMAAAMAHroCQGEAAQAqQgEBA3AAAAMAkAAAAwAAAwAeoCCBBZbq5Ka5uAhoMCAAAAMDIAAAAwAhYgABAAZEAcFzwIkAAAATY29s",
        "cm5jbHgAAQANAAaAAAAAFGlzcGUAAAAAAAAAQAAAAEAAAAAoY2xhcAAAADAAAAABAAAAIAAAAAH////wAAAAAv///+AAAAACAAAAEHBpeGkAAAAA",
        "AwgICAAAAAlpcm90AwAAABlpcG1hAAAAAAAAAAEAAQaBAgMFhIYAAAAaaXJlZgAAAAAAAAAOY2RzYwACAAEAAQAAAFZtZGF0AAAAJigBrxOA5TH3",
        "/8ONP+mfT/XWSwSz/M+PvDqr/Cq7+EsPrKKPac/AAAAABkV4aWYAAE1NACoAAAAIAAEBEgADAAAAAQAGAAAAAAAA",
    ].join(""),
    "base64",
);

describe("a picture only Safari draws", () => {
    test("a TIFF is rendered once as a WebP of its own size, its transparency kept, and handed back until it changes", async () => {
        const root = await mkdtemp(join(tmpdir(), "ws-playable-"));
        const scan = join(root, "scan.tif");
        await writeTiff(scan, 300, 200, { alpha: true });
        const first = made(await playableMedia(root, scan));
        expect(first.path).toMatch(/\.webp$/);
        expect(first.type).toBe("image/webp");
        const meta = await sharp(first.path).metadata();
        expect([meta.format, meta.width, meta.height, meta.hasAlpha]).toEqual(["webp", 300, 200, true]);
        expect(await colourAt(first.path, 0, 0)).toBe("red");

        // Handed back from the cache: the same file, not a second render moved onto its name.
        const before = await stat(first.path);
        const again = made(await playableMedia(root, scan));
        expect(again.path).toBe(first.path);
        expect((await stat(again.path)).ino).toBe(before.ino);

        await writeTiff(scan, 120, 80);
        const changed = made(await playableMedia(root, scan));
        expect(changed.path).not.toBe(first.path);
        expect((await sharp(changed.path).metadata()).width).toBe(120);
    });

    test("a TIFF is turned upright and fitted inside 8192 px on its longest side", async () => {
        const root = await mkdtemp(join(tmpdir(), "ws-playable-"));
        const turned = join(root, "turned.tiff");
        await writeTiff(turned, 30, 20, { orientation: 6 });
        const upright = made(await playableMedia(root, turned));
        const box = await sharp(upright.path).metadata();
        expect([box.width, box.height]).toEqual([20, 30]);
        // A quarter turn clockwise brings the left edge to the top.
        expect(await colourAt(upright.path, 10, 0)).toBe("red");
        expect(await colourAt(upright.path, 10, 29)).toBe("blue");

        const wide = join(root, "wide.tif");
        await writeTiff(wide, 8200, 16);
        const fitted = await sharp(made(await playableMedia(root, wide)).path).metadata();
        expect([fitted.width, fitted.height]).toEqual([8192, 16]);
    });

    // Renderable on every machine, so the broken files of the kinds ffmpeg reads are here too: it answers none for them.
    test("a file that only wears a playable name has no rendition", async () => {
        const root = await diskTree({
            "notes.md": "# notes",
            "broken.wav": "not a recording",
            "broken.avi": "not a video",
            "broken.tif": "not a picture",
            "drawing.tif": '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>',
        });
        for (const name of ["notes.md", "broken.wav", "broken.avi", "broken.tif", "drawing.tif"]) {
            expect([name, await playableMedia(root, join(root, name))]).toEqual([name, undefined]);
        }
    });

    // Under every kind of name, since each is another reader: the daemon's own look at a TIFF, ImageMagick or ffmpeg.
    test("a named pipe wearing a playable name, or a link to one, has no rendition, and nothing waits on it", async () => {
        const root = await diskTree({ "linked.tif": { link: "scan.tif" }, "linked.wav": { link: "take.wav" } });
        const pipes = ["scan.tif", "take.wav", "clip.avi"].map((name) => makePipe(join(root, name)));
        const app = createApp(services({ workspace: workspacePaths(root), files: fakeFiles({ size: statWorkspaceFileSize }) }));
        const answers = Promise.all(
            ["scan.tif", "linked.tif", "take.wav", "linked.wav", "clip.avi"].map(async (name) => (await app.request(`/workspace/media?path=${name}&playable=1`)).status),
        );
        expect(await unlessWaitingOn(pipes, answers)).toEqual([415, 415, 415, 415, 415]);
    });

    test.skipIf(!magick.runs)(magick.title("a HEIC is rendered upright, turned once though both its irot and its EXIF say to"), async () => {
        const root = await mkdtemp(join(tmpdir(), "ws-playable-"));
        // A name ImageMagick would read a glob and a frame number into, were it handed the name itself.
        const photo = join(root, "IMG [1] *%d.HEIC");
        await writeFile(photo, ROTATED_HEIC);
        const rendition = made(await playableMedia(root, photo));
        expect(rendition.type).toBe("image/webp");
        const box = await sharp(rendition.path).metadata();
        expect([box.format, box.width, box.height]).toEqual(["webp", 32, 48]);
        expect(await colourAt(rendition.path, 16, 0)).toBe("red");
        expect(await colourAt(rendition.path, 16, 47)).toBe("blue");
    });

    test("streams through GET /workspace/media?playable in ranges as the WebP it is, and the original typed for Safari", async () => {
        const root = await diskTree({ "photo.heic": ROTATED_HEIC, "broken.tif": "not a picture" });
        await writeTiff(join(root, "scan.tif"), 64, 48);
        // No `auth` means loopback mode, so the ticket gate passes through.
        const app = createApp(services({ workspace: workspacePaths(root), files: fakeFiles({ size: statWorkspaceFileSize }) }));
        const media = (query: string, range?: string) => app.request(`/workspace/media?path=${query}`, range === undefined ? {} : { headers: { range } });
        const whole = await media("scan.tif&playable=1");
        const bytes = Buffer.from(await whole.arrayBuffer());
        expect([whole.status, whole.headers.get("content-type"), whole.headers.get("content-length")]).toEqual([200, "image/webp", String(bytes.byteLength)]);
        // A WebP is a RIFF file of the WEBP kind.
        expect(bytes.subarray(8, 12).toString()).toBe("WEBP");
        // The viewer's readiness poll: one byte, answered once the rendition is there.
        const poll = await media("scan.tif&playable=1", "bytes=0-0");
        expect([poll.status, poll.headers.get("content-range")]).toEqual([206, `bytes 0-0/${bytes.byteLength}`]);

        expect((await media("scan.tif")).headers.get("content-type")).toBe("image/tiff");
        expect((await media("photo.heic")).headers.get("content-type")).toBe("image/heic");
        expect([(await media("broken.tif&playable=1")).status, (await media("gone.tif&playable=1")).status]).toEqual([415, 404]);
    });
});
