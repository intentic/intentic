// THE LOGO CROPPER'S GEOMETRY (2026-12-03). A picture picked as a sandbox's logo often arrives with room around it: an
// icon exported on a transparent 1024px canvas, a screenshot with a white margin. Fitted whole into the square, the mark
// shrinks to half the tile and the rail shows mostly nothing. SandboxLogoCropDialog.vue lets the owner frame it first,
// and opens already framed on the picture's content, its empty margin trimmed (contentBounds).
//
// A view is where the square frame sits over the source: `scale` frame pixels per source pixel, and the source point
// (cx, cy) at the frame's centre. The frame may sit partly off the picture; whatever it covers there stays transparent,
// which is how a wide wordmark is fitted whole (the logo is drawn with no plate behind it, SandboxLogo.vue).

export type CropView = { scale: number; cx: number; cy: number };
export type Rect = { x: number; y: number; width: number; height: number };
export type Size = { width: number; height: number };
export type Point = { x: number; y: number };
type Pixels = { width: number; height: number; data: ArrayLike<number> };

/** The square framing `rect` whole and centred on it. */
export const fitRect = (rect: Rect, frame: number): CropView => ({
    scale: frame / Math.max(rect.width, rect.height, 1),
    cx: rect.x + rect.width / 2,
    cy: rect.y + rect.height / 2,
});

/** The whole picture inside the square, padded on its short side. */
export const wholeView = (size: Size, frame: number): CropView => fitRect({ x: 0, y: 0, ...size }, frame);

/** The square filled, the centre of the long side kept. */
export const fillView = (size: Size, frame: number): CropView => ({
    scale: frame / Math.max(1, Math.min(size.width, size.height)),
    cx: size.width / 2,
    cy: size.height / 2,
});

/**
 * How far the frame zooms: out until the whole picture is half the frame (room for a wordmark to breathe), in until
 * sixteen source pixels span it, or further where the picture is smaller than that and filling it needs more.
 */
export const zoomLimits = (size: Size, frame: number) => {
    const min = wholeView(size, frame).scale / 2;
    return { min, max: Math.max(frame / 16, fillView(size, frame).scale, min) };
};

/** The view kept in bounds: its zoom within the limits and its centre on the picture, so it can never be lost. */
export const clampView = (view: CropView, size: Size, frame: number): CropView => {
    const { min, max } = zoomLimits(size, frame);
    return {
        scale: Math.min(max, Math.max(min, view.scale)),
        cx: Math.min(size.width, Math.max(0, view.cx)),
        cy: Math.min(size.height, Math.max(0, view.cy)),
    };
};

/** Moves the picture by (dx, dy) frame pixels, as a drag does. */
export const panBy = (view: CropView, dx: number, dy: number): CropView => ({
    scale: view.scale,
    cx: view.cx - dx / view.scale,
    cy: view.cy - dy / view.scale,
});

/** Zooms to `scale` keeping the source point under (px, py), frame pixels from the frame's centre, where it is. */
export const zoomAt = (view: CropView, scale: number, px = 0, py = 0): CropView => ({
    scale,
    cx: view.cx + px / view.scale - px / scale,
    cy: view.cy + py / view.scale - py / scale,
});

/** Where the picture lies in a square box of `box` pixels showing the frame: the cropper's stage and every preview. */
export const placement = (view: CropView, size: Size, frame: number, box: number): Rect => {
    const k = (view.scale * box) / frame;
    return { x: box / 2 - view.cx * k, y: box / 2 - view.cy * k, width: size.width * k, height: size.height * k };
};

/**
 * The view with its centre pulled onto the nearest of `anchors` (source points: the mark's middle, the picture's) on
 * each axis where one lies within `reach` frame pixels, and which axes were pulled: what centres a drag by hand.
 */
