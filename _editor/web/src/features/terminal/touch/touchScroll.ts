import { lockAxis, velocityTracker } from "@intentic/ui/motion";

// A FINGER ON A TERMINAL. xterm 6 scrolls for a wheel and for its own scrollbar and hears no touch at all, so on a phone
// everything above the last screenful was out of reach (seen on a Galaxy S25, 2026-12-25). One finger drags the output,
// and a flick carries on and slows by itself; two pinch the text size. Kept free of xterm and the DOM: gestures come in
// as points, and what they mean goes out through the hooks (bindTouch.ts).

// How long a flick coasts, as the time in which its speed falls to 37%: what a phone's own lists feel like.
const COAST_MS = 325;
// Slower than this a release has stopped, and a coast this slow is over, px/ms.
const REST_SPEED = 0.05;

export interface TouchPoint {
    readonly pointerId: number;
    readonly clientX: number;
    readonly clientY: number;
    readonly timeStamp: number;
}

export interface TouchScrollHooks {
    // How far a finger moves for the output to move one row, px.
    readonly rowHeight: () => number;
    // Moves the output by whole rows, positive toward the newest; false once there is no further to go that way.
    readonly scroll: (rows: number, at: TouchPoint) => boolean;
    // Two fingers landed, then how far apart they are against where they landed: 2 is twice as far.
    readonly pinchStart: () => void;
    readonly pinch: (ratio: number) => void;
    // Runs on the next frame, handed its time; answers how to call it off.
    readonly frame: (run: (now: number) => void) => () => void;
}

export interface TouchScroll {
    readonly down: (point: TouchPoint) => void;
    readonly move: (point: TouchPoint) => void;
    readonly up: (point: TouchPoint) => void;
    // The browser took the finger away: nothing coasts.
    readonly cancel: (point: TouchPoint) => void;
    // Whether the finger now down stopped a coast, which makes it no tap.
    readonly caught: () => boolean;
    readonly stop: () => void;
}

export const touchScroll = (hooks: TouchScrollHooks): TouchScroll => {
    const points = new Map<number, TouchPoint>();
    const speed = velocityTracker();
    let mode: `none` | `pending` | `scroll` | `pinch` = `none`;
    let start: TouchPoint | undefined;
    let last: TouchPoint | undefined;
    let spread = 1;
    // Travel not yet a whole row.
    let carry = 0;
    let stopFrame: (() => void) | undefined;
    let caughtCoast = false;

    // `px` as the finger moves: down the screen shows what is older.
    const travel = (px: number, at: TouchPoint): boolean => {
        const height = hooks.rowHeight();
        if (height <= 0) {
            return false;
        }
        carry -= px;
        const rows = Math.trunc(carry / height);
        if (rows === 0) {
            return true;
        }
        carry -= rows * height;
        return hooks.scroll(rows, at);
    };

    const stop = (): void => {
        stopFrame?.();
        stopFrame = undefined;
    };

    const coast = (from: number, at: TouchPoint): void => {
        let velocity = from;
        let before: number | undefined;
        const step = (now: number): void => {
            const elapsed = before === undefined ? 0 : now - before;
            before = now;
            const slowed = velocity * Math.exp(-elapsed / COAST_MS);
            const moved = travel((velocity - slowed) * COAST_MS, at);
            velocity = slowed;
            stopFrame = moved && Math.abs(velocity) > REST_SPEED ? hooks.frame(step) : undefined;
        };
        stopFrame = hooks.frame(step);
    };

    const spreadNow = (): number => {
        const [one, two] = [...points.values()];
        return one === undefined || two === undefined ? 0 : Math.hypot(one.clientX - two.clientX, one.clientY - two.clientY);
    };

    const lift = (point: TouchPoint): boolean => {
        const held = points.delete(point.pointerId);
        if (points.size === 0) {
            mode = `none`;
        }
        return held;
    };

    return {
        down: (point) => {
            // A second finger keeps what the first one caught.
            caughtCoast = stopFrame !== undefined || (points.size > 0 && caughtCoast);
            stop();
            points.set(point.pointerId, point);
            if (points.size === 2) {
                mode = `pinch`;
                spread = Math.max(1, spreadNow());
                hooks.pinchStart();
                return;
            }
            if (points.size === 1) {
                mode = `pending`;
                start = last = point;
                carry = 0;
                speed.reset();
                speed.push(point.timeStamp, point.clientY);
            }
        },
        move: (point) => {
            if (!points.has(point.pointerId) || start === undefined || last === undefined) {
                return;
            }
            points.set(point.pointerId, point);
            if (mode === `pinch`) {
                if (points.size === 2) {
                    hooks.pinch(spreadNow() / spread);
                }
                return;
            }
            if (mode === `pending`) {
                const axis = lockAxis(point.clientX - start.clientX, point.clientY - start.clientY);
                if (axis === undefined) {
                    return;
                }
                // Sideways is nobody's here: the rows wrap, so there is nothing to the side.
                mode = axis === `y` ? `scroll` : `none`;
                // From here rather than from where it landed, or the output jumps by the slop.
                last = point;
            }
            if (mode === `scroll`) {
                speed.push(point.timeStamp, point.clientY);
                travel(point.clientY - last.clientY, point);
                last = point;
            }
        },
        up: (point) => {
            const scrolling = mode === `scroll`;
            const velocity = speed.velocity(point.timeStamp);
            if (lift(point) && scrolling && Math.abs(velocity) > REST_SPEED) {
                coast(velocity, point);
            }
        },
        cancel: (point) => void lift(point),
        caught: () => caughtCoast,
        stop,
    };
};
