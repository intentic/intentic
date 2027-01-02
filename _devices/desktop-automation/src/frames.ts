import { createHash, randomBytes } from "node:crypto";
import { downscale, downscaleRegion, decodePng, encodePng, type Pixels } from "./png.js";
import { fitSize, type ImageLimits, MODEL_IMAGE_LIMITS } from "@intentic/base/image-fit";
import { type Desktop, DesktopError, type Point, type Rect } from "./types.js";

/* What an agent is shown of a screen and how its answers find their way back. A screen is captured at its own
   resolution and shrunk to fit what a model reads whole: past those limits a model API shrinks the image itself,
   says nothing, and every coordinate read off it lands short of where it was aimed. Each image is a frame with an
   id; a point is read in the frame it was taken from and mapped back to desktop pixels here, so a zoomed-in
   region, a 4K monitor and a 1366×768 laptop all answer in the same terms. */

// The size a part of a screen is shown to a model at.
export const toFit = (size: { readonly width: number; readonly height: number }) => fitSize(size.width, size.height, MODEL_IMAGE_LIMITS);

// The limits and the fit, shared with the Chrome extension's captures (@intentic/base/image-fit).
export { fitSize, type ImageLimits, MODEL_IMAGE_LIMITS } from "@intentic/base/image-fit";

export interface Frame {
    readonly id: string;
    // What was captured, in desktop pixels.
    readonly region: Rect;
    // The image the agent was shown.
    readonly width: number;
    readonly height: number;
    // Of the image's pixels, so an identical screen is recognised whatever the encoder did.
    readonly digest: string;
}

// Desktop pixels per image pixel along each axis; 1 where nothing was shrunk.
const ratio = (frame: Frame) => ({ x: frame.region.width / frame.width, y: frame.region.height / frame.height });

// An image pixel to the desktop pixel at its centre.
export const toDesktop = (frame: Frame, at: Point): Point => {
    if (at.x < 0 || at.y < 0 || at.x >= frame.width || at.y >= frame.height) {
        throw new DesktopError(
            `(${at.x}, ${at.y}) is outside screenshot ${frame.id}, which is ${frame.width}×${frame.height}. Read the coordinates off the image.`,
        );
    }
    const { x, y } = ratio(frame);
    return { x: Math.floor(frame.region.x + (at.x + 0.5) * x), y: Math.floor(frame.region.y + (at.y + 0.5) * y) };
};

// A desktop rectangle as it falls in the image; parts outside the frame are left outside, not clipped.
export const toImage = (frame: Frame, rect: Rect): Rect => {
    const { x, y } = ratio(frame);
    const left = Math.round((rect.x - frame.region.x) / x);
    const top = Math.round((rect.y - frame.region.y) / y);
    return { x: left, y: top, width: Math.max(1, Math.round(rect.width / x)), height: Math.max(1, Math.round(rect.height / y)) };
};

// A rectangle given in a frame's image pixels, as desktop pixels: how a zoom names the part it wants.
export const regionOf = (frame: Frame, rect: Rect): Rect => {
    if (rect.width <= 0 || rect.height <= 0) {
        throw new DesktopError("A region needs a width and a height above zero.");
    }
    const { x, y } = ratio(frame);
    const left = Math.max(frame.region.x, frame.region.x + rect.x * x);
    const top = Math.max(frame.region.y, frame.region.y + rect.y * y);
    const right = Math.min(frame.region.x + frame.region.width, frame.region.x + (rect.x + rect.width) * x);
    const bottom = Math.min(frame.region.y + frame.region.height, frame.region.y + (rect.y + rect.height) * y);
    if (right <= left || bottom <= top) {
        throw new DesktopError(`That region is outside screenshot ${frame.id}, which is ${frame.width}×${frame.height}.`);
    }
    return { x: Math.floor(left), y: Math.floor(top), width: Math.ceil(right - left), height: Math.ceil(bottom - top) };
};

const sameRegion = (a: Rect, b: Rect): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

// How many frames are remembered: enough to name a stale one in a refusal, few enough to hold no images.
const REMEMBERED = 16;

// What changed in the newest frame since it was sent whole: where, in its own pixels, and the picture that was sent of it.
interface Patch {
    readonly part: Rect;
    readonly frame: Frame;
}

