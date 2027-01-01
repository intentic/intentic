import { nextTick } from "vue";
import { answeredSince, isAnsweredSince, isEmptySince, regionsOut } from "../components/feedback/regionsOut.js";

// WHEN THE SCREEN OPENED IS WHOLE (2027-01-01, the owner: the first visit to a screen flickered, where the second was one
// move). A screen seen before has its code, its answers, its pictures and its faces in hand, and is drawn in the frame it is
// opened. One opened for the first time gets them one after the other, and each landed on the glass as a change of its own:
// the page left, grey rows, half the page, more grey rows, the page. So the screen being left stands over the one
// opened (./stage.ts, and ./turn.ts as its picture) until all of that has happened under it, and the reader sees one change,
// as the second time.

// A frame that never comes (a window just put out of sight) keeps nobody waiting.
const FRAME_WAIT_MS = 100;
// A picture or a face that takes longer than this is worth less than the page it stands on.
const LOOKS_WAIT_MS = 150;
// A page that has nothing to show in place of what it waits for is waited for this many times as long: the screen being left
// is something to look at, and the rail or the index has said already where the press went.
const EMPTY_TIMES = 4;
// An answer may leave its region waiting for something else, with something to show by now: how long is left is asked again.
const LOOK_EVERY_MS = 50;

/** `work`, or `ms` later without it. What fails is its own to say: it is over all the same. */
export const within = (work: Promise<unknown>, ms: number): Promise<unknown> => {
    let late: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([work.catch(() => undefined), new Promise((resolve) => (late = setTimeout(resolve, ms)))]).finally(() => clearTimeout(late));
};

const aFrame = (): Promise<unknown> => within(new Promise((resolve) => requestAnimationFrame(resolve)), FRAME_WAIT_MS);

const isInView = (el: Element): boolean => {
    const { top, bottom, left, right, width } = el.getBoundingClientRect();
    return width > 0 && top < globalThis.innerHeight && bottom > 0 && left < globalThis.innerWidth && right > 0;
};
const imagesOut = (): readonly HTMLImageElement[] => [...document.images].filter((image) => !image.complete);

/** What was on its way on the screen being left, which the one opened is not waited on for. */
export interface Before {
    readonly regions: ReadonlySet<object>;
    readonly images: ReadonlySet<HTMLImageElement>;
}
export const screenNow = (): Before => ({ regions: regionsOut(), images: new Set(imagesOut()) });

const imagesSince = ({ images }: Before, view: Element | undefined): readonly HTMLImageElement[] =>
    imagesOut().filter((image) => !images.has(image) && (view?.contains(image) ?? true) && isInView(image));
const areFacesIn = (): boolean => (document.fonts as FontFaceSet | undefined)?.status !== `loading`;

/** Whether nothing of the screen opened since `before` is still on its way; of `view` alone, where only that is new. */
export const isScreenWhole = (before: Before, view?: Element): boolean =>
    isAnsweredSince(before.regions, view) && areFacesIn() && imagesSince(before, view).length === 0;

/** Settles once the screen opened since `before` (`view` of it) is whole and drawn, or after `ms`: then with whatever stands in for the rest. */
export const screenWhole = async (before: Before, ms: number, view?: Element): Promise<void> => {
    const since = performance.now();
    const left = (): number => since + (isEmptySince(before.regions, view) ? ms * EMPTY_TIMES : ms) - performance.now();
    do {
        await answeredSince(before.regions, Math.min(LOOK_EVERY_MS, Math.max(0, left())), view);
        // What an answer draws is there a frame later, and has asked for what it needs itself.
        await nextTick();
        await aFrame();
    } while (left() > 0 && !isAnsweredSince(before.regions, view));
    if (left() > 0 && !isScreenWhole(before, view)) {
        const looks = [document.fonts.ready, ...imagesSince(before, view).map((image) => image.decode().catch(() => undefined))];
        await within(Promise.all(looks), Math.min(LOOKS_WAIT_MS, left()));
        await aFrame();
    }
};

// An entrance, as against something timed that is to be seen through (a message that goes away by itself).
const ENTRANCE_MS = 600;
const pictured = (effect: AnimationEffect | null): boolean =>
    (effect as KeyframeEffect | null)?.pseudoElement?.startsWith(`::view-transition`) === true;

/** The browser's own animations of its pictures of the two screens, and whatever was put on them since. */
export const picturesPlaying = (): readonly Animation[] => (document.getAnimations?.() ?? []).filter(({ effect }) => pictured(effect));

/**
 * Puts at its end whatever the page has set moving since `since` to announce what it drew: under the picture of the screen
 * left nobody saw it start. Not what stands on both screens (`lives`), which is in sight all along.
 */
export const arrive = (since: number, lives: string): void => {
    for (const motion of document.getAnimations?.() ?? []) {
        const { effect, startTime, timeline } = motion;
        const isNew = timeline === document.timeline && Number(startTime ?? since) >= since;
        if (
            isNew &&
            !pictured(effect) &&
            Number(effect?.getComputedTiming().endTime) <= ENTRANCE_MS &&
            (effect as KeyframeEffect).target?.closest(lives) === null
        ) {
            motion.finish();
        }
    }
};

/** The same for `view`, all of which is new and was made out of sight (./stage.ts). */
export const settleIn = (view: Element): void => {
    for (const motion of view.getAnimations?.({ subtree: true }) ?? []) {
        if (Number(motion.effect?.getComputedTiming().endTime) <= ENTRANCE_MS) {
            motion.finish();
        }
    }
};
