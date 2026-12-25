import { lessMotion } from "@intentic/ui/motion";

// Pinching the picture on a phone or tablet magnifies it HERE, as a CSS transform of the picture's box, and leaves the
// remote page as it is: what a person does to read small text, never a change of the page's layout. Pointer input
// needs nothing of this module, since it measures the picture's on-screen box (viewportCoords.ts), which the transform
// already moved and scaled. A picture larger than the stage it shows on is kept covering it, as an image viewer keeps a
// photo under the fingers, and one that fits an axis stays where it lies on it. That is also what moves a picture at its
// own size past an on-screen keyboard: the stage gets shorter, the picture does not.

// At most this many times its resting size; past it a picture pixel is a blur, not a detail.
const MAX_ZOOM = 5;
// What a double tap magnifies to: a desktop's text at about the size it has on a desktop, on a phone held upright.
export const TAP_ZOOM = 2.5;
// A picture under this much longer than the stage is the stage's size, rounded.
const ROUNDING_PX = 1;

export interface ZoomState {
    readonly scale: number;
    readonly x: number;
    readonly y: number;
}

const REST: ZoomState = { scale: 1, x: 0, y: 0 };

// A box in client pixels.
export interface ZoomBox {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
}

export interface ZoomFrame {
    // The box the transform is on and the picture in it, as they would be laid out at rest.
    readonly box: ZoomBox;
    readonly picture: ZoomBox;
    // The stage: what of them is on screen.
    readonly stage: ZoomBox;
}

export interface ViewZoom {
    // Where everything lies now, measured at the start of a gesture and when the stage changes; a view that no longer
    // fits it is moved until it does.
    readonly lay: (frame: ZoomFrame) => void;
    readonly begin: (x: number, y: number, spread: number) => void;
    // The fingers' centroid and spread now: the point under them at `begin` stays under them.
    readonly pinch: (x: number, y: number, spread: number) => void;
    // Moves the view by this many client pixels, and answers what it could not move (at an edge), which the caller
    // scrolls the page by instead.
    readonly pan: (dx: number, dy: number) => readonly [number, number];
    // A double tap: in on that point, or back to rest.
    readonly toggle: (x: number, y: number) => void;
    // Moves the view until this point of it is on the stage, away from its edges.
    readonly show: (x: number, y: number) => void;
    readonly reset: () => void;
    readonly state: () => ZoomState;
}

const clamp = (value: number, one: number, other: number): number => Math.min(Math.max(one, other), Math.max(Math.min(one, other), value));

// Where an axis' offset ends up: the picture covers the stage where it is longer than it, and lies where it did where
// it is not. `at` and `size` are the picture's on the box, `from` and `room` the stage's.
const settled = (offset: number, scale: number, at: number, size: number, from: number, room: number): number => {
    const start = from - scale * at;
    const end = from + room - scale * (at + size);
    const wanted = size * scale > room + ROUNDING_PX ? offset : (1 - scale) * (at + size / 2);
    // `+ 0` turns a -0 into 0.
    return clamp(wanted, start, end) + 0;
};

const moveOf = (state: ZoomState): string => `translate(${state.x}px, ${state.y}px) scale(${state.scale})`;

/** The CSS a zoom state draws with; undefined at rest, so the picture keeps no transform it does not need. */
export const zoomStyle = (state: ZoomState): { transform: string; transformOrigin: string } | undefined =>
    state.scale === 1 && state.x === 0 && state.y === 0 ? undefined : { transform: moveOf(state), transformOrigin: `0 0` };

/** A box's resting layout from its transformed one, given the zoom drawing it now and the zoomed box's own place. */
const restingIn = (rect: ZoomBox, zoomed: ZoomBox, rest: { readonly left: number; readonly top: number }, state: ZoomState): ZoomBox => ({
    left: rest.left + (rect.left - zoomed.left) / state.scale,
    top: rest.top + (rect.top - zoomed.top) / state.scale,
    width: rect.width / state.scale,
    height: rect.height / state.scale,
});

/** Where everything lies at rest, from where it is on screen now (`zoomed` being the box the transform is on). */
export const zoomFrame = (zoomed: ZoomBox, picture: ZoomBox, stage: ZoomBox, state: ZoomState): ZoomFrame => {
    const rest = { left: zoomed.left - state.x, top: zoomed.top - state.y };
    return { box: restingIn(zoomed, zoomed, rest, state), picture: restingIn(picture, zoomed, rest, state), stage };
};

const NOWHERE: ZoomBox = { left: 0, top: 0, width: 0, height: 0 };

/** `onChange` is handed each new state, and whether the view is to glide there rather than follow a finger. */
export const viewZoom = (onChange: (state: ZoomState, glide: boolean) => void): ViewZoom => {
    let state = REST;
    let frame: ZoomFrame = { box: NOWHERE, picture: NOWHERE, stage: NOWHERE };
    let from = { ...REST, x0: 0, y0: 0, spread: 1 };

    const set = (wanted: number, x: number, y: number, glide = false): void => {
        const { box, picture, stage } = frame;
        const scale = Math.min(MAX_ZOOM, Math.max(1, wanted));
        const next = {
            scale,
            x: settled(x, scale, picture.left - box.left, picture.width, stage.left - box.left, stage.width),
            y: settled(y, scale, picture.top - box.top, picture.height, stage.top - box.top, stage.height),
        };
        if (next.scale !== state.scale || next.x !== state.x || next.y !== state.y) {
            state = next;
            onChange(state, glide && !lessMotion());
        }
    };

    // Magnified to `scale` with the point of the resting box that was at `anchor` when the view was `was` drawn at (x, y).
    const about = (scale: number, was: ZoomState, anchor: { readonly x: number; readonly y: number }, x: number, y: number, glide = false): void => {
        const { box } = frame;
        const restX = (anchor.x - box.left - was.x) / was.scale;
        const restY = (anchor.y - box.top - was.y) / was.scale;
        set(scale, x - box.left - scale * restX, y - box.top - scale * restY, glide);
    };

    return {
        lay: (next) => {
            frame = next;
            set(state.scale, state.x, state.y);
        },
        begin: (x, y, spread) => {
            from = { ...state, x0: x, y0: y, spread: Math.max(1, spread) };
        },
        pinch: (x, y, spread) => {
            const scale = Math.min(MAX_ZOOM, Math.max(1, (from.scale * Math.max(1, spread)) / from.spread));
            about(scale, from, { x: from.x0, y: from.y0 }, x, y);
        },
        pan: (dx, dy) => {
            const before = state;
            set(state.scale, state.x + dx, state.y + dy);
            return [dx - (state.x - before.x), dy - (state.y - before.y)];
        },
        toggle: (x, y) => {
            if (state.scale > 1) {
                set(1, 0, 0, true);
            } else {
                about(TAP_ZOOM, state, { x, y }, x, y, true);
            }
        },
        show: (x, y) => {
            const { stage } = frame;
            // Clear of an edge by a line or two of text; a stage too short for that keeps the point in its middle.
            const margin = (room: number): number => Math.min(48, room / 2);
            const moved = (at: number, start: number, room: number): number => clamp(at, start + margin(room), start + room - margin(room)) - at;
            set(state.scale, state.x + moved(x, stage.left, stage.width), state.y + moved(y, stage.top, stage.height), true);
        },
        reset: () => {
            if (state !== REST) {
                state = REST;
                onChange(state, false);
            }
        },
        state: () => state,
    };
};
