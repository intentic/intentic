import type { Desktop, Look, Rect, Size } from "../types.js";
import { handsOf, watcherOf } from "./hands.js";
import { swayLayout, swayRunning } from "./sway.js";
import { isWayland } from "../screen.js";

/* THE SCREEN READ THROUGH THE HELPER THAT STAYS (hands.ts), on sway, whose socket says where its screens lie. A picture of
   a 4K monitor beside a plain one took grim 1.6 s to write as PNG on a laptop, and longer to read back and shrink here;
   the helper answers the picture as an agent is shown it, and hears of what is drawn instead of looking for it. */

const helped = (): boolean => isWayland() && swayRunning();

const whole = ({ width, height }: Size): Rect => ({ x: 0, y: 0, width, height });

export const quickLook = (command: readonly string[] | undefined): Required<Pick<Desktop, "look" | "watchChanges">> => ({
    look: async (region, fit) => {
        const hands = helped() ? handsOf(command) : undefined;
        if (hands === undefined || (await hands.unavailable()) !== undefined) {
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
        const watcher = helped() ? watcherOf(command) : undefined;
        if (watcher === undefined) {
            return undefined;
        }
        const { hands, giveBack } = watcher;
        const arm = async (): Promise<Rect> => {
            const layout = await swayLayout();
            const area = region ?? whole(layout);
            await hands.arm(layout.scale, area);
            return area;
        };
        try {
            let armed = await arm();
            let seen: Look | undefined;
            return {
                wait: async (patience, fit) => {
                    const { outcome, shown } = await hands.settled(patience, fit?.(armed));
                    seen = shown === undefined ? undefined : { area: armed, shown };
                    if (outcome === "settled") {
                        armed = await arm();
                    }
                    return outcome;
                },
                shown: () => seen,
                close: giveBack,
            };
        } catch {
            // as for a look: the slow way watches it
            giveBack();
            return undefined;
        }
    },
});
