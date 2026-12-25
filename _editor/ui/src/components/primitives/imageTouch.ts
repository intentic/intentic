// How a picture behaves under a finger (ImageView.vue): the scale it rests at, and where a flick carries it.

interface Size {
    readonly w: number;
    readonly h: number;
}

// Shown whole, a picture this much narrower than its pane is a strip nobody can read.
const STRIP = 0.45;

/**
 * The scale a picture rests at: whole, never past its own size; but one so tall that whole it would be a strip (a screenshot
 * of a page) fills the width instead, read from its top like the page it shows.
 */
export const restingScale = (picture: Size, pane: Size): number => {
    const across = Math.min(1, pane.w / picture.w);
    const whole = Math.min(across, pane.h / picture.h);
    return picture.w * whole < pane.w * STRIP && picture.w * across > picture.w * whole * 2 ? across : whole;
};

// Only the last moments of a drag say how fast the finger left; one that stopped first throws nothing.
const RECENT_MS = 80;
const MIN_SPEED = 0.2;
// The time in which the throw loses most of its speed, the platform's own feel.
const DECAY_MS = 325;

/** Where the throw has carried the picture `elapsed` ms after the finger left; undefined when it left at rest. */
export const throwFrom = (
    trail: readonly { readonly x: number; readonly y: number; readonly at: number }[],
    now: number,
): ((elapsed: number) => { x: number; y: number; done: boolean }) | undefined => {
    const recent = trail.filter((point) => now - point.at <= RECENT_MS);
    const [first] = recent;
    const last = recent.at(-1);
    if (first === undefined || last === undefined || last.at === first.at) {
        return undefined;
    }
    const vx = (last.x - first.x) / (last.at - first.at);
    const vy = (last.y - first.y) / (last.at - first.at);
    if (Math.hypot(vx, vy) < MIN_SPEED) {
        return undefined;
    }
    return (elapsed) => {
        const carried = DECAY_MS * (1 - Math.exp(-elapsed / DECAY_MS));
        return { x: vx * carried, y: vy * carried, done: elapsed > DECAY_MS * 6 };
    };
};
