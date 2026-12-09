import { createHash, randomBytes } from "node:crypto";
import { mkdir, open, readdir, rename, rm, stat, symlink } from "node:fs/promises";
import { extname, join } from "node:path";
import sharp from "sharp";
import { SingleFlight } from "@intentic/base/async";
import { runCheck } from "../../../workload/run-check.js";
import { statePath } from "../../../state-paths.js";
import { contentTypeForPath } from "../workspace-files-download.js";
import { isVideo, videoToolsPresent } from "./workspace-video.js";

// What the reader's browser can't show, made so it can, once, and kept per version of the file so a reopen streams it at
// once. A recording or a video goes through ffmpeg into an MP4 box every engine plays. A recording (AIFF and CAF outside
// Safari, WMA, AMR, a WAV holding ADPCM or 64-bit floats) becomes AAC. A video (AVI, WMV, FLV, MPEG, a Matroska or a
// phone's HEVC outside the browsers that decode it) becomes H.264 and AAC; one whose picture is already H.264 is only
// moved into the new box, which takes seconds however long it runs. A picture only Safari draws (HEIC, TIFF) becomes a
// WebP every engine draws: its first page or primary image, turned upright, fitted inside 8192 px. ImageMagick reads both
// where it is installed (HEIC through libheif, which assembles an iPhone's tiled picture; TIFF through libtiff, every
// compression); without it sharp reads a TIFF, and a HEIC has none: sharp's libheif decodes AV1 only, and ffmpeg decodes
// just the first tile of a tiled HEIC. ffmpeg is no reader for TIFF either: it draws a tiled or JPEG-compressed one black
// and ignores its orientation. The viewer asks for a rendition only after the original failed (MediaViewer, the picture
// viewer after its own decoder), so a file the browser shows is never touched.

// What this renders: anything the media route types as audio, which is the set the editor files under audio too, the
// formats the editor files under video, and the pictures below.
const isAudio = (path: string): boolean => contentTypeForPath(path).startsWith("audio/");

// An hour of speech renders in well under a minute; a video is re-encoded at a fraction of real time on a few cores.
// Past these the file isn't one a person is waiting on.
const AUDIO_TIMEOUT_MS = 5 * 60_000;
const VIDEO_TIMEOUT_MS = 30 * 60_000;
// How long one request waits for a rendition before answering that it is still being made (503, which the player asks
// again after): a proxy in front of the daemon (Cloudflare's is 100 s) drops a request held longer, and the render it
// started goes on without it.
const READY_WAIT_MS = 20_000;
// ffmpeg's own complaints are a line or two; a bound, not a budget.
const CAPTURE_BYTES = 64 * 1024;
const PROBE_TIMEOUT_MS = 10_000;
// Renditions kept before the cache is emptied. A recording is about 1.4 MB a minute, a picture a few megabytes and a video
// tens of megabytes, so this bounds it at a few gigabytes, and the price of forgetting is one render.
const MAX_CACHED = 64;
// The largest box a re-encoded picture keeps, either way up: what a viewer pane shows, and a 4K source re-encoded in
// full would take as long again for nothing the reader sees.
const VIDEO_EDGE = 1920;

interface Rendering {
    // Bumped when its encoding changes, so renditions made at old settings are not served.
    readonly encoding: string;
    readonly extension: string;
    readonly type: string;
    // Writes the rendition of `target` to `output`, answering whether it did; render removes whatever a failure left.
    readonly make: (target: string, output: string) => Promise<boolean>;
}

// One command line, run to its end or its deadline: whether it finished.
const finishes = async (argv: readonly string[], timeoutMs: number): Promise<boolean> => {
    const ran = await runCheck({ argv, timeoutMs, workload: { class: "command" }, kind: "media-probe", captureBytes: CAPTURE_BYTES });
    return ran.exitCode === 0;
};

// Command lines as ways to try in order: the first that finishes wins, and a failed one's scratch file goes before the
// next one writes it.
const firstThatFinishes = async (attempts: readonly (readonly string[])[], output: string, timeoutMs: number): Promise<boolean> => {
    for (const argv of attempts) {
        if (await finishes(argv, timeoutMs)) {
            return true;
        }
        // allow(silent-catch): the scratch file may never have been written
        await rm(output, { force: true }).catch(() => undefined);
    }
    return false;
};

