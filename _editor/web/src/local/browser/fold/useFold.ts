import { computed, nextTick, onBeforeUnmount, onMounted, type Ref, ref, watch } from "vue";
import type { LocalBrowserHost, LocalBrowserState } from "../../../app/environments/localHost";
import { isHint } from "../coverOf";
import { stays } from "../leaving";
import { inFront } from "../split/splitLayout";

// THE BAR, FOLDED INTO THE TAB IN FRONT (2026-12-29). Over a game, an app and a site the person pinned it had nothing to say,
// and took a row of every screen. The app says of which it is away (its browser/fold.rs). A press on that tab has it there, or
// away again, and it stays as it was left: it is no thing that comes for a moment, with a button on it to keep it (the owner).
//
// OUT, IT IS A ROW, AND WHAT IS IN FRONT MAKES ROOM (the owner: it was eating the top of Discord; over a site it did the same).
//
// WHAT NEEDS IT HAS IT FOR A WHILE where it was left away (Ctrl+L, the history): until Escape, something gone to, or the
// keyboard gone elsewhere. No edge has it out by accident, and no page jumps as it is scrolled.

/** How long the page before another stays up for it (the app's browser.rs `HELD_UP`), and a little: where the bar was over that
 *  one it goes with it, and not before, which would leave an empty row over the page. */
const HELD_UP_MS = 200;

/** As long as a press on the page takes. The keyboard goes at its start, and what is pressed is not to move away under it. */
const PRESS_MS = 250;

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
    /** And out for now, for what needs it. */
    readonly isLent: Readonly<Ref<boolean>>;
    /** The person sees it go; not where a tab gives way to another. */
    readonly isSliding: Readonly<Ref<boolean>>;
    /** Something came to it that nobody has seen. */
    readonly hasNews: Readonly<Ref<boolean>>;
    /** Whatever had it is done with it. */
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
    const isLent = ref(false);
    const isSliding = ref(false);
    const front = computed(() => state()?.active ?? undefined);
    const fronts = computed(() =>
        inFront(state()?.tabs ?? [], front.value)
            .map(({ id }) => id)
            .join(` `),
    );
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
        ([away, now, up], [wasAway, before]) => {
            clearTimeout(late);
            isSliding.value = away && wasAway === false && now === before;
            if (away && !up && !isFolded.value && before !== undefined) {
                late = setTimeout(() => (isFolded.value = true), HELD_UP_MS);
            } else {
                isFolded.value = away;
            }
        },
        { immediate: true },
    );
    // Gone to beside it in a split, the other one is under the same bar.
    watch([fronts, isFolded], () => (isLent.value = false));

    // What the bar came out for alone, which hangs from it (the history): it goes with that.
    let hangs: Element | undefined;
    let gone: ReturnType<typeof setTimeout> | undefined;
    const lend = (lent: boolean): void => {
        clearTimeout(gone);
        hangs = undefined;
        if (isFolded.value && isLent.value !== lent) {
            isSliding.value = !lent;
            isLent.value = lent;
        }
    };
    const close = (): void => lend(false);
    const toPage = (): void => {
        close();
        void host.focusPage();
    };
    const withBar = async (does: () => void): Promise<void> => {
        if (!isFolded.value || isLent.value) {
            does();
            return;
        }
        lend(true);
        await nextTick();
        const before = new Set(document.body.children);
        does();
        await nextTick();
        hangs = [...document.body.children].findLast((surface) => !before.has(surface) && !isHint(surface));
    };

    const seen = ref(0);
    watch([news, isFolded, isLent], ([now, folded, lent]) => {
        if (!folded || lent) {
            seen.value = now;
        }
    });
    const hasNews = computed(() => isFolded.value && news() > seen.value);

    // What hangs from the bar is drawn elsewhere, and a press there is one on it.
    const onPress = ({ target }: Event): void => {
        const isElsewhere = target instanceof Element && root.value?.contains(target) === true && bar.value?.contains(target) !== true;
        // Pressed itself, it is wanted for more than that.
        hangs = target instanceof Node && bar.value?.contains(target) === true ? undefined : hangs;
        if (!isLent.value || !isElsewhere || target.closest(`[data-tab-id="${front.value}"]`) !== null) {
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
        if (isLent.value && event.key === `Escape` && !event.defaultPrevented) {
            event.preventDefault();
            toPage();
        }
    };
    // The page is no part of this one: all that is heard of a press there is that the keyboard went.
    const onBlur = (): void => {
        clearTimeout(gone);
        gone = setTimeout(close, PRESS_MS);
    };
    const onFocus = (): void => clearTimeout(gone);
    onMounted(() => {
        document.addEventListener(`pointerdown`, onPress, true);
        window.addEventListener(`keydown`, onEscape, true);
        window.addEventListener(`keydown`, onKey);
        window.addEventListener(`blur`, onBlur);
        window.addEventListener(`focus`, onFocus);
    });
    onBeforeUnmount(() => {
        clearTimeout(late);
        clearTimeout(gone);
        document.removeEventListener(`pointerdown`, onPress, true);
        window.removeEventListener(`keydown`, onEscape, true);
        window.removeEventListener(`keydown`, onKey);
        window.removeEventListener(`blur`, onBlur);
        window.removeEventListener(`focus`, onFocus);
    });

    return { isFolded, isLent, isSliding, hasNews, close, toPage, withBar: (does) => void withBar(does) };
};
