import { computed, nextTick, onBeforeUnmount, onMounted, type Ref, ref, watch } from "vue";
import type { LocalBrowserHost, LocalBrowserState } from "../../../app/environments/localHost";
import { isHint } from "../coverOf";
import { stays } from "../leaving";
import { inFront } from "../split/splitLayout";

// THE BAR, FOLDED INTO THE TAB IN FRONT (2026-12-29). Over a game, an app and a site the person pinned it had nothing to say,
// and took a row of every screen. The app says of which it is away (its browser/fold.rs); here is how it comes back.
//
// OVER A SITE IT COMES OVER THE PAGE, AND MOVES NOTHING: a press on the tab in front puts it out, and so does whatever needs it
// (Ctrl+L, the history). It goes at the same press, at Escape, and at a press on the page. Never by itself: no edge to hit by
// accident, and no page that jumps as it is scrolled. "Keep the bar" on it ends that for the site or the app, and it is a row
// again.
//
// OVER AN APP IT IS A ROW, AND THE APP MAKES ROOM (2026-12-29, the owner: it was eating the top of Discord). What an app is
// worked by is along its top, and a program's window could not even be seen past the bar, only a picture of it. So it stays
// out while the app is worked in, which would else move under the press that is to do something there.

/** How long the page before another stays up for it (the app's browser.rs `HELD_UP`), and a little: where the bar was over that
 *  one it goes with it, and not before, which would leave an empty row over the page. */
const HELD_UP_MS = 200;

export interface FoldParts {
    /** All that the browser draws in place, and in it the bar. */
    readonly root: Readonly<Ref<HTMLElement | null>>;
    readonly bar: Readonly<Ref<HTMLElement | null>>;
    /** A number that grows with what the bar has to tell, and says nothing while it is seen. */
    readonly news: () => number;
}

export interface Fold {
    /** It is away, in the tab in front. */
    readonly isFolded: Readonly<Ref<boolean>>;
    /** It is out for now. */
    readonly isOpen: Readonly<Ref<boolean>>;
    /** It is out in a row of its own, for which what is in front makes room; else over that. */
    readonly isRow: Readonly<Ref<boolean>>;
    /** The person sees it come or go; not where a tab gives way to another, nor where something is about to hang from it. */
    readonly isSliding: Readonly<Ref<boolean>>;
    /** Something came to it that nobody has seen. */
    readonly hasNews: Readonly<Ref<boolean>>;
    readonly toggle: () => void;
    readonly close: () => void;
    /** The same, and the page has the keyboard. */
    readonly toPage: () => void;
    /** Does what needs the bar, which is there by then. */
    readonly withBar: (does: () => void) => void;
}

export const useFold = (
    host: Pick<LocalBrowserHost, `focusPage`>,
    state: () => LocalBrowserState | undefined,
    { root, bar, news }: FoldParts,
): Fold => {
    const isFolded = ref(false);
    const isOpen = ref(false);
    const isSliding = ref(false);
    const front = computed(() => state()?.active ?? undefined);
    const fronts = computed(() => inFront(state()?.tabs ?? [], front.value));
    const isAway = computed(() => state()?.fold === true);
    // A program's window is nothing the app waits for.
    const isUp = computed(() => {
        const now = state();
        const tab = now?.tabs.find(({ id }) => id === front.value);
        return tab !== undefined && (tab.program !== undefined || now?.laid.includes(tab.id) === true);
    });

    let late: ReturnType<typeof setTimeout> | undefined;
    watch(
        [isAway, front, isUp],
        ([away, , up], [, before]) => {
            clearTimeout(late);
            if (away && !up && !isFolded.value && before !== undefined) {
                late = setTimeout(() => (isFolded.value = true), HELD_UP_MS);
            } else {
                isFolded.value = away;
            }
        },
        { immediate: true },
    );
    // Gone to beside it in a split, the other one is under the same bar.
    watch([() => fronts.value.map(({ id }) => id).join(` `), isFolded], () => {
        isOpen.value = false;
        isSliding.value = false;
    });
    const isRow = computed(() => isFolded.value && isOpen.value && fronts.value.some((tab) => tab.program !== undefined || tab.drawn !== undefined));

    // What the bar came out for alone, which hangs from it (the history): it goes with that.
    let hangs: Element | undefined;
    const put = (open: boolean, slides: boolean): void => {
        hangs = undefined;
        if (isFolded.value && isOpen.value !== open) {
            isSliding.value = slides;
            isOpen.value = open;
        }
    };
    // For the bar itself, and not for what hangs from it.
    const isKept = (): boolean => isRow.value && hangs?.isConnected !== true;
    const close = (): void => put(false, true);
    const toPage = (): void => {
        close();
        void host.focusPage();
    };
    const toggle = (): void => (isOpen.value ? toPage() : put(true, true));
    const withBar = async (does: () => void): Promise<void> => {
        if (!isFolded.value || isOpen.value) {
            does();
            return;
        }
        put(true, false);
        await nextTick();
        const before = new Set(document.body.children);
        does();
        await nextTick();
        hangs = [...document.body.children].findLast((surface) => !before.has(surface) && !isHint(surface));
    };

    const seen = ref(0);
    watch([news, isFolded, isOpen], ([now, folded, open]) => {
        if (!folded || open) {
            seen.value = now;
        }
    });
    const hasNews = computed(() => isFolded.value && news() > seen.value);

    // What hangs from the bar is drawn elsewhere, and a press there is one on it.
    const onPress = ({ target }: Event): void => {
        const isElsewhere = target instanceof Element && root.value?.contains(target) === true && bar.value?.contains(target) !== true;
        // Pressed itself, it is wanted for more than that.
        hangs = target instanceof Node && bar.value?.contains(target) === true ? undefined : hangs;
        if (!isOpen.value || !isElsewhere || isKept() || target.closest(`[data-tab-id="${front.value}"]`) !== null) {
            return;
        }
        // The picture of a program under it is that program, to whoever presses it.
        if (target.closest(`[data-pane]`) === null) {
            close();
        } else {
            toPage();
        }
    };
    const onEscape = (event: KeyboardEvent): void => {
        const panel = event.key === `Escape` ? hangs : undefined;
        if (panel !== undefined) {
            // Once it has done with the key itself: it may have had words of its own to clear, and stay.
            setTimeout(() => hangs === panel && !(panel.isConnected && stays(panel)) && toPage());
        }
    };
    // Whatever had something of its own to undo has said so.
    const onKey = (event: KeyboardEvent): void => {
        if (isOpen.value && event.key === `Escape` && !event.defaultPrevented) {
            event.preventDefault();
            toPage();
        }
    };
    // The page is no part of this one: all that is heard of a press there is that the keyboard went.
    const onBlur = (): void => {
        if (!isKept()) {
            close();
        }
    };
    onMounted(() => {
        document.addEventListener(`pointerdown`, onPress, true);
        window.addEventListener(`keydown`, onEscape, true);
        window.addEventListener(`keydown`, onKey);
        window.addEventListener(`blur`, onBlur);
    });
    onBeforeUnmount(() => {
        clearTimeout(late);
        document.removeEventListener(`pointerdown`, onPress, true);
        window.removeEventListener(`keydown`, onEscape, true);
        window.removeEventListener(`keydown`, onKey);
        window.removeEventListener(`blur`, onBlur);
    });

    return { isFolded, isOpen, isRow, isSliding, hasNews, toggle, close, toPage, withBar: (does) => void withBar(does) };
};
