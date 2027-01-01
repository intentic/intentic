import { nextTick } from "vue";
import { type Before, isScreenWhole, screenNow, screenWhole, settleIn } from "./arrival.js";
import { lessMotion } from "./choice.js";
import type { Scene } from "./scene.js";
import { LEAVES, standStill, type Still } from "./still.js";
import { isByKey, isOpening } from "./turn.js";

// ONE VIEW GIVES WAY TO THE NEXT (2027-01-01, the owner: single frames of another view showed in the middle of a change, and
// the animations were to stand on the best ground there is). Every place that shows one of several things, a page, a section,
// a tab's body, is a stage (components/layout/Stage.vue), and everything about the change is said here:
//
//   - the view being left stays on the glass as the elements it already is (./still.ts). No picture is taken, so a press costs
//     no capture, nothing outside the stage is frozen or redrawn, and what stands round it goes on answering the pointer;
//   - the next is built and laid out behind it at once, and is seen when it is whole (./arrival.ts) or its time is up, with its
//     placeholders in place of the rest;
//   - then the one layer over it fades, which the compositor does by itself however busy the page is;
//   - another press in the meantime changes what is being made ready and nothing the reader sees: a view nobody has seen yet is
//     never shown on the way to another.
//
// Until then a page was changed by a view transition of the whole window (./turn.ts). That one is for what it alone can do,
// carry one thing from where it was to where it is going: it takes two pictures of the window first (100 ms of a press, in which
// nothing on it moves), its pictures lie over everything that could be pressed, and a second press had to tear them down, with
// the half-made page under them in full view until the next were taken: 23 frames of it.

// How long the view being left may stand for what the next still waits for. Most first answers are in by then, and up to half
// a second a screen that stays reads as one being opened.
export const HOLD_MS = 500;
// Two pages of words are not read through each other: over in a few frames.
const FADE: KeyframeAnimationOptions = { duration: 120, easing: `ease-out`, fill: `forwards` };
// Over whatever a page lifts inside itself, and the longer gone the higher.
const LAYERS = 1_000;

// What each one on the page shows.
const standing = new Set<() => string>();
/** Has a stage known by what it shows, for as long as it is there: until the returned call. */
export const standStage = (at: () => string): (() => void) => {
    standing.add(at);
    return () => void standing.delete(at);
};
/** Whether `at` stands on a stage, which then sees to what comes after it: nothing else need turn for that. */
export const isStaged = (at: unknown): boolean => [...standing].some((of) => of() === String(at));

let isCut = false;
/** Has the changes `change` makes shown in the frame they are made: the browser has drawn the way there itself. */
export const withoutStage = async (change: () => unknown): Promise<void> => {
    isCut = true;
    try {
        await change();
        await nextTick();
    } finally {
        isCut = false;
    }
};

const isTypedIn = (el: Element | null): boolean => el instanceof HTMLElement && (el.isContentEditable || el.matches(`input, textarea, select`));

export interface Stage {
    /** Before the render that changes the view: the scene the next one is drawn for. */
    readonly change: () => Scene;
    /** What is on it now, once it is drawn. */
    readonly drawn: (view: HTMLElement, scene: Scene) => void;
    /** The view being left, while it still stands where it stood. */
    readonly left: (view: Element) => void;
    /** Takes it over, `gone` being what removes it. */
    readonly goes: (view: Element, gone: () => void) => void;
    /** Once the next one is on the page. */
    readonly comes: (view: Element) => void;
    readonly end: () => void;
}