const inside = ({ x, y, width, height }: Rect, at: Point): boolean => at.x >= x && at.y >= y && at.x < x + width && at.y < y + height;

/* The frames one process has shown, newest last. Coordinates are only ever read in the newest: a point read off
   an older image describes a screen that may have moved since, and acting on it is how a click lands on whatever
   took that place. An action that changed a small part is answered with a picture of that part alone (`patch`), and then
   two are read: that one, and the newest whole one everywhere but where it changed. */
export class FrameLog {
    readonly #frames: Frame[] = [];
    // The newest frame's picture as it stands, which the next one is compared with.
    #pixels: Pixels | undefined;
    #patches: Patch[] = [];
    // Per process, so a frame id from before a restart cannot match one minted after it.
    readonly #tag = randomBytes(2).toString("hex");
    #counter = 0;
    #unchangedStreak = 0;

    latest(): Frame | undefined {
        return this.#frames.at(-1);
    }

    // The frame `at` (a point, or a part's corner) given against `id` is read in: the newest, refused when `id` names an
    // older one, or names none while two could be meant.
    resolve(id: string | undefined, at?: Point): Frame | undefined {
        const latest = this.latest();
        const patch = this.#patches.at(-1)?.frame;
        if (patch !== undefined && id === patch.id) {
            return patch;
        }
        // A place the small one is not large enough for can only have been read off the other.
        const either = patch !== undefined && id === undefined && (at === undefined || (at.x < patch.width && at.y < patch.height));
        if (either) {
            throw new DesktopError(
                `Two screenshots are current: ${patch.id}, of the part that changed last, and ${latest?.id ?? "?"}, of everything around it. Pass the id of the one you read this off as frame.`,
            );
        }
        if (id === undefined || id === latest?.id) {
            const over = at === undefined ? undefined : this.#patches.findLast(({ part }) => inside(part, at));
            if (over !== undefined) {
                throw new DesktopError(
                    `That place in screenshot ${latest?.id ?? "?"} has changed since. ${over.frame === patch ? `Read it off screenshot ${patch.id}, which shows what is there now.` : "Take a screenshot to see what is there now."}`,
                );
            }
            return latest;
        }
        const known = this.#frames.some((frame) => frame.id === id);
        throw new DesktopError(
            known
                ? `Screenshot ${id} is out of date: the screen was captured again since (${latest?.id ?? "?"}). Read the coordinates off the latest one.`
                : `There is no screenshot ${id} on this device${latest === undefined ? "" : `; the latest is ${latest.id}`}. Take a screenshot first.`,
        );
    }

    // Keeps a newly shown frame; an identical repeat of the newest keeps the newest instead and says so.
    record(region: Rect, width: number, height: number, digest: string, pixels?: Pixels) {
        const latest = this.latest();
        this.#pixels = pixels;
        if (latest !== undefined && latest.digest === digest && sameRegion(latest.region, region)) {
            this.#unchangedStreak++;
            return { frame: latest, unchanged: true };
        }
        this.#unchangedStreak = 0;
        this.#patches = [];
        const frame: Frame = { id: this.#mint(), region, width, height, digest };
        this.#frames.push(frame);
        this.#frames.splice(0, Math.max(0, this.#frames.length - REMEMBERED));
        return { frame, unchanged: false };
    }

    #mint(): string {
        this.#counter++;
        return `${this.#tag}-${this.#counter}`;
    }

