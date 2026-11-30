import sharp from "sharp";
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
}

const paint = (raster: Raster, x: number, y: number, colour: Rgb, alpha: number): void => {
    if (x < 0 || y < 0 || x >= raster.width || y >= raster.height || alpha <= 0) {
        return;
    }
    const at = (y * raster.width + x) * 4;
    colour.forEach((value, channel) => {
        raster.pixels[at + channel] = Math.round((raster.pixels[at + channel] ?? 0) * (1 - alpha) + value * alpha);
    });
    raster.pixels[at + 3] = 255;
};

const fill = (raster: Raster, box: Box, colour: Rgb, alpha: number): void => {
    for (let y = Math.floor(box.y); y < Math.ceil(box.y + box.height); y += 1) {
        for (let x = Math.floor(box.x); x < Math.ceil(box.x + box.width); x += 1) {
            paint(raster, x, y, colour, alpha);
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
    const { hasAlpha } = await sharp(image).metadata();
    const decoded = await sharp(image).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const raster: Raster = { pixels: decoded.data, width: decoded.info.width, height: decoded.info.height };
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
    const raw = sharp(raster.pixels, { raw: { width: raster.width, height: raster.height, channels: 4 } });
    if (type === "jpeg") {
        return raw.removeAlpha().jpeg({ quality: 90 }).toBuffer();
    }
    if (type === "webp") {
        return raw.webp().toBuffer();
    }
    return (hasAlpha ? raw : raw.removeAlpha()).png().toBuffer();
};