// ffmpeg making an MP4 of `target` at `output`, `args` between them.
const intoMp4 = (target: string, args: readonly string[], output: string): readonly string[] => [
    "ffmpeg",
    "-v",
    "error",
    "-nostdin",
    "-y",
    "-i",
    target,
    ...args,
    // The index up front, so the player can start and seek before it has read to the end.
    "-movflags",
    "+faststart",
    "-f",
    "mp4",
    output,
];

const AUDIO: Rendering = {
    encoding: "aac-192k-v1",
    extension: "m4a",
    type: "audio/mp4",
    // The first audio stream only: no cover art (an attached picture would make the box a video), no subtitles.
    make: (target, output) =>
        firstThatFinishes([intoMp4(target, ["-map", "0:a:0", "-vn", "-sn", "-dn", "-c:a", "aac", "-b:a", "192k"], output)], output, AUDIO_TIMEOUT_MS),
};

// Whether the first video stream is a picture every browser decodes as it stands: H.264 in 8-bit 4:2:0. Asked so a file
// that only came in a box the browser refuses (an AVI, a Matroska) is moved rather than re-encoded.
const decodesAsItStands = async (target: string): Promise<boolean> => {
    const ran = await runCheck({
        argv: ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,pix_fmt", "-of", "csv=p=0", target],
        timeoutMs: PROBE_TIMEOUT_MS,
        workload: { class: "command" },
        kind: "media-probe",
        captureBytes: CAPTURE_BYTES,
    });
    return ran.exitCode === 0 && /^h264,(yuv420p|yuvj420p)$/.test(ran.stdout.trim());
};

// The first picture and, where there is one, the first sound: no subtitles or data streams an MP4 can't carry.
const VIDEO_STREAMS = ["-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn"] as const;
const VIDEO_SOUND = ["-c:a", "aac", "-b:a", "160k"] as const;
const REENCODED = [
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "23",
    // 8-bit 4:2:0, what every decoder takes; a 10-bit or 4:4:4 source is the usual reason a browser refuses one.
    "-pix_fmt",
    "yuv420p",
    // Within the box, never enlarged, both sides even, as 4:2:0 needs.
    "-vf",
    `scale=w='min(${VIDEO_EDGE},iw)':h='min(${VIDEO_EDGE},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`,
] as const;

const VIDEO: Rendering = {
    encoding: "h264-aac-v1",
    extension: "mp4",
    type: "video/mp4",
    // A picture that decodes as it stands is moved first; a box that can't hand it over whole (an AVI without timestamps)
    // falls back to the re-encode every other picture gets.
    make: async (target, output) =>
        firstThatFinishes(
            [
                ...((await decodesAsItStands(target)) ? [intoMp4(target, [...VIDEO_STREAMS, "-c:v", "copy", ...VIDEO_SOUND], output)] : []),
                intoMp4(target, [...VIDEO_STREAMS, ...REENCODED, ...VIDEO_SOUND], output),
            ],
            output,
            VIDEO_TIMEOUT_MS,
        ),
};

// The longest side a picture keeps, never enlarged: more than a screen shows whole, well inside WebP's own 16383, and a
// scan or a stitched panorama past it is shrunk to fit rather than refused.
const PICTURE_EDGE = 8192;
const PICTURE_QUALITY = 90;
// A hundred-megapixel TIFF decodes and encodes in seconds; past this the file isn't one a person is waiting on.
const PICTURE_TIMEOUT_MS = 2 * 60_000;

type PictureCoder = "heic" | "tiff";

// ImageMagick's coder for each picture this renders, named outright so a file wearing the wrong extension never reaches
// another coder, or a delegate one would hand it to.
const PICTURE_CODERS: ReadonlyMap<string, PictureCoder> = new Map([
    [".heic", "heic"],
    [".heif", "heic"],
    [".tif", "tiff"],
    [".tiff", "tiff"],
]);

let magickHere: Promise<boolean> | undefined;

// Whether ImageMagick 7 runs here; asked once, as ffmpeg is (workspace-video.ts).
const magickPresent = (): Promise<boolean> => {
    magickHere ??= finishes(["magick", "-version"], PROBE_TIMEOUT_MS);
    return magickHere;
};