export const createStage = (box: () => HTMLElement | undefined, glass: () => HTMLElement | undefined, hold: () => number): Stage => {
    let scene: Scene = { isUnseen: false, seenAt: Number.NEGATIVE_INFINITY };
    let before: Before | undefined;
    let letGo: (() => void) | undefined;
    const scenes = new WeakMap<Element, Scene>();
    const stills = new Map<Element, Still & { gone?: () => void; motion?: Animation }>();
    let order = LAYERS;
    // Walked with the keyboard, the next one is waited for like any other, and not faded to.
    let isQuick = false;

    const seat = (): void => stills.forEach((still) => still.seat());
    // What is typed is to be seen as it is typed, in a view that took the keyboard as it was made.
    const onKey = (): void => {
        if (box()?.contains(document.activeElement) === true && isTypedIn(document.activeElement)) {
            letGo?.();
        }
    };
    // As tall as the view being left made it, and nothing of it seen past that: a longer one stood out under it, half made, and
    // moved whatever comes after the stage.
    let height = 0;
    const keep = (isKept: boolean): void => {
        Object.assign(
            box()?.style ?? {},
            isKept ? { height: `${height}px`, clipPath: `inset(-100vmax -100vmax 0 -100vmax)` } : { height: ``, clipPath: `` },
        );
    };
    // Scrolled behind the view being left, the next one would be found in the middle.
    const hush = (event: Event): void => event.preventDefault();

    const begin = (): void => {
        const stage = box();
        if (stage === undefined) {
            return;
        }
        // Its layers are ordered among themselves, and nothing of the page is for longer than that.
        stage.style.isolation = `isolate`;
        document.addEventListener(`scroll`, seat, { capture: true, passive: true });
        document.addEventListener(`keydown`, onKey, { capture: true, passive: true });
    };
    const over = (): void => {
        order = LAYERS;
        box()?.style.removeProperty(`isolation`);
        document.removeEventListener(`scroll`, seat, { capture: true });
        document.removeEventListener(`keydown`, onKey, { capture: true });
    };
    const shade = (isUp: boolean): void => {
        const pane = glass();
        if (pane === undefined || pane.hidden === !isUp) {
            return;
        }
        pane.hidden = !isUp;
        keep(isUp);
        pane[isUp ? `addEventListener` : `removeEventListener`](`wheel`, hush, { passive: false });
        pane[isUp ? `addEventListener` : `removeEventListener`](`touchmove`, hush, { passive: false });
    };

    const remove = (view: Element): void => {
        const still = stills.get(view);
        stills.delete(view);
        still?.gone?.();
        if (stills.size === 0) {
            over();
        }
    };
    const fade = (view: Element): void => {
        const still = stills.get(view);
        if (still === undefined || still.motion !== undefined) {
            return;
        }
        if (isQuick || lessMotion() || typeof view.animate !== `function`) {
            remove(view);
            return;
        }
        still.motion = view.animate([{ opacity: 1 }, { opacity: 0 }], FADE);
        still.motion.finished.then(
            () => remove(view),
            () => remove(view),
        );
    };

    const open = (view: Element, mine: Scene): void => {
        settleIn(view);
        mine.isUnseen = false;
        mine.seenAt = performance.now();
        letGo = undefined;
        shade(false);
        seat();
        stills.forEach((still) => still.cover());
        [...stills.keys()].forEach(fade);
    };
    const comes = async (view: Element): Promise<void> => {
        const mine = scene;
        if (!mine.isUnseen || before === undefined) {
            return;
        }
        // Its parts say what they wait for as they are mounted, and a page scrolled back to its top is by now.
        await nextTick();
        seat();
        const since = before;
        if (stills.size > 0 && !isScreenWhole(since, view)) {
            shade(true);
            await Promise.race([screenWhole(since, hold(), view), new Promise<void>((resolve) => (letGo = resolve))]);
        }
        // Another was asked for meanwhile, and this one is gone unseen.
        if (scene === mine && mine.isUnseen) {
            open(view, mine);
        }
    };

    return {
        change: () => {
            const stage = box();
            // allow(primitive-tiers): the kit cannot ask the web's onScreen, and in a tray's window this only holds what nobody sees
            const isShown = document.visibilityState === `visible`;
            const isOnGlass = stage !== undefined && isShown && (stage.checkVisibility?.({ visibilityProperty: true }) ?? true);
            // A view nobody has seen gives its place to the next, which is waited for from now, past what was out before the first press.
            if (!scene.isUnseen || before === undefined) {
                before = screenNow();
            }
            height = glass()?.hidden === false ? height : (stage?.getBoundingClientRect().height ?? 0);
            // Under a turn of the whole window it is the turn that holds what is seen (./turn.ts).
            scene = { isUnseen: isOnGlass && !isCut && !isOpening() && height > 0, seenAt: Number.NEGATIVE_INFINITY };
            isQuick = isByKey();
            stage?.toggleAttribute(LEAVES, scene.isUnseen);
            return scene;
        },
        drawn: (view, mine) => {
            scenes.set(view, mine);
        },
        left: (view) => {
            const stage = box();
            stage?.removeAttribute(LEAVES);
            if (!scene.isUnseen || scenes.get(view)?.isUnseen === true || stage === undefined || !(view instanceof HTMLElement)) {
                return;
            }
            const still = standStill(view, stage, (order -= 1));
            if (still === undefined) {
                return;
            }
            if (stills.size === 0) {
                begin();
            }
            stills.set(view, { ...still });
        },
        goes: (view, gone) => {
            const still = stills.get(view);
            if (still === undefined) {
                gone();
                return;
            }
            still.gone = gone;
        },
        comes: (view) => void comes(view),
        end: () => {
            stills.forEach(({ motion }) => motion?.cancel());
            stills.clear();
            letGo?.();
            shade(false);
            over();
        },
    };
};
