// WHERE A REMOTE SCREEN SITS ON THE STAGE, in three ways a person picks between:
// - `fit`: all of it, as large as the stage allows, letterboxed; the computer is asked for a picture of the stage's own
//   size, so where it obliges the picture is drawn 1:1 on the stage's device pixels and text stays sharp, and of a
//   larger one while the view is magnified (`detailOf`).
// - `actual`: one picture pixel on one device pixel of this screen (1:1), scrolled where it is larger than the stage;
//   the computer is asked for its own full size.
// - `fill`: the stage covered edge to edge, the overflow cropped evenly, never stretched out of shape.
// Every edge lands on a whole device pixel, so a picture drawn 1:1 is never resampled by a fraction.

export type ScreenScale = `fit` | `actual` | `fill`;

interface Size {
    readonly width: number;
    readonly height: number;
}

/** The picture's box on the stage in CSS px; `left`/`top` may be negative (fill), and the stage scrolls when `actual` overflows. */
export interface PictureBox {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
}

// A length in CSS px put on whole device pixels.
const snap = (css: number, ratio: number): number => Math.round(css * ratio) / ratio;

/** Where a picture of `picture` pixels goes on a stage of `stage` CSS px at `ratio` device pixels per CSS px. */
export const placePicture = (scale: ScreenScale, picture: Size, stage: Size, ratio: number): PictureBox | undefined => {
    if (picture.width <= 0 || picture.height <= 0 || stage.width <= 0 || stage.height <= 0 || ratio <= 0) {
        return undefined;
    }
    // CSS px per picture pixel.
    const unit = scale === `actual` ? 1 / ratio : (scale === `fit` ? Math.min : Math.max)(stage.width / picture.width, stage.height / picture.height);
    // Within half a device pixel of 1:1 is 1:1: the picture made for this stage, rounded by the far end.
    const exact = Math.abs(unit * ratio - 1) * Math.max(picture.width, picture.height) < 1 ? 1 / ratio : unit;
    const width = snap(picture.width * exact, ratio);
    const height = snap(picture.height * exact, ratio);
    // An overflowing 1:1 picture starts at the stage's corner and scrolls; everything else is centred.
    const centre = (room: number, size: number): number => (scale === `actual` && size > room ? 0 : snap((room - size) / 2, ratio));
    return { left: centre(stage.width, width), top: centre(stage.height, height), width, height };
};

// Two shapes closer than this are one, rounding aside.
const SAME_SHAPE = 0.02;
// A view magnified by less than this is at rest: a pinch let go a hair short.
const AT_REST = 1.1;

/**
 * How many times the stage's own size a fitted picture is asked for while the view of it is magnified `zoom` times, so
 * what is magnified is the screen's text and not the picture's pixels: in doublings, since each new size starts the
 * encoder again, and never past the screen's own size. A picture in the stage's own shape stays at the stage's size: a
 * desktop with no monitor takes its size from the box asked, and would grow under the zoom instead of getting sharper.
 */
export const detailOf = (zoom: number, picture: Size | undefined, stage: Size, screen: Size | undefined, ratio: number): number => {
    if (zoom < AT_REST || picture === undefined || screen === undefined || ratio <= 0 || stage.width <= 0 || stage.height <= 0) {
        return 1;
    }
    const shape = picture.width / picture.height / (stage.width / stage.height);
    if (Math.abs(shape - 1) < SAME_SHAPE) {
        return 1;
    }
    const whole = Math.max(screen.width / (stage.width * ratio), screen.height / (stage.height * ratio));
    return Math.max(1, Math.min(2 ** Math.ceil(Math.log2(zoom)), whole));
};

/** The box the computer is asked to send, in CSS px at `ratio`: the stage (`detail` times over) to fit it, the whole screen otherwise. */
export const askedBox = (scale: ScreenScale, stage: Size, screen: Size | undefined, ratio: number, detail = 1): Size => {
    if (scale === `fit` || screen === undefined || ratio <= 0) {
        return { width: Math.floor(stage.width * detail), height: Math.floor(stage.height * detail) };
    }
    return { width: Math.floor(screen.width / ratio), height: Math.floor(screen.height / ratio) };
};