// ImageMagick reads the first page or primary image, turns it upright (libheif applies a HEIC's own rotation and the
// coder then calls it upright, so only a TIFF's orientation tag is left to -auto-orient), keeps an RGB colour profile and
// drops every other piece of metadata, and fits it inside the edge.
const byMagick =
    (coder: PictureCoder) =>
    async (target: string, output: string): Promise<boolean> => {
        // It reads meaning into a file name (a glob, a %d, a trailing [n]), so it opens the file through a link whose
        // name has none. Ends in .part so a sweep leaves it.
        const source = `${output}.source.part`;
        await symlink(target, source);
        try {
            return await finishes(
                [
                    "magick",
                    // Its pixel cache in memory, then mapped, then on disk, each bounded (the system's policy may bound
                    // them lower): a picture past them fails here rather than taking the machine's memory.
                    "-limit",
                    "memory",
                    "512MiB",
                    "-limit",
                    "map",
                    "1GiB",
                    "-limit",
                    "disk",
                    "2GiB",
                    `${coder}:${source}[0]`,
                    "-auto-orient",
                    "+profile",
                    "!icc,*",
                    "-resize",
                    `${PICTURE_EDGE}x${PICTURE_EDGE}>`,
                    "-quality",
                    String(PICTURE_QUALITY),
                    `webp:${output}`,
                ],
                PICTURE_TIMEOUT_MS,
            );
        } finally {
            // allow(silent-catch): a link left behind is only a name in the cache, pointing at the file it was made for
            await rm(source, { force: true }).catch(() => undefined);
        }
    };

// TIFF's signature in either byte order, classic and BigTIFF. sharp picks its reader from the bytes, so a file that
// isn't a TIFF never reaches it under a TIFF's name (an SVG renamed .tif would otherwise be drawn as one).
const TIFF_SIGNATURES: ReadonlySet<string> = new Set(["49492a00", "4d4d002a", "49492b00", "4d4d002b"]);

const isTiff = async (target: string): Promise<boolean> => {
    const file = await open(target);
    try {
        const head = Buffer.alloc(4);
        const { bytesRead } = await file.read(head, 0, head.length, 0);
        return bytesRead === head.length && TIFF_SIGNATURES.has(head.toString("hex"));
    } finally {
        await file.close();
    }
};

// sharp renders in the daemon's own memory and on libuv's threads, which every file read shares: one at a time.
let sharpTurn: Promise<unknown> = Promise.resolve();
const inSharpTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const turn = sharpTurn.then(work);
    // allow(silent-catch): the caller hears the failure through `turn`; the queue only waits for it to end
    sharpTurn = turn.catch(() => undefined);
    return turn;
};

// sharp reads a TIFF through its own libtiff: the first page, turned upright, refused past about 268 megapixels (its
// default input limit), and failing on a decode error rather than drawing what it got of a broken file.
const bySharp = async (target: string, output: string): Promise<boolean> => {
    if (!(await isTiff(target))) {
        return false;
    }
    await inSharpTurn(() =>
        sharp(target, { failOn: "error" })
            .rotate()
            .resize(PICTURE_EDGE, PICTURE_EDGE, { fit: "inside", withoutEnlargement: true })
            .webp({ quality: PICTURE_QUALITY })
            .timeout({ seconds: PICTURE_TIMEOUT_MS / 1000 })
            .toFile(output),
    );
    return true;
};

// Which tool made it is part of the encoding: a rendition sharp made is made again by ImageMagick once it is installed.
const pictureBy = (tool: string, make: Rendering["make"]): Rendering => ({
    encoding: `webp-q${PICTURE_QUALITY}-${PICTURE_EDGE}-${tool}-v1`,
    extension: "webp",
    type: "image/webp",
    make,
});

const HEIC_BY_MAGICK = pictureBy("magick", byMagick("heic"));
const TIFF_BY_MAGICK = pictureBy("magick", byMagick("tiff"));
const TIFF_BY_SHARP = pictureBy("sharp", bySharp);

const pictureRendering = async (coder: PictureCoder): Promise<Rendering | undefined> => {
    if (await magickPresent()) {
        return coder === "heic" ? HEIC_BY_MAGICK : TIFF_BY_MAGICK;
    }
    return coder === "tiff" ? TIFF_BY_SHARP : undefined;
};

// How `path` is rendered here, or undefined where it is nothing this renders or the tool it needs isn't here.
const renderingFor = async (path: string): Promise<Rendering | undefined> => {
    const coder = PICTURE_CODERS.get(extname(path).toLowerCase());
    if (coder !== undefined) {
        return pictureRendering(coder);
    }
    const rendering = isVideo(path) ? VIDEO : isAudio(path) ? AUDIO : undefined;
    return rendering !== undefined && (await videoToolsPresent()) ? rendering : undefined;
};

const cacheDir = (root: string): string => statePath(root, ".intentic/local/cache/", "playable");

