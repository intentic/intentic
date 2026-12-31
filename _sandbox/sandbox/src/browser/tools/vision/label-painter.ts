import { sharp } from "../../../seams/picture-library.js";
import { GLYPH_HEIGHT, textCoverage, textUnits } from "../../../privacy/token-glyphs.js";
import type { Box, ScreenLabel } from "./screenshot-labels.js";

// The numbers of a numbered screenshot (annotated-screenshot.ts), painted onto its pixels: an outline round each
// element's visible part and a tag with its number in the privacy mask's own 5x7 lettering (token-glyphs.ts), so the
// picture looks the same on every sandbox and needs no system font. Neighbouring numbers take different colours, and a
// tag that would cover one already placed tries the box's other corners first.

type Rgb = readonly [number, number, number];

// Saturated enough to read on white and on dark pages, and far enough apart that two neighbours are told apart.
const PALETTE: readonly Rgb[] = [
    [220, 38, 38],
    [37, 99, 235],
    [22, 163, 74],
    [217, 119, 6],
    [147, 51, 234],
    [8, 145, 178],
    [219, 39, 119],
    [101, 84, 51],
];
const WHITE: Rgb = [255, 255, 255];

// Pixels per font unit: digits 8 px wide and 11 tall, legible to a model at the picture's own size.
const UNIT = 1.6;
const PAD = 2;
const OUTLINE = 2;
const OUTLINE_ALPHA = 0.85;

interface Raster {
    readonly pixels: Buffer;
    readonly width: number;
    readonly height: number;
    readonly channels: 3 | 4;
}

const paint = (raster: Raster, x: number, y: number, colour: Rgb, alpha: number): void => {
    if (x < 0 || y < 0 || x >= raster.width || y >= raster.height || alpha <= 0) {
        return;
    }
    const pixels = raster.pixels;
    const channels = raster.channels;
    const at = (y * raster.width + x) * channels;
    if (alpha >= 1) {
        pixels[at] = colour[0];
        pixels[at + 1] = colour[1];
        pixels[at + 2] = colour[2];
    } else {
        const inv = 1 - alpha;
        pixels[at] = Math.round((pixels[at] ?? 0) * inv + colour[0] * alpha);
        pixels[at + 1] = Math.round((pixels[at + 1] ?? 0) * inv + colour[1] * alpha);
        pixels[at + 2] = Math.round((pixels[at + 2] ?? 0) * inv + colour[2] * alpha);
    }
    if (channels === 4) {
        pixels[at + 3] = 255;
    }
};

const fill = (raster: Raster, box: Box, colour: Rgb, alpha: number): void => {
    if (alpha <= 0) {
        return;
    }
    const y0 = Math.max(0, Math.floor(box.y));
    const y1 = Math.min(raster.height, Math.ceil(box.y + box.height));
    const x0 = Math.max(0, Math.floor(box.x));
    const x1 = Math.min(raster.width, Math.ceil(box.x + box.width));
    if (x0 >= x1 || y0 >= y1) {
        return;
    }
    const pixels = raster.pixels;
    const channels = raster.channels;
    const stride = raster.width * channels;
    const [r, g, b] = colour;
    if (alpha >= 1) {
        for (let y = y0; y < y1; y += 1) {
            let at = y * stride + x0 * channels;
            for (let x = x0; x < x1; x += 1) {
                pixels[at] = r;
                pixels[at + 1] = g;
                pixels[at + 2] = b;
                if (channels === 4) {
                    pixels[at + 3] = 255;
                }
                at += channels;
            }
        }
        return;
    }
    const inv = 1 - alpha;
    const ra = r * alpha;
    const ga = g * alpha;
    const ba = b * alpha;
    for (let y = y0; y < y1; y += 1) {
        let at = y * stride + x0 * channels;
        for (let x = x0; x < x1; x += 1) {
            pixels[at] = Math.round((pixels[at] ?? 0) * inv + ra);
            pixels[at + 1] = Math.round((pixels[at + 1] ?? 0) * inv + ga);
            pixels[at + 2] = Math.round((pixels[at + 2] ?? 0) * inv + ba);
            if (channels === 4) {
                pixels[at + 3] = 255;
            }
            at += channels;
        }
    }
};

