import { inject, type InjectionKey } from "vue";
import { isOpening as isTurnOpening, standsFor as turnStandsFor } from "./turn.js";

// WHETHER ANYBODY SEES THE SCREEN YET. One that is still being made ready stands out of sight, behind what the reader was
// looking at: on a stage (./stage.ts) behind the view being left, or under the picture a turn took of it (./turn.ts). What
// announces itself as it is drawn (a placeholder's fade, a cover's lift, a light coming up) is done with that by then.

/** One view's stay on its stage. */
export interface Scene {
    isUnseen: boolean;
    /** When it was first seen, on `performance.now()`'s clock. */
    seenAt: number;
}

export const SCENE: InjectionKey<Readonly<Scene>> = Symbol(`scene`);

// Placeholders a view opened onto are seen for this long at least, its fade in included: taken down in the middle of it, they
// were a flash of grey and nothing else.
const STANDS_MS = 260;

export interface Seen {
    /** Whether what asks is on a screen nobody has seen yet. */
    readonly isUnseen: () => boolean;
    /** How much longer a placeholder the screen was opened onto is to stand: not at all while nobody has seen it. */
    readonly standsFor: () => number;
}

/** For a component as it is set up: whether the screen it is drawn on has been seen. */
export const useSeen = (): Seen => {
    const scene = inject(SCENE, undefined);
    const isUnseen = (): boolean => isTurnOpening() || scene?.isUnseen === true;
    return {
        isUnseen,
        standsFor: () => (isUnseen() ? 0 : Math.max(0, turnStandsFor(), STANDS_MS - performance.now() + (scene?.seenAt ?? Number.NEGATIVE_INFINITY))),
    };
};