export const snapView = (view: CropView, anchors: readonly Point[], reach: number) => {
    const pull = (at: number, along: (anchor: Point) => number): number | undefined => {
        let best: number | undefined;
        for (const anchor of anchors) {
            const to = along(anchor);
            if (Math.abs(at - to) * view.scale <= reach && (best === undefined || Math.abs(at - to) < Math.abs(at - best))) {
                best = to;
            }
        }
        return best;
    };
    const cx = pull(view.cx, (anchor) => anchor.x);
    const cy = pull(view.cy, (anchor) => anchor.y);
    const snapped: CropView = { scale: view.scale, cx: cx ?? view.cx, cy: cy ?? view.cy };
    return { view: snapped, x: cx !== undefined, y: cy !== undefined };
};

/** Two views the eye cannot tell apart: within a hundredth of a source pixel and of a percent of zoom. */
export const sameView = (a: CropView, b: CropView): boolean =>
    Math.abs(a.scale / b.scale - 1) < 1e-4 && Math.abs(a.cx - b.cx) < 0.01 && Math.abs(a.cy - b.cy) < 0.01;

// What counts as background. A corner this transparent is a transparent canvas; corners this close in colour are a
// solid one. The content threshold sits above the corner tolerance so JPEG ringing and antialiased edges near the
// background colour do not keep the margin.
const CLEAR_ALPHA = 24;
const CORNER_TOLERANCE = 24;
const CONTENT_DISTANCE = 40;

/**
 * The part of the picture that is not its background, in the pixels' own coordinates: what a transparent canvas or a
 * solid border of one colour surrounds. Undefined where there is no such background (a photo running to its edges), the
 * picture is all background, or nothing would be trimmed.
 */
export const contentBounds = (pixels: Pixels): Rect | undefined => {
    const { width, height, data } = pixels;
    if (width < 2 || height < 2) {
        return undefined;
    }
    const at = (x: number, y: number): [number, number, number, number] => {
        const i = (y * width + x) * 4;
        return [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0, data[i + 3] ?? 0];
    };
    const corners = [at(0, 0), at(width - 1, 0), at(0, height - 1), at(width - 1, height - 1)];
    let isContent: (x: number, y: number) => boolean;
    if (corners.every((corner) => corner[3] < CLEAR_ALPHA)) {
        isContent = (x, y) => (data[(y * width + x) * 4 + 3] ?? 0) >= CLEAR_ALPHA;
    } else {
        const background = [0, 1, 2, 3].map((c) => corners.reduce((sum, corner) => sum + (corner[c] ?? 0), 0) / 4);
        const distance = (pixel: readonly number[]): number => Math.max(...background.map((value, c) => Math.abs((pixel[c] ?? 0) - value)));
        if (corners.some((corner) => distance(corner) > CORNER_TOLERANCE)) {
            return undefined;
        }
        isContent = (x, y) => distance(at(x, y)) > CONTENT_DISTANCE;
    }
    let left = width;
    let right = -1;
    let top = height;
    let bottom = -1;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (isContent(x, y)) {
                left = Math.min(left, x);
                right = Math.max(right, x);
                top = Math.min(top, y);
                bottom = Math.max(bottom, y);
            }
        }
    }
    if (right < 0 || (left === 0 && top === 0 && right === width - 1 && bottom === height - 1)) {
        return undefined;
    }
    return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
};

// The saved logo's side, largest first: it is drawn at 48px at most, so 256 is crisp on a 3x screen, and the smaller
// sides are for an encoder (Safari's, which writes PNG for WebP) whose result would pass the platform's 150 KB cap.
const SIDES = [256, 192, 128] as const;
const MAX_CHARS = 140_000;
// Above this many source pixels per output pixel, the picture is shrunk in halving steps first: one bilinear draw from
// far larger skips most source pixels and shimmers.
const STEP = 2;

