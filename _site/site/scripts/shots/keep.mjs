// Writes a picture only when a reader could tell it from the one already there. Every version of a picture stays in the
// repository's history for good, and the app changes every day: a word here and a pixel there wait until together they
// show, since each night's picture is compared with the committed one, not with last night's.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import sharp from "sharp";

const QUALITY = 90;
// Compared at a third of a 2x picture's size, where the edges two machines smooth differently average out.
const SHRINK = 3;
// How far one channel of a pixel must move to be seen, and the share of such pixels that makes another picture: about one
// small button of a whole window.
const SEEN = 20;
const SHARE = 0.001;

/** What a target's extension asks for. PNG is only for upload forms, which take no WebP. */
const encode = (image, target) => {
    if (target.endsWith(".jpg")) {
        return sharp(image).jpeg({ quality: 88, mozjpeg: true });
    }
    // An `effort` would cut it down to 256 colours, and a sky needs more.
    return target.endsWith(".png") ? sharp(image).png({ compressionLevel: 9 }) : sharp(image).webp({ quality: QUALITY, effort: 6 });
};

const pixels = async (file, width, height) =>
    sharp(file).resize(width, height, { fit: "fill" }).flatten({ background: "#808080" }).raw().toBuffer();

/** The share of the picture a reader would see as changed, 0 to 1; 1 when the two are not even the same size. */
const changedShare = async (before, after) => {
    const [was, is] = await Promise.all([sharp(before).metadata(), sharp(after).metadata()]);
    if (was.width !== is.width || was.height !== is.height) {
        return 1;
    }
    const width = Math.round(is.width / SHRINK);
    const height = Math.round(is.height / SHRINK);
    const [a, b] = await Promise.all([pixels(before, width, height), pixels(after, width, height)]);
    let changed = 0;
    for (let at = 0; at < a.length; at += 3) {
        if (Math.max(Math.abs(a[at] - b[at]), Math.abs(a[at + 1] - b[at + 1]), Math.abs(a[at + 2] - b[at + 2])) > SEEN) {
            changed++;
        }
    }
    return changed / (width * height);
};

/** Encodes `image` for `target` by its extension and writes it unless what is there still shows the same, but for `share` of it. */
export const keep = async (image, target, { force = false, share = SHARE } = {}) => {
    const encoded = await encode(image, target).toBuffer();
    if (!force && existsSync(target) && (await changedShare(readFileSync(target), encoded)) < share) {
        return false;
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, encoded);
    return true;
};
