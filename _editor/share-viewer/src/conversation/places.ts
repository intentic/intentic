import { onBeforeUnmount, readonly, ref, type Ref, watch } from "vue";

// Finding a message in a long conversation: each turn somebody opened is a place, counted from 1, named on its section as
// `data-place`.

// Enough air over the prompt that it stands whole, with its marks beside it: it sets off on its way to being its turn's
// title up to 6rem before the top (chat.css `--chat-dock`).
const CLEAR = 112;
// Rows off the screen stand at a guessed height until they are laid out (chat.css), so the way to one moves as it is taken.
const STILL_FRAMES = 3;
const MOST_FRAMES = 60;

export const usePlaces = (scroller: Ref<HTMLElement | null>) => {
    const active = ref(1);
    let raf = 0;

    const sections = (): readonly HTMLElement[] => [...(scroller.value?.querySelectorAll<HTMLElement>(`[data-place]`) ?? [])];
    const offset = (section: HTMLElement, box: HTMLElement): number => section.getBoundingClientRect().top - box.getBoundingClientRect().top;

    /** The place being read: the last one whose prompt has come up to the top third, or the ends at top/bottom. */
    const here = (): number => {
        const box = scroller.value;
        const list = sections();
        if (box === null || list.length === 0 || box.scrollTop <= 2) {
            return 1;
        }
        if (box.scrollHeight > box.clientHeight && box.scrollTop + box.clientHeight >= box.scrollHeight - 4) {
            return Number(list.at(-1)?.dataset[`place`] ?? 1);
        }
        const read = list.findLast((section) => offset(section, box) <= Math.max(CLEAR, box.clientHeight / 3));
        return Number(read?.dataset[`place`] ?? 1);
    };

    const sync = (): void => {
        raf = 0;
        active.value = here();
    };
    const onScroll = (): void => {
        if (raf === 0) {
            raf = requestAnimationFrame(sync);
        }
    };

    watch(
        scroller,
        (next, prev) => {
            prev?.removeEventListener(`scroll`, onScroll);
            next?.addEventListener(`scroll`, onScroll, { passive: true });
            if (next !== null) {
                active.value = here();
            }
        },
        { immediate: true },
    );
    onBeforeUnmount(() => {
        scroller.value?.removeEventListener(`scroll`, onScroll);
        if (raf !== 0) {
            cancelAnimationFrame(raf);
        }
    });

    const go = (place: number): void => {
        const box = scroller.value;
        const section = sections().find((one) => one.dataset[`place`] === String(place));
        if (box === null || section === undefined) {
            return;
        }
        active.value = place;
        let still = 0;
        let frames = 0;
        const step = (): void => {
            const before = box.scrollTop;
            box.scrollTop += offset(section, box) - CLEAR;
            still = Math.abs(box.scrollTop - before) < 1 ? still + 1 : 0;
            frames += 1;
            if (still < STILL_FRAMES && frames < MOST_FRAMES) {
                requestAnimationFrame(step);
            } else {
                active.value = here();
            }
        };
        step();
    };

    return { active: readonly(active), go, here };
};