const outline = (raster: Raster, box: Box, colour: Rgb): void => {
    const { x, y, width, height } = box;
    const side = Math.min(OUTLINE, width / 2, height / 2);
    fill(raster, { x, y, width, height: side }, colour, OUTLINE_ALPHA);
    fill(raster, { x, y: y + height - side, width, height: side }, colour, OUTLINE_ALPHA);
    fill(raster, { x, y: y + side, width: side, height: height - 2 * side }, colour, OUTLINE_ALPHA);
    fill(raster, { x: x + width - side, y: y + side, width: side, height: height - 2 * side }, colour, OUTLINE_ALPHA);
};

const overlaps = (left: Box, right: Box): boolean =>
    left.x < right.x + right.width && right.x < left.x + left.width && left.y < right.y + right.height && right.y < left.y + left.height;

// Where a tag of `size` goes on `box`: above its top-left corner, inside it, above its top-right, inside that; the first
// that stays on the picture and covers no tag already placed, else the first that stays on the picture.
const tagPlace = (box: Box, size: { readonly width: number; readonly height: number }, raster: Raster, taken: readonly Box[]): Box => {
    const right = box.x + box.width - size.width;
    const corners = [
        { x: box.x, y: box.y - size.height },
        { x: box.x, y: box.y },
        { x: right, y: box.y - size.height },
        { x: right, y: box.y },
    ].map((corner) => ({
        x: Math.min(Math.max(0, corner.x), raster.width - size.width),
        y: corner.y < 0 ? box.y : Math.min(corner.y, raster.height - size.height),
        ...size,
    }));
    return corners.find((corner) => !taken.some((other) => overlaps(corner, other))) ?? corners[0] ?? { x: 0, y: 0, ...size };
};

/** `image` with each label's outline and number painted on, encoded as `type`. */
export const paintLabels = async (image: Buffer, labels: readonly Pick<ScreenLabel, "number" | "visible">[], type: "png" | "jpeg" | "webp"): Promise<Buffer> => {
    // One libvips decode: RGB/RGBA inputs paint in-place at their native channel count, avoiding separate metadata() + ensureAlpha() + removeAlpha().
    let decoded = await sharp(image).raw().toBuffer({ resolveWithObject: true });
    const hasAlpha = decoded.info.channels === 4 || decoded.info.channels === 2;
    if (decoded.info.channels !== 3 && decoded.info.channels !== 4) {
        decoded = await sharp(image).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    }
    const channels: 3 | 4 = decoded.info.channels === 4 ? 4 : 3;
    const raster: Raster = { pixels: decoded.data, width: decoded.info.width, height: decoded.info.height, channels };
    const colourOf = (number: number): Rgb => PALETTE[(number - 1) % PALETTE.length] ?? WHITE;
    for (const label of labels) {
        outline(raster, label.visible, colourOf(label.number));
    }
    const taken: Box[] = [];
    for (const label of labels) {
        const text = String(label.number);
        const size = { width: Math.ceil(textUnits(text) * UNIT) + 2 * PAD, height: Math.ceil(GLYPH_HEIGHT * UNIT) + 2 * PAD };
        const tag = tagPlace(label.visible, size, raster, taken);
        taken.push(tag);
        fill(raster, tag, colourOf(label.number), 1);
        textCoverage(text, { x: tag.x + PAD, y: tag.y + PAD }, UNIT, (x, y, coverage) => paint(raster, x, y, WHITE, coverage));
    }
    const raw = sharp(raster.pixels, { raw: { width: raster.width, height: raster.height, channels } });
    if (type === "jpeg") {
        return (channels === 4 ? raw.removeAlpha() : raw).jpeg({ quality: 90 }).toBuffer();
    }
    if (type === "webp") {
        return raw.webp().toBuffer();
    }
    return (!hasAlpha && channels === 4 ? raw.removeAlpha() : raw).png().toBuffer();
};