    // The part of the newest frame's picture that is another in `picture`, with a little around it, in its pixels; undefined
    // where the whole of it is to be sent again: it is of something else, most of it changed, or so much did by now that
    // what the agent knows of it is a patchwork.
    changedPart({ area, shown }: Picture): Rect | undefined {
        const [latest, before] = [this.latest(), this.#pixels];
        if (latest === undefined || before === undefined || !sameRegion(latest.region, area) || before.width !== shown.width || before.height !== shown.height) {
            return undefined;
        }
        const part = differing(before, shown, Math.max(1, area.width / shown.width));
        const sum = (parts: readonly Rect[]): number => parts.reduce((all, { width, height }) => all + width * height, 0);
        const whole = shown.width * shown.height;
        const small = part !== undefined && sum([part]) <= whole * PART_MOST && sum([part, ...this.#patches.map((patch) => patch.part)]) <= whole * PARTS_MOST;
        return small && this.#patches.length < PATCHES_MOST ? part : undefined;
    }

    // The newest frame stands, and shows `picture` from now on: what changed in it is `part`, sent as `shown` of `region`.
    patch(picture: Picture, part: Rect, region: Rect, shown: Pixels) {
        const latest = this.latest();
        if (latest === undefined) {
            throw new DesktopError("There is no screenshot for this to be a part of.");
        }
        const frame: Frame = { id: this.#mint(), region, width: shown.width, height: shown.height, digest: "" };
        this.#frames[this.#frames.length - 1] = { ...latest, digest: picture.digest };
        this.#pixels = picture.shown;
        this.#patches.push({ part, frame });
        this.#unchangedStreak = 0;
        return { whole: latest, frame };
    }

    // How many captures in a row matched the newest frame.
    unchangedStreak(): number {
        return this.#unchangedStreak;
    }

    // An image was sent whole after all, so neither the streak nor a patch stands between the agent and the pixels.
    sent(): void {
        this.#unchangedStreak = 0;
        this.#patches = [];
    }
}

// The most of a picture that may have changed for that part to be sent alone, all such parts together, and how many.
const PART_MOST = 0.35;
const PARTS_MOST = 0.5;
const PATCHES_MOST = 4;
// What is sent around it, and the least it is: a lone word says little of where it is. In the screen's own pixels.
const AROUND = 16;
const PART_LEAST = { width: 240, height: 120 } as const;

// From `from` to `end` along one side, grown to `least` about its middle and kept on the picture.
const grown = (from: number, end: number, least: number, around: number, size: number): { readonly at: number; readonly size: number } => {
    const wide = Math.min(size, Math.max(end - from + 2 * around, least));
    const at = Math.min(Math.max(0, Math.round((from + end - wide) / 2)), size - wide);
    return { at, size: wide };
};

// The smallest part that holds every pixel two pictures of one size differ in, with what is sent around it. Each of their
// pixels is `shrunk` of the screen's on a side.
const differing = (a: Pixels, b: Pixels, shrunk = 1): Rect | undefined => {
    const stride = a.width * 3;
    const [one, other] = [Buffer.from(a.data.buffer, a.data.byteOffset, a.data.byteLength), Buffer.from(b.data.buffer, b.data.byteOffset, b.data.byteLength)];
    let [left, right, top, bottom] = [stride, 0, -1, 0];
    for (let y = 0; y < a.height; y++) {
        const [start, end] = [y * stride, (y + 1) * stride];
        if (one.compare(other, start, end, start, end) === 0) {
            continue;
        }
        top = top === -1 ? y : top;
        bottom = y + 1;
        // only what is outside of the part so far can make it wider
        for (let x = 0; x < left; x++) {
            if (one[start + x] !== other[start + x]) {
                left = x;
            }
        }
        for (let x = stride - 1; x >= right; x--) {
            if (one[start + x] !== other[start + x]) {
                right = x + 1;
            }
        }
    }
    if (top === -1) {
        return undefined;
    }
    const pixels = (real: number): number => Math.ceil(real / shrunk);
    const [wide, high, around] = [pixels(PART_LEAST.width), pixels(PART_LEAST.height), pixels(AROUND)];
    const across = grown(Math.floor(left / 3), Math.ceil(right / 3), wide, around, a.width);
    const down = grown(top, bottom, high, around, a.height);
    return { x: across.at, y: down.at, width: across.size, height: down.size };
};

export interface Shot {
    readonly frame: Frame;
    readonly png: Buffer;
    // The screen is pixel-for-pixel what the newest frame already showed.
    readonly unchanged: boolean;
}

// A picture as the model is shown it, before it is one of the frames: the part of the screen it is of, and the digest that
// tells two of them apart.
export interface Picture {
    readonly area: Rect;
    readonly shown: Pixels;
    readonly digest: string;
}

// Fast pixel equality fingerprint: Bun's native SIMD xxHash3 (two independent 64-bit seeds = 128 bits, ~0.25 ms for
// 1456×819 RGB vs ~13 ms for SHA-256) when running on Bun; SHA-1 on Node (~2.2x faster than SHA-256). Only compared
// within one process's FrameLog and settle loop, never persisted or used cryptographically.
interface BunHash {
    readonly hash?: { readonly xxHash3?: (data: Uint8Array, seed?: number | bigint) => bigint };
}
interface GlobalWithBun {
    readonly Bun?: BunHash;
}
const hasBunRuntime = (target: typeof globalThis): target is typeof globalThis & GlobalWithBun => "Bun" in target;
const runtimeGlobal: typeof globalThis = globalThis;
const bunXxHash3 = hasBunRuntime(runtimeGlobal) ? runtimeGlobal.Bun?.hash?.xxHash3 : undefined;
const SEED_B = 0x9e37_79b9_7f4a_7c15n;

export const pixelDigest = (data: Uint8Array): string =>
    bunXxHash3 !== undefined
        ? `${bunXxHash3(data, 0n).toString(16)}-${bunXxHash3(data, SEED_B).toString(16)}`
        : createHash("sha1").update(data).digest("hex");

export const pictureOf = (area: Rect, shown: Pixels): Picture => ({ area, shown, digest: pixelDigest(shown.data) });

// A capture of `region` (the whole desktop by default), cut and shrunk as the model is shown it. A desktop that reads its
// screen shrunk is asked for that; else raw-pixel capture where there is one, avoiding a PNG encode+decode cycle.
export const takePicture = async (desktop: Desktop, region: Rect | undefined, limits: ImageLimits = MODEL_IMAGE_LIMITS): Promise<Picture> => {
    // Check `in` before reading: unstubbed<Desktop> proxies return a throwing stub on any absent optional property.
    const looked = "look" in desktop && desktop.look !== undefined ? await desktop.look(region, (size) => fitSize(size.width, size.height, limits)) : undefined;
    if (looked !== undefined) {
        return pictureOf(looked.area, looked.shown);
    }
    const captured =
        "capturePixels" in desktop && desktop.capturePixels !== undefined
            ? await desktop.capturePixels(region)
            : decodePng(await desktop.capture(region));
    const area: Rect = region ?? { x: 0, y: 0, width: captured.width, height: captured.height };
    if (captured.width === area.width && captured.height === area.height) {
        const size = fitSize(captured.width, captured.height, limits);
        return pictureOf(area, downscale(captured, size.width, size.height));
    }
    // A backend that could not cut the region out itself hands back the whole screen: crop and shrink in one pass.
    const { width, height, shown } = downscaleRegion(captured, area, (size) => fitSize(size.width, size.height, limits));
    return pictureOf({ ...area, width, height }, shown);
};

// A frame before it is encoded: the pixels the agent will be shown, for a caller that draws on them first (marks.ts).
// The frame's digest is of the screen as captured, so a drawing never makes an unchanged screen read as changed.
export interface ShotPixels {
    readonly frame: Frame;
    readonly pixels: Pixels;
    readonly unchanged: boolean;
}

// Records a picture as the frame the agent is shown next.
export const keepPicture = (log: FrameLog, { area, shown, digest }: Picture): ShotPixels => {
    const { frame, unchanged } = log.record(area, shown.width, shown.height, digest, shown);
    return { frame, pixels: shown, unchanged };
};

// Captures `region` (the whole desktop by default), fits it to `limits`, and records it as a frame, unencoded.
export const shootPixels = async (desktop: Desktop, log: FrameLog, region?: Rect, limits: ImageLimits = MODEL_IMAGE_LIMITS): Promise<ShotPixels> =>
    keepPicture(log, await takePicture(desktop, region, limits));

// Captures `region` (the whole desktop by default), fits it to `limits`, and records it as a frame.
export const shoot = async (desktop: Desktop, log: FrameLog, region?: Rect, limits: ImageLimits = MODEL_IMAGE_LIMITS): Promise<Shot> => {
    const { frame, pixels, unchanged } = await shootPixels(desktop, log, region, limits);
    return { frame, png: encodePng(pixels), unchanged };
};

// The frame a point is read in when the agent has not been shown one yet: the whole desktop at the size a
// screenshot of it would have. Nothing is captured.
export const defaultFrame = async (desktop: Desktop, limits: ImageLimits = MODEL_IMAGE_LIMITS): Promise<Frame> => {
    const { width, height } = await desktop.frame();
    return { id: "", region: { x: 0, y: 0, width, height }, ...fitSize(width, height, limits), digest: "" };
};
