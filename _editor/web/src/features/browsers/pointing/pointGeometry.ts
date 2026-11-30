// WHERE A POINTED-AT THING IS, in the three spaces Point mode moves between: the page's CSS pixels (what the sandbox
// answers an element's box in), the picture's own pixels (what the live view's pointer coordinates are in, and what the
// sandbox is asked in), and the stage's CSS pixels (where the editor draws the box over the picture). The picture is the
// page's viewport, painted `object-contain` inside its element, so each step is one scale and one offset.

export interface Rect {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

export interface Size {
    readonly width: number;
    readonly height: number;
}

export interface Point {
    readonly x: number;
    readonly y: number;
}

// What getBoundingClientRect answers, as much of it as is read here.
export interface ClientBox {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
}

// A press that moved less than this, in screen px, is a click: a hand is never perfectly still.
const DRAG_PX = 5;

// Around an element, this much of the page goes into its still, in picture px, so the agent sees where it is; and a
// still is never smaller than this, so a tiny icon comes with what surrounds it.
export const CROP_MARGIN = 24;
export const CROP_MIN: Size = { width: 240, height: 140 };

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

// A rectangle in the page's CSS px onto the picture's pixels, by the viewport the page reported with it; undefined
// while either size is not known yet.
export const toPicture = (rect: Rect, viewport: Size, picture: Size): Rect | undefined => {
    if (viewport.width <= 0 || viewport.height <= 0 || picture.width <= 0 || picture.height <= 0) {
        return undefined;
    }
    const sx = picture.width / viewport.width;
    const sy = picture.height / viewport.height;
    return { x: rect.x * sx, y: rect.y * sy, width: rect.width * sx, height: rect.height * sy };
};

// And back: part of the picture in the page's CSS px, rounded, for the words the agent reads.
export const toPage = (rect: Rect, picture: Size, viewport: Size): Rect => {
    const sx = picture.width > 0 ? viewport.width / picture.width : 0;
    const sy = picture.height > 0 ? viewport.height / picture.height : 0;
    return { x: Math.round(rect.x * sx), y: Math.round(rect.y * sy), width: Math.round(rect.width * sx), height: Math.round(rect.height * sy) };
};

// The rectangle two corners span, whichever way the drag went.
export const spanOf = (from: Point, to: Point): Rect => ({
    x: Math.min(from.x, to.x),
    y: Math.min(from.y, to.y),
    width: Math.abs(to.x - from.x),
    height: Math.abs(to.y - from.y),
});

// Whether a press travelled far enough between down and now to be a drag rather than a click.
export const dragged = (from: { readonly clientX: number; readonly clientY: number }, to: { readonly clientX: number; readonly clientY: number }): boolean =>
    Math.hypot(to.clientX - from.clientX, to.clientY - from.clientY) >= DRAG_PX;

// How the picture is painted in its element: CSS px per picture px, and where its top-left corner is in the element,
// letterboxed the way `object-contain` does (viewportCoords.ts measures pointer events the same way).
const paintOf = (element: ClientBox, picture: Size): { readonly scale: number; readonly left: number; readonly top: number } | undefined => {
    const scale = Math.min(element.width / picture.width, element.height / picture.height);
    if (!Number.isFinite(scale) || scale <= 0) {
        return undefined;
    }
    return { scale, left: (element.width - picture.width * scale) / 2, top: (element.height - picture.height * scale) / 2 };
};

// A client point on the picture's pixels, unclamped: undefined off the picture (its letterbox, or past an edge), where
// there is nothing of the page to point at.
export const pictureAt = (client: { readonly clientX: number; readonly clientY: number }, element: ClientBox, picture: Size): Point | undefined => {
    const paint = paintOf(element, picture);
    if (paint === undefined) {
        return undefined;
    }
    const x = (client.clientX - element.left - paint.left) / paint.scale;
    const y = (client.clientY - element.top - paint.top) / paint.scale;
    return x < 0 || y < 0 || x > picture.width || y > picture.height ? undefined : { x, y };
};

// The same point held to the picture's edges, for the far corner of a drag that left it.
export const pictureNear = (client: { readonly clientX: number; readonly clientY: number }, element: ClientBox, picture: Size): Point | undefined => {
    const paint = paintOf(element, picture);
    if (paint === undefined) {
        return undefined;
    }
    return {
        x: clamp((client.clientX - element.left - paint.left) / paint.scale, 0, picture.width),
        y: clamp((client.clientY - element.top - paint.top) / paint.scale, 0, picture.height),
    };
};

// Part of the picture where the stage draws it: CSS px from the stage's top-left, for a box laid over the picture.
export const onStage = (rect: Rect, element: ClientBox, stage: ClientBox, picture: Size): Rect | undefined => {
    const paint = paintOf(element, picture);
    if (paint === undefined) {
        return undefined;
    }
    return {
        x: element.left - stage.left + paint.left + rect.x * paint.scale,
        y: element.top - stage.top + paint.top + rect.y * paint.scale,
        width: rect.width * paint.scale,
        height: rect.height * paint.scale,
    };
};

// The part of the picture an element's still covers: the element with CROP_MARGIN around it, grown about its middle to
// at least CROP_MIN, and slid back inside the picture rather than cut where it runs over an edge.
export const cropAround = (box: Rect, picture: Size): Rect => {
    const width = Math.min(picture.width, Math.max(CROP_MIN.width, box.width + 2 * CROP_MARGIN));
    const height = Math.min(picture.height, Math.max(CROP_MIN.height, box.height + 2 * CROP_MARGIN));
    const x = clamp(box.x + box.width / 2 - width / 2, 0, picture.width - width);
    const y = clamp(box.y + box.height / 2 - height / 2, 0, picture.height - height);
    return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) };
};

// A box in the picture as it falls inside a still of `crop`, in the still's own pixels (`image`): where its outline is
// drawn on the image the agent gets.
export const withinStill = (box: Rect, crop: Rect, image: Size): Rect => {
    const sx = crop.width > 0 ? image.width / crop.width : 1;
    const sy = crop.height > 0 ? image.height / crop.height : 1;
    return { x: (box.x - crop.x) * sx, y: (box.y - crop.y) * sy, width: box.width * sx, height: box.height * sy };
};
