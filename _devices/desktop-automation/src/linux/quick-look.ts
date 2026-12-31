import type { Desktop, Rect, Size } from "../types.js";
import { type Hands, handsOf } from "./hands.js";
import { swayLayout, swayRunning } from "./sway.js";
import { isWayland } from "../screen.js";

/* THE SCREEN READ THROUGH THE HELPER THAT STAYS (hands.ts), on sway, whose socket says where its screens lie. A picture of
   a 4K monitor beside a plain one took grim 1.6 s to write as PNG on a laptop, and longer to read back and shrink here;
   the helper answers the picture as an agent is shown it, and hears of what is drawn instead of looking for it. */

// How long a screen that shows nothing new is waited on: a click a program answers is drawn within a frame or two. One that
// never holds still (a video playing beside it) is not waited out.
const NONE_MS = 700;
const MOVING_MS = 300;

const running = async (command: readonly string[] | undefined): Promise<Hands | undefined> => {
    if (!isWayland() || !swayRunning()) {
        return undefined;
    }
    const hands = handsOf(command);
    return (await hands?.unavailable()) === undefined ? hands : undefined;
};

const whole = ({ width, height }: Size): Rect => ({ x: 0, y: 0, width, height });

export const quickLook = (command: readonly string[] | undefined): Required<Pick<Desktop, "look" | "watchChanges">> => ({
    look: async (region, fit) => {
        const hands = await running(command);
        if (hands === undefined) {
            return undefined;
        }
        try {
            const layout = await swayLayout();
            const area = region ?? whole(layout);
            return { area, shown: await hands.look(layout.scale, area, fit(area)) };
        } catch {
            // a screen that came or went meanwhile, or a helper that ended: the slow way reads it, and says what is wrong where it cannot
            return undefined;
        }
    },
    watchChanges: async (region) => {
        const hands = await running(command);
        if (hands === undefined) {
            return undefined;
        }
        const arm = async (): Promise<void> => {
            const layout = await swayLayout();
            await hands.arm(layout.scale, region ?? whole(layout));
        };
        try {
            await arm();
            return {
                wait: async (maxMs, quietMs) => {
                    const outcome = await hands.settled({ quietMs, noneMs: Math.min(NONE_MS, maxMs), movingMs: Math.min(MOVING_MS, maxMs) });
                    if (outcome === "settled") {
                        await arm();
                    }
                    return outcome;
                },
                // The helper hears of one part of the screen at a time, and the next to ask takes this one's place.
                close: () => undefined,
            };
        } catch {
            // as for a look: the slow way watches it
            return undefined;
        }
    },
});