const canvasOf = (width: number, height: number) => {
    const canvas = document.createElement(`canvas`);
    canvas.width = Math.max(1, Math.round(width));
    canvas.height = Math.max(1, Math.round(height));
    const context = canvas.getContext(`2d`);
    if (context === null) {
        throw new Error(`no 2d canvas to draw the logo on`);
    }
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = `high`;
    return { canvas, context };
};

/**
 * How many times to halve the source before the last draw, so that draw shrinks by no more than STEP: none for a
 * picture drawn at half its size or larger, one more for each halving below that.
 */
export const halvingsFor = (scale: number): number => {
    let halvings = 0;
    while (scale * STEP ** (halvings + 1) < 1 && halvings < 16) {
        halvings++;
    }
    return halvings;
};

/** The source shrunk by halves until one more draw reaches `scale` output pixels per source pixel cleanly. */
const stepDown = (source: CanvasImageSource, size: Size, scale: number) => {
    let image: CanvasImageSource = source;
    let ratio = 1;
    for (let step = halvingsFor(scale); step > 0; step--) {
        const { canvas, context } = canvasOf((size.width * ratio) / STEP, (size.height * ratio) / STEP);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        image = canvas;
        ratio = canvas.width / size.width;
    }
    return { image, ratio };
};

/** Draws the frame's square at `side` pixels. */
const renderView = (source: CanvasImageSource, size: Size, view: CropView, frame: number, side: number): HTMLCanvasElement => {
    const where = placement(view, size, frame, side);
    const { image, ratio } = stepDown(source, size, where.width / size.width);
    const { canvas, context } = canvasOf(side, side);
    context.drawImage(image, 0, 0, size.width * ratio, size.height * ratio, where.x, where.y, where.width, where.height);
    return canvas;
};

/** The framed logo as a data URL the platform accepts: WebP where the browser writes it, at the largest side that fits. */
export const encodeView = (source: CanvasImageSource, size: Size, view: CropView, frame: number): string => {
    let last = ``;
    for (const side of SIDES) {
        last = renderView(source, size, view, frame, side).toDataURL(`image/webp`, 0.9);
        if (last.length <= MAX_CHARS) {
            return last;
        }
    }
    return last;
};

/** A picked file decoded for the cropper; its `url` is the caller's to revoke when the cropper closes. */
export type Picture = { url: string; image: HTMLImageElement; width: number; height: number };

/** Decodes a picked file, throwing where the browser cannot read it as an image. */
export const loadPicture = async (file: Blob): Promise<Picture> => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.src = url;
    try {
        await image.decode();
    } catch (cause) {
        URL.revokeObjectURL(url);
        throw cause;
    }
    if (image.naturalWidth === 0 || image.naturalHeight === 0) {
        URL.revokeObjectURL(url);
        throw new Error(`the picture has no size`);
    }
    return { url, image, width: image.naturalWidth, height: image.naturalHeight };
};

// The background is looked for in a copy at most this many pixels on its long side: a margin is never finer than that.
const SCAN_PX = 512;

/** contentBounds of a decoded picture, in its own pixels, rounded outwards so no edge of the mark is cut. */
export const trimmedRect = (picture: Picture): Rect | undefined => {
    const ratio = Math.min(1, SCAN_PX / Math.max(picture.width, picture.height));
    const { canvas, context } = canvasOf(picture.width * ratio, picture.height * ratio);
    context.drawImage(picture.image, 0, 0, canvas.width, canvas.height);
    const bounds = contentBounds(context.getImageData(0, 0, canvas.width, canvas.height));
    if (bounds === undefined) {
        return undefined;
    }
    const kx = picture.width / canvas.width;
    const ky = picture.height / canvas.height;
    const x = Math.max(0, Math.floor(bounds.x * kx));
    const y = Math.max(0, Math.floor(bounds.y * ky));
    return {
        x,
        y,
        width: Math.min(picture.width, Math.ceil((bounds.x + bounds.width) * kx)) - x,
        height: Math.min(picture.height, Math.ceil((bounds.y + bounds.height) * ky)) - y,
    };
};
