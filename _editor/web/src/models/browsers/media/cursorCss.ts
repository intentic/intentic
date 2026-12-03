import type { MediaCursor } from "@intentic/sandbox-contract/browser-wire";

// The pointer's look over the picture, as castd reports it (`cursor`): a CSS keyword where the X cursor is a standard
// one, else the X cursor's own image, a PNG in the picture's pixels with its hotspot. The picture is drawn 1:1 in
// device pixels, so an image `scale` device pixels per CSS pixel is given as an image-set at that density: without it
// a DPR-2 screen shows every cursor twice its size. A hotspot is in CSS px then, as the browser reads it beside an
// image-set.
//
// A computer whose pointer is hidden (`none`, or an image with nothing to see in it: QEMU's blank cursor over a VM that
// paints its own pointer into the picture, an app hiding it while you type) would leave the person with no pointer of
// their own at all, only whatever the picture shows a round trip later. There this computer's pointer becomes a small
// dot instead (VNC viewers' "dot when no cursor"): where a press lands, at once, without hiding what the picture draws.

// A CSS cursor keyword: what castd may send, and nothing that could close the declaration or open a url().
const KEYWORD = /^[a-z-]{1,24}$/;
// Base64 as castd writes it; anything else in a url() could break out of it.
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

const keyword = (css: string | undefined, fallback: string): string => (css !== undefined && KEYWORD.test(css) ? css : fallback);

// The dot: dark with a light rim, readable on any background, its hotspot at its centre; a crosshair where a browser
// refuses the image.
const DOT_SVG = `<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'><circle cx='5' cy='5' r='3.25' fill='black' stroke='white' stroke-width='1.5'/></svg>`;
export const DOT_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(DOT_SVG)}") 5 5, crosshair`;

/** The computer says its pointer is hidden: `none`, with no image of its own. */
export const saysHidden = (cursor: MediaCursor | undefined): boolean => cursor?.css === `none` && (cursor.png === undefined || cursor.png === ``);

/**
 * The stage's CSS `cursor` for castd's cursor at `scale`; `imageSet` says whether this browser takes an image-set in a
 * cursor (CSS.supports), where a plain url() at the image's own size is the fallback.
 */
export const cursorCss = (cursor: MediaCursor | undefined, scale: number, imageSet: boolean): string => {
    if (cursor === undefined) {
        return `default`;
    }
    if (saysHidden(cursor)) {
        return DOT_CURSOR;
    }
    const png = cursor.png;
    // The keyword stands behind the image, for a browser that refuses the image (too large, a bad decode).
    const behind = keyword(cursor.css, `default`);
    if (png === undefined || png === `` || !BASE64.test(png)) {
        return behind;
    }
    const url = `url("data:image/png;base64,${png}")`;
    const density = imageSet && Number.isFinite(scale) && scale > 0 && scale !== 1 ? scale : 1;
    const hotX = Math.max(0, Math.round((cursor.hotX ?? 0) / density));
    const hotY = Math.max(0, Math.round((cursor.hotY ?? 0) / density));
    const image = density === 1 ? url : `image-set(${url} ${density}x)`;
    return `${image} ${hotX} ${hotY}, ${behind}`;
};

// Whether this browser takes an image-set in `cursor`; asked once, since it cannot change.
let imageSetCursor: boolean | undefined;
export const supportsImageSetCursor = (): boolean => {
    imageSetCursor ??= `CSS` in globalThis && CSS.supports(`cursor`, `image-set(url("data:,") 2x) 0 0, auto`);
    return imageSetCursor;
};

// An alpha this low reads as nothing on any background.
const SEEN_ALPHA = 16;

/** Whether straight RGBA pixels have nothing in them a person would see. */
export const nothingSeen = (rgba: ArrayLike<number>): boolean => {
    for (let at = 3; at < rgba.length; at += 4) {
        if ((rgba[at] ?? 0) >= SEEN_ALPHA) {
            return false;
        }
    }
    return true;
};

/**
 * Whether castd's cursor image (base64 PNG) has nothing to see in it, decoded asynchronously (a cursor changes seldom,
 * and it is small); false where this browser cannot decode one, so a cursor it cannot read stays as castd sent it.
 */
export const blankCursorImage = async (png: string): Promise<boolean> => {
    if (!BASE64.test(png) || !(`createImageBitmap` in globalThis) || !(`OffscreenCanvas` in globalThis)) {
        return false;
    }
    try {
        const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], { type: `image/png` }));
        const canvas = new OffscreenCanvas(Math.max(1, bitmap.width), Math.max(1, bitmap.height));
        const context = canvas.getContext(`2d`);
        if (context === null) {
            bitmap.close();
            return false;
        }
        context.drawImage(bitmap, 0, 0);
        bitmap.close();
        return nothingSeen(context.getImageData(0, 0, canvas.width, canvas.height).data);
    } catch {
        // allow(silent-catch): an image this browser cannot decode is no blank one; the cursor stays as castd sent it.
        return false;
    }
};
