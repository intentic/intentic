import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { requires } from "@intentic/testing/requires";
import sharp from "sharp";
import { stateRelPath } from "../../../state-paths.js";
import { workspaceThumbnail } from "../workspace-thumbnail.js";
import { parseVideoFacts, videoFacts } from "./workspace-video.js";

/* A video's tile is a frame of it worth looking at. The case that started this: a film opening on a fade from white,
   whose first frame drew every tile as a blank card. Needs ffmpeg, which the browser pack brings. */

const ffmpeg = requires(existsSync("/usr/bin/ffmpeg") && existsSync("/usr/bin/ffprobe"), "ffmpeg and ffprobe", {
    absentOnCi: "no CI job that runs the daemon's suites installs the browser pack; the sandbox image carries it",
});

const CACHE = stateRelPath(".intentic/local/cache/", "thumbnails");

test.skipIf(!ffmpeg.runs)(ffmpeg.title("a video's tile is a frame past a white opening, in the video's own shape, cut once for every size"), async () => {
    const root = await mkdtemp(join(tmpdir(), "ws-video-"));
    const file = join(root, "fade-in.mp4");
    // Two seconds of white, then two of the test pattern: a third of the way in is still the fade, two thirds is not.
    const sources = ["color=white:s=640x360:d=2:r=10", "testsrc=s=640x360:d=2:r=10"].flatMap((source) => ["-f", "lavfi", "-i", source]);
    execFileSync("ffmpeg", ["-v", "error", "-y", ...sources, "-filter_complex", "[0:v][1:v]concat=n=2:v=1[v]", "-map", "[v]", "-pix_fmt", "yuv420p", file]);
    const facts = await videoFacts(file);
    expect([facts?.width, facts?.height]).toEqual([640, 360]);
    expect(facts?.duration).toBeCloseTo(4, 0);
    expect(await videoFacts(join(root, "absent.mp4"))).toBeUndefined();

    const tile = await workspaceThumbnail(root, file, "tile");
    const drawn = await sharp(tile!.bytes).metadata();
    expect([tile!.type, drawn.width, drawn.height]).toEqual(["image/webp", 256, 144]);
    expect((await sharp(tile!.bytes).greyscale().stats()).channels[0]!.stdev).toBeGreaterThan(16);
    const larger = await workspaceThumbnail(root, file, "e512");
    expect((await sharp(larger!.bytes).metadata()).width).toBe(512);
    // Two renditions and the one frame they were both made from.
    const kept = (await readdir(join(root, CACHE))).map((name) => extname(name));
    expect(kept.toSorted()).toEqual([".png", ".webp", ".webp"]);
});

test("a phone's quarter-turn tag swaps the box it is shown in, and a stream with no size is no answer", () => {
    const stored = { streams: [{ width: 1920, height: 1080, side_data_list: [{ rotation: -90 }] }], format: { duration: "12.5" } };
    expect(parseVideoFacts(JSON.stringify(stored))).toEqual({ width: 1080, height: 1920, duration: 12.5 });
    const tagged = { streams: [{ width: 1920, height: 1080, tags: { rotate: "180" } }], format: {} };
    expect(parseVideoFacts(JSON.stringify(tagged))).toEqual({ width: 1920, height: 1080, duration: undefined });
    expect(parseVideoFacts(JSON.stringify({ streams: [{}] }))).toBeUndefined();
    expect(parseVideoFacts("not json")).toBeUndefined();
});
