import type { Rgb } from "./colour.js";

// HOW LIGHT A PICTURE IS WHERE WORDS STAND ON IT. Each is looked at once, made very small; one of another site's, which the
// page may show and not read, is fetched again by whoever can.

const SIDE = 12;
/** Pictures fetched again for one page. */
const MOST = 24;

export class Shades {
    private readonly small = new Map<string, Promise<Uint8ClampedArray | undefined>>();

    constructor(private readonly fetchPicture: (url: string) => Promise<Blob | undefined>) {}

    /** What `on`, a picture or an element with one laid on it, is behind `box`. */
    async shade(on: Element, box: DOMRect): Promise<Rgb | undefined> {
        const url = on instanceof HTMLImageElement ? on.currentSrc : /url\("([^"]+)"\)/.exec(getComputedStyle(on).backgroundImage)?.[1];
        const whole = on.getBoundingClientRect();
        if (url === undefined || url === `` || whole.width * whole.height === 0) {
            return undefined;
        }
        const known = this.small.get(url) ?? (this.small.size < MOST ? this.look(url) : undefined);
        if (known !== undefined) {
            this.small.set(url, known);
        }
        const pixels = await known;
        const across = (from: number, to: number, start: number, size: number): readonly [number, number] => {
            const cell = (at: number): number => Math.min(SIDE - 1, Math.max(0, Math.floor(((at - start) / size) * SIDE)));
            return [cell(from), cell(to)];
        };
        return pixels === undefined
            ? undefined
            : meanOf(pixels, across(box.left, box.right, whole.left, whole.width), across(box.top, box.bottom, whole.top, whole.height));
    }

    private async look(url: string): Promise<Uint8ClampedArray | undefined> {
        const blob = await this.fetchPicture(url);
        const pen = new OffscreenCanvas(SIDE, SIDE).getContext(`2d`);
        try {
            const picture =
                blob === undefined || pen === null
                    ? undefined
                    : await createImageBitmap(blob, { resizeWidth: SIDE, resizeHeight: SIDE, resizeQuality: `medium` });
            if (picture === undefined) {
                return undefined;
            }
            pen?.drawImage(picture, 0, 0);
            return pen?.getImageData(0, 0, SIDE, SIDE).data;
        } catch {
            // allow(silent-catch): a kind of picture that is only ever shown (SVG): words on it stay as they are.
            return undefined;
        }
    }
}

/** The mean colour of the cells from one to another, both counted in. Pure. */
export const meanOf = (pixels: Uint8ClampedArray, [left, right]: readonly [number, number], [top, bottom]: readonly [number, number]): Rgb => {
    const sums = [0, 0, 0, 0];
    let cells = 0;
    for (let y = top; y <= bottom; y += 1) {
        for (let x = left; x <= right; x += 1) {
            cells += 1;
            sums.forEach((sum, channel) => {
                sums[channel] = sum + (pixels[(y * SIDE + x) * 4 + channel] ?? 0) / 255;
            });
        }
    }
    const [r = 0, g = 0, b = 0, a = 0] = sums.map((sum) => sum / Math.max(1, cells));
    return { r, g, b, a };
};
