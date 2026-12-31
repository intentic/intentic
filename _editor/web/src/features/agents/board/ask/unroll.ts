import { ARRIVE, canAnimate, lessMotion, springTiming } from "@intentic/ui/motion";

// THE LINE UNROLLING INTO ITS SHEET, and rolling back up. The sheet is laid out once, whole, where it ends; what grows is
// the window cut into it, from the line's own box to the sheet's, so no frame lays anything out. The words and the mic
// travel from where the line had them, and what the line has none of comes up into its place one after another. All of it
// runs on the compositor (motion/spring.ts). The measures match the Android app's (newagent/Unroll.kt).

export interface AskParts {
    /** The line at the board's foot, its words and its mic. */
    readonly line: HTMLElement;
    readonly words: HTMLElement;
    readonly mic: HTMLElement | undefined;
    /** What it unrolls into. */
    readonly sheet: HTMLElement;
    readonly scrim: HTMLElement;
}

const RISE_PX = 16;
const APART_MS = 28;
const COMES_MS = 200;
const BACK_MS = 260;
const BACK_EASE = `cubic-bezier(0.3, 0, 0.15, 1)`;

// The line's box as a window cut into the sheet, wherever a finger left the sheet standing.
const cutTo = (line: HTMLElement, sheet: HTMLElement): string => {
    const from = line.getBoundingClientRect();
    const to = sheet.getBoundingClientRect();
    const sides = [from.top - to.top, to.right - from.right, to.bottom - from.bottom, from.left - to.left].map((side) => `${side}px`);
    return `inset(${sides.join(` `)} round ${from.height / 2}px)`;
};
const whole = (sheet: HTMLElement): string => {
    const round = getComputedStyle(sheet).borderTopLeftRadius;
    return `inset(0px 0px 0px 0px round ${round} ${round} 0px 0px)`;
};

// What stands in the line already, and where it stood there: the box by its first letter, at the size the line writes in and
// with only the words the line has room for, and the mic by its middle.
interface Traveller {
    readonly el: HTMLElement;
    readonly inLine: Keyframe;
    readonly inSheet: Keyframe;
}

const box = (words: HTMLElement, el: HTMLElement): Traveller => {
    const [line, own] = [words.getBoundingClientRect(), el.getBoundingClientRect()];
    const style = getComputedStyle(el);
    const [left, top, row] = [style.paddingLeft, style.paddingTop, style.lineHeight].map((measure) => Number.parseFloat(measure)) as [number, number, number];
    const size = Number.parseFloat(getComputedStyle(words).fontSize) / Number.parseFloat(style.fontSize);
    const to = { x: line.left - own.left - left * size, y: line.top + line.height / 2 - own.top - (top + row / 2) * size };
    const past = { right: Math.max(0, own.width - left - line.width / size), below: Math.max(0, own.height - top - row) };
    return {
        el,
        inLine: { transform: `translate(${to.x}px, ${to.y}px) scale(${size})`, clipPath: `inset(0px ${past.right}px ${past.below}px 0px)` },
        inSheet: { transform: `translate(0px, 0px) scale(1)`, clipPath: `inset(0px 0px 0px 0px)` },
    };
};

const mic = (from: HTMLElement, el: HTMLElement): Traveller => {
    const [line, own] = [from.getBoundingClientRect(), el.getBoundingClientRect()];
    const to = { x: line.left + line.width / 2 - own.left - own.width / 2, y: line.top + line.height / 2 - own.top - own.height / 2 };
    return { el, inLine: { transform: `translate(${to.x}px, ${to.y}px)` }, inSheet: { transform: `none` } };
};

const travellers = (parts: AskParts): Traveller[] => {
    const words = parts.sheet.querySelector<HTMLElement>(`textarea`);
    const voice = parts.sheet.querySelector<HTMLElement>(`[data-composer-mic]`);
    words?.style.setProperty(`transform-origin`, `0 0`);
    return [...(words === null ? [] : [box(parts.words, words)]), ...(voice === null || parts.mic === undefined ? [] : [mic(parts.mic, voice)])];
};

// The rest of the sheet in reading order: its handle, whatever stands over the box, and the composer's own presses.
const rest = (sheet: HTMLElement, moving: readonly Traveller[]): HTMLElement[] =>
    [...sheet.querySelectorAll<HTMLElement>(`[data-ask-part], [data-chat-dock] > *, form button`)].filter((el) => el.offsetWidth > 0 && !moving.some((each) => each.el === el));

// Over, or cut short: either way the next step may go.
const settled = (run: Animation): Promise<unknown> => run.finished.catch(() => undefined);

const still = ({ sheet }: AskParts): boolean => lessMotion() || !canAnimate(sheet);

/** Out of the line. */
export const unroll = (parts: AskParts): void => {
    if (still(parts)) {
        return;
    }
    const { line, sheet, scrim } = parts;
    const timing = springTiming(sheet.offsetHeight - line.offsetHeight, 0, ARRIVE);
    const moving = travellers(parts);
    sheet.animate([{ clipPath: cutTo(line, sheet) }, { clipPath: whole(sheet) }], timing);
    sheet.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 40 });
    scrim.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220, easing: `ease-out` });
    for (const { el, inLine, inSheet } of moving) {
        el.animate([inLine, inSheet], timing);
    }
    rest(sheet, moving).forEach((el, index) =>
        el.animate([{ opacity: 0, transform: `translateY(${RISE_PX}px)` }, { opacity: 1, transform: `none` }], {
            duration: COMES_MS,
            delay: 50 + index * APART_MS,
            easing: `ease-out`,
            fill: `backwards`,
        }),
    );
};

/** Back into it, from wherever the sheet stands. The line stands under it the whole time: at the end one fades into the other. */
export const rollUp = async (parts: AskParts): Promise<void> => {
    if (still(parts)) {
        return;
    }
    const { line, sheet, scrim } = parts;
    // Closed while still opening: what is measured below stands where it was going. Not what turns for ever, a wait's own mark.
    for (const run of sheet.getAnimations({ subtree: true })) {
        if (run.effect?.getComputedTiming().endTime !== Number.POSITIVE_INFINITY) {
            run.finish();
        }
    }
    const timing: KeyframeAnimationOptions = { duration: BACK_MS, easing: BACK_EASE, fill: `forwards` };
    const moving = travellers(parts);
    for (const el of rest(sheet, moving)) {
        el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: BACK_MS / 2, fill: `forwards` });
    }
    for (const { el, inLine, inSheet } of moving) {
        el.animate([inSheet, inLine], timing);
    }
    scrim.animate([{ opacity: getComputedStyle(scrim).opacity }, { opacity: 0 }], timing);
    await settled(sheet.animate([{ clipPath: whole(sheet) }, { clipPath: cutTo(line, sheet) }], timing));
    await settled(sheet.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 60, fill: `forwards` }));
};

/** Off into the board, where its card comes up: what was written is an agent now, not words to go back to. */
export const flyOff = async (parts: AskParts): Promise<void> => {
    if (still(parts)) {
        return;
    }
    const { sheet, scrim } = parts;
    const timing: KeyframeAnimationOptions = { duration: BACK_MS, easing: `cubic-bezier(0.2, 0.6, 0.3, 1)`, fill: `forwards` };
    scrim.animate([{ opacity: 1 }, { opacity: 0 }], timing);
    sheet.style.transformOrigin = `50% 0`;
    await settled(
        sheet.animate(
            [
                { transform: `none`, opacity: 1 },
                { transform: `translateY(${-sheet.getBoundingClientRect().top / 2}px) scale(0.92, 0.25)`, opacity: 0 },
            ],
            timing,
        ),
    );
};
