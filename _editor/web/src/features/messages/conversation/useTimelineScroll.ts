import { flashElement } from "@intentic/ui/motion";
import { nextTick, onBeforeUnmount, onMounted, type Ref, ref, watch } from "vue";
import type { TimelineEntry } from "../../../models/messages/conversations";

// WHERE THE READER STANDS IN A CONVERSATION. It opens at its newest message, or, when more came unread than the pane
// holds, at the line where that begins, so the reader starts where they left off. While they are at the bottom it follows:
// new messages, a picture that took its height, the composer growing over it. Scrolled up to read, nothing moves them:
// what comes in meanwhile is counted, for the press that brings them back. And as they scroll, the day they are passing
// through is said at the top, for as long as they do.

const NEAR_BOTTOM_PX = 120;
// Where the unread line lands when the conversation opens on it: a little context stays above it.
const UNREAD_FROM_TOP_PX = 64;
// How long the day stays after the last scroll.
const DAY_LINGERS_MS = 900;
// How long the place it opened at is still being found: pictures and files take their heights after it is first drawn.
const SETTLES_MS = 3000;

// A day's own heading counts as in sight until it has left by its height.
const HEADING_PX = 24;

const nearBottom = (element: HTMLElement): boolean => element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM_PX;
const received = (entries: readonly TimelineEntry[]): number => entries.filter((entry) => entry.kind === `message` && entry.message.direction === `in`).length;

/** The day being scrolled through, for as long as the reader scrolls: `passing`, set by `pass` and gone by itself. */
const usePassingDay = () => {
    const passing = ref<number>();
    let lingering: ReturnType<typeof setTimeout> | undefined;
    const clear = (): void => {
        clearTimeout(lingering);
        passing.value = undefined;
    };
    const pass = (scroller: HTMLElement): void => {
        clearTimeout(lingering);
        const top = scroller.getBoundingClientRect().top;
        // The last day begun above the pane's top edge; its own heading, while in sight, says it better than this would.
        const day = [...scroller.querySelectorAll<HTMLElement>(`[data-day]`)].findLast((section) => section.getBoundingClientRect().top < top - HEADING_PX);
        passing.value = day === undefined ? undefined : Number(day.dataset[`day`]);
        lingering = setTimeout(clear, DAY_LINGERS_MS);
    };
    onBeforeUnmount(clear);
    return { passing, pass, clear };
};

/** Whether the place the conversation opened at is still being found: from `begin` until it has had its time, or `settle`. */
const useSettling = () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (): void => {
        clearTimeout(timer);
        timer = undefined;
    };
    onBeforeUnmount(settle);
    return { begin: (): void => void (timer = setTimeout(settle, SETTLES_MS)), settle, settling: (): boolean => timer !== undefined };
};

// What says the reader took over from where the conversation opened. A scroll event alone does not: opening scrolls too.
const MOVES = [`wheel`, `touchstart`, `pointerdown`, `keydown`] as const;

/** Calls `resized` whenever the pane or what it holds changes size, and `moved` when the reader acts in it. */
const watchPane = (scroller: Readonly<Ref<HTMLElement | null>>, column: Readonly<Ref<HTMLElement | null>>, resized: (pane: HTMLElement) => void, moved: () => void): void => {
    let observer: ResizeObserver | undefined;
    onMounted(() => {
        const pane = scroller.value;
        if (pane === null) {
            return;
        }
        for (const move of MOVES) {
            pane.addEventListener(move, moved, { passive: true });
        }
        observer = new ResizeObserver(() => resized(pane));
        observer.observe(pane);
        if (column.value !== null) {
            observer.observe(column.value);
        }
    });
    onBeforeUnmount(() => observer?.disconnect());
};

/** Where the unread line stands in the pane's scroll, when there is one and what follows it is more than the pane holds. */
const unreadTop = (pane: HTMLElement): number | undefined => {
    const line = pane.querySelector<HTMLElement>(`[data-unread]`);
    if (line === null) {
        return undefined;
    }
    const top = line.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;
    return pane.scrollHeight - top > pane.clientHeight ? top - UNREAD_FROM_TOP_PX : undefined;
};

export const useTimelineScroll = (
    scroller: Readonly<Ref<HTMLElement | null>>,
    column: Readonly<Ref<HTMLElement | null>>,
    entries: () => readonly TimelineEntry[],
    /** Changes when the read that draws the timeline does: its first answer is what there is to open on. */
    state: () => string,
) => {
    const atBottom = ref(true);
    /** Messages received since the reader left the bottom. */
    const missed = ref(0);
    /** The pane has a size: what tells the reads model it is really showing. */
    const visible = ref(false);
    const { passing, pass, clear } = usePassingDay();
    let opened = false;
    const { begin, settle, settling } = useSettling();

    const toNewest = (behavior: ScrollBehavior = `auto`): void => {
        scroller.value?.scrollTo({ top: scroller.value.scrollHeight, behavior });
    };
    // A sent message is brought into sight once the daemon has filed it, wherever the reader stood.
    const followNext = (): void => {
        settle();
        atBottom.value = true;
        toNewest();
    };
    const open = (pane: HTMLElement): void => {
        pane.scrollTo({ top: unreadTop(pane) ?? pane.scrollHeight });
        opened = true;
        atBottom.value = nearBottom(pane);
    };

    // Heard before the new entries are drawn, so where the reader stood is where they stood without them; moved once they
    // are drawn and laid out (the next frame), since the timeline appears only when its read has answered.
    watch(
        [() => received(entries()), () => entries().length, state],
        async ([count, drawn], [had]) => {
            if (drawn === 0) {
                return;
            }
            const follows = atBottom.value;
            if (opened && !follows && had !== undefined && count > had) {
                missed.value += count - had;
            }
            await nextTick();
            requestAnimationFrame(() => {
                if (scroller.value !== null && !opened) {
                    begin();
                    open(scroller.value);
                } else if (follows) {
                    toNewest();
                }
            });
        },
        { immediate: true },
    );
    watch(atBottom, (at) => {
        if (at) {
            missed.value = 0;
        }
    });

    const onScroll = (): void => {
        const pane = scroller.value;
        if (pane === null) {
            return;
        }
        atBottom.value = nearBottom(pane);
        if (atBottom.value || !opened || settling()) {
            clear();
        } else {
            pass(pane);
        }
    };

    /** Brings one message to the middle of the pane and lights what it says for a moment. */
    const find = (message: string): void => {
        settle();
        const found = scroller.value?.querySelector(`[data-message="${CSS.escape(message)}"]`);
        found?.scrollIntoView({ block: `center`, behavior: `smooth` });
        flashElement(found?.querySelector(`[data-message-body]`) ?? found);
    };

    watchPane(
        scroller,
        column,
        (pane) => {
            visible.value = pane.clientWidth > 0 && pane.clientHeight > 0;
            if (settling()) {
                open(pane);
            } else if (opened && atBottom.value) {
                toNewest();
            }
        },
        settle,
    );

    return { atBottom, missed, visible, passing, onScroll, toNewest, followNext, find, /** The reader is taken somewhere by other means: the place it opened at is no longer sought. */ settle };
};