// Renders in flight, keyed by their cache file: a player's first range requests all land on one render.
const inFlight = new SingleFlight<string, string | undefined>();

// Empties the cache once it holds more than it should, the thumbnails' rule (workspace-thumbnail.ts): a cache may forget.
// Finished renditions only: a video can take minutes to make, and another render's half-written file must survive it.
const sweep = async (dir: string): Promise<void> => {
    const held = (await readdir(dir).catch((): string[] => [])).filter((name) => !name.endsWith(".part"));
    if (held.length > MAX_CACHED) {
        // allow(silent-catch): a rendition that cannot be removed just stays until the next render tries again
        await Promise.all(held.map((name) => rm(join(dir, name), { force: true }).catch(() => undefined)));
    }
};

const render = async (target: string, file: string, rendering: Rendering): Promise<string | undefined> => {
    const dir = join(file, "..");
    await sweep(dir);
    await mkdir(dir, { recursive: true });
    // Written beside the final name, so a second reader never streams a half-made file, and moved into place whole.
    const partial = `${file}.${randomBytes(6).toString("hex")}.part`;
    // allow(silent-catch): a maker that throws (a link it could not make, a picture sharp refused) made no rendition
    if (!(await rendering.make(target, partial).catch(() => false))) {
        // allow(silent-catch): the scratch file may never have been written
        await rm(partial, { force: true }).catch(() => undefined);
        return undefined;
    }
    await rename(partial, file);
    return file;
};

export interface Playable {
    readonly path: string;
    readonly type: string;
}

/**
 * A rendition of `target` every browser plays or draws, made now if this version of the file has none yet: its path and
 * type, or "rendering" when it is still being made after `waitMs` (the render goes on, and asking again later finds it).
 * Undefined when it is no recording, video or picture this renders, the tool it needs isn't here, or that tool can't
 * read it.
 */
export const playableMedia = async (root: string, target: string, waitMs: number = READY_WAIT_MS): Promise<Playable | "rendering" | undefined> => {
    const rendering = await renderingFor(target);
    if (rendering === undefined) {
        return undefined;
    }
    // allow(silent-catch): a file gone since the route sized it is nothing to render, which undefined says
    const version = await stat(target).catch(() => undefined);
    if (version === undefined) {
        return undefined;
    }
    // Which file and which version of it: an edit moves size or mtime, so a rendition never outlives what it was made from.
    const key = createHash("sha256").update(`${target}\n${version.size}\n${Math.trunc(version.mtimeMs)}\n${rendering.encoding}`).digest("hex");
    const file = join(cacheDir(root), `${key}.${rendering.extension}`);
    // allow(silent-catch): no rendition made yet is what a miss here means
    if ((await stat(file).catch(() => undefined)) !== undefined) {
        return { path: file, type: rendering.type };
    }
    // allow(silent-catch): a render that could not be written is no rendition, which undefined says
    const made = inFlight.run(file, () => render(target, file, rendering)).catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<"rendering">((resolve) => {
        timer = setTimeout(() => resolve("rendering"), waitMs);
    });
    try {
        const answer = await Promise.race([made, waited]);
        return answer === "rendering" ? answer : answer === undefined ? undefined : { path: answer, type: rendering.type };
    } finally {
        clearTimeout(timer);
    }
};

export interface MediaSource {
    readonly path: string;
    readonly type: string;
    readonly size: number;
}

/**
 * What GET /workspace/media streams for `target`: the file itself, or with `playable` its rendition, or why neither: the
 * file is gone (404), a rendition was asked for and none can be made here (415), or it is still being made (503, with
 * the Retry-After the player asks again after).
 */
export const mediaSourceFor = async (
    root: string,
    target: string,
    playable: boolean,
    sizeOf: (file: string) => Promise<number | undefined>,
): Promise<MediaSource | { readonly error: string; readonly status: 404 | 415 | 503; readonly headers?: Readonly<Record<string, string>> }> => {
    const size = await sizeOf(target);
    if (size === undefined) {
        return { error: "not found", status: 404 };
    }
    if (!playable) {
        return { path: target, type: contentTypeForPath(target), size };
    }
    const rendition = await playableMedia(root, target);
    if (rendition === "rendering") {
        return { error: "a playable rendition of this file is still being made", status: 503, headers: { "Retry-After": "2", "Cache-Control": "no-store" } };
    }
    if (rendition === undefined) {
        return { error: "no playable rendition of this file can be made here", status: 415 };
    }
    return { ...rendition, size: (await stat(rendition.path)).size };
};
