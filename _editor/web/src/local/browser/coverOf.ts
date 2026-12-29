import { onBeforeUnmount, onMounted, type Ref, shallowRef, type ShallowRef } from "vue";
import type { LocalBrowserCut } from "../../app/environments/localHost";
import { isRushed, KEEPS_SIZE, type Leaving, stays } from "./leaving";

// WHAT OF THIS PAGE'S LIES OVER THE WEB PAGE, and where. A tab's page is a webview of its own laid over this one, so a menu,
// a card or the address bar's list drawn there would be under it: the app cuts the web page out along each of them, and
// what is under it shows. Every such surface is either a child of the body (the kit teleports each one there) or marked
// `data-over-page` where it is drawn in place, so those two are all there is to look at.

export interface Box {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
}

export interface Covers {
    readonly cuts: readonly LocalBrowserCut[];
    /** What is drawn in each. */
    readonly surfaces: readonly Element[];
    /** A dialog's shade lies over all of it: there is no web page left to see, only what it looked like. */
    readonly whole: boolean;
}

const NOTHING: Covers = { cuts: [], surfaces: [], whole: false };

export const overlaps = (one: Box, other: Box): boolean =>
    one.left < other.right && other.left < one.right && one.top < other.bottom && other.top < one.bottom;

const within = (inner: Box, outer: Box): boolean =>
    inner.left >= outer.left && inner.right <= outer.right && inner.top >= outer.top && inner.bottom <= outer.bottom;

const drawn = (element: Element): boolean => {
    const { width, height } = element.getBoundingClientRect();
    return width > 0 && height > 0 && getComputedStyle(element).visibility !== `hidden`;
};

const TOOLTIP = `.ui-tooltip, [role="tooltip"]`;
/** Whether `surface` only says a word of what is under the pointer. */
export const isHint = (surface: Element): boolean => surface.matches(TOOLTIP);

// A lane that lets presses through (the notifications') is only as big as what stands in it; a tooltip does too, and is itself.
const surfacesOf = (element: Element): readonly Element[] =>
    getComputedStyle(element).pointerEvents === `none` && !isHint(element) ? [...element.children].flatMap(surfacesOf) : [element];

// A list opened out of a menu's row is drawn beside the menu it belongs to, past its edges.
const NESTED = `ul, [role="menu"], [role="listbox"]`;
const nestedIn = (surface: Element): readonly Element[] => {
    const own = surface.getBoundingClientRect();
    return [...surface.querySelectorAll(NESTED)].filter((list) => drawn(list) && !within(list.getBoundingClientRect(), own));
};

export const coversOf = (page: Document): readonly Element[] =>
    [...page.body.children]
        .filter((child) => child.id !== `app`)
        .flatMap(surfacesOf)
        .concat([...page.querySelectorAll(`[data-over-page]`)])
        .filter(drawn)
        .flatMap((surface) => [surface, ...nestedIn(surface)])
        .filter(stays);

// The kit rounds the plate that fills an anchor, not the anchor: a hole as square as that shows this page at each corner.
const roundOf = (surface: Element): number => {
    const round = Number.parseFloat(getComputedStyle(surface).borderTopLeftRadius);
    if (round > 0) {
        return round;
    }
    const own = surface.getBoundingClientRect();
    const plate = [...surface.children].find((child) => within(own, child.getBoundingClientRect()));
    return plate === undefined ? 0 : roundOf(plate);
};

// The rest is a strip along the edges: a shade drawn a little inside its window is one all the same.
const MOST = 0.92;

export const coversOver = (stage: Box, surfaces: readonly Element[]): Covers => {
    const over = surfaces.map((surface) => ({ surface, box: surface.getBoundingClientRect() })).filter(({ box }) => overlaps(box, stage));
    if (over.length === 0) {
        return NOTHING;
    }
    const shared = (box: Box): number =>
        ((Math.min(box.right, stage.right) - Math.max(box.left, stage.left)) * (Math.min(box.bottom, stage.bottom) - Math.max(box.top, stage.top))) /
        ((stage.right - stage.left) * (stage.bottom - stage.top));
    return {
        whole: over.some(({ box }) => shared(box) > MOST),
        surfaces: over.map(({ surface }) => surface),
        cuts: over.map(({ surface, box }) => ({ x: box.x, y: box.y, width: box.width, height: box.height, round: roundOf(surface) })),
    };
};

const same = (one: Covers, other: Covers): boolean =>
    one.whole === other.whole &&
    one.surfaces.length === other.surfaces.length &&
    one.surfaces.every((surface, at) => surface === other.surfaces[at]) &&
    JSON.stringify(one.cuts) === JSON.stringify(other.cuts);

// How long a surface may still move after it came or changed: the kit's longest way in.
const MOVES_MS = 320;

/** `leaving` keeps what goes, and what comes is not let fade, where the web page is cut out under both. */
export const useCovers = (stage: Readonly<ShallowRef<HTMLElement | null>>, leaving: Leaving | undefined): Readonly<Ref<Covers>> => {
    const covers = shallowRef(NOTHING);
    let frame = 0;
    let until = 0;
    const measured = (): Covers => {
        const own = stage.value?.getBoundingClientRect();
        if (own === undefined) {
            return NOTHING;
        }
        const surfaces = coversOf(document);
        const now = coversOver(own, surfaces);
        const rushed =
            now.whole || leaving === undefined
                ? []
                : now.surfaces.filter((surface) => isRushed(surface, { subtree: !covers.value.surfaces.includes(surface) }));
        return rushed.length === 0 ? now : coversOver(own, surfaces);
    };
    const look = (): void => {
        const now = measured();
        if (!same(covers.value, now)) {
            covers.value = now;
        }
    };
    // A dialog's shade goes its own way: the page is behind it as a picture.
    const see = (): void => leaving?.see(covers.value.whole ? [] : covers.value.surfaces);
    const follow = (): void => {
        look();
        frame = performance.now() < until ? requestAnimationFrame(follow) : 0;
        if (frame === 0) {
            see();
        }
    };
    // What is in a surface that says it keeps its size moves nothing but itself: a long list is scrolled, not measured at every line.
    const isSteady = ({ target }: MutationRecord): boolean => target instanceof Element && target.closest(KEEPS_SIZE) !== null;
    // One that came or went is looked at before the frame that shows it; anything else with the next one.
    const changes = new MutationObserver((records) => {
        if (records.every(isSteady)) {
            return;
        }
        until = performance.now() + MOVES_MS;
        if (records.some(({ type, target }) => type === `childList` || target.parentNode === document.body)) {
            const before = covers.value;
            look();
            if (covers.value !== before) {
                leaving?.hold(records);
            }
        }
        see();
        frame = frame === 0 ? requestAnimationFrame(follow) : frame;
    });
    onMounted(() => changes.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: [`style`, `class`] }));
    onBeforeUnmount(() => {
        changes.disconnect();
        cancelAnimationFrame(frame);
    });
    return covers;
};
