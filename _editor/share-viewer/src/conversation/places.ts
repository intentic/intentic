import type { Ref } from "vue";

// Finding a message in a long conversation: each turn somebody opened is a place, counted from 1, named on its section as
// `data-place`.

// Enough air over the prompt that it stands whole, with its marks beside it: it sets off on its way to being its turn's
// title up to 6rem before the top (chat.css `--chat-dock`).
const CLEAR = 112;
// Rows off the screen stand at a guessed height until they are laid out (chat.css), so the way to one moves as it is taken.
const STILL_FRAMES = 3;
const MOST_FRAMES = 60;

export const usePlaces = (scroller: Ref<HTMLElement | null>) => {
    const sections = (): readonly HTMLElement[] => [...(scroller.value?.querySelectorAll<HTMLElement>(`[data-place]`) ?? [])];
    const offset = (section: HTMLElement, box: HTMLElement): number => section.getBoundingClientRect().top - box.getBoundingClientRect().top;

    const go = (place: number): void => {
        const box = scroller.value;
        const section = sections().find((one) => one.dataset[`place`] === String(place));
        if (box === null || section === undefined) {
            return;
        }
        let still = 0;
        let frames = 0;
        const step = (): void => {
            const before = box.scrollTop;
            box.scrollTop += offset(section, box) - CLEAR;
            still = Math.abs(box.scrollTop - before) < 1 ? still + 1 : 0;
            frames += 1;
            if (still < STILL_FRAMES && frames < MOST_FRAMES) {
                requestAnimationFrame(step);
            }
        };
        step();
    };

    /** The place being read: the last one whose prompt has come up to the top third. */
    const here = (): number => {
        const box = scroller.value;
        if (box === null) {
            return 1;
        }
        const read = sections().findLast((section) => offset(section, box) <= Math.max(CLEAR, box.clientHeight / 3));
        return Number(read?.dataset[`place`] ?? 1);
    };

    return { go, here };
};
