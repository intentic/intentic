import { onBeforeUnmount, watch } from "vue";
import type { LocalBrowserFind } from "../../../app/environments/localHost";
import { type FoundWords, foundWords } from "../../../models/messages/rich/foundWords";
import { bringTo, light, unlight } from "../../../models/messages/rich/litWords";

// WORDS LOOKED FOR IN A DOCUMENT, which this page draws and so looks through itself: the app says for what, and which of them
// is shown, as it does of a page of the web's (its browser/find.rs), and is told how many there are.

export interface ReadingFindHost {
    readonly scroller: () => HTMLElement | null;
    /** What is looked through; another one as another document is drawn. */
    readonly article: () => HTMLElement | null;
    readonly find: () => LocalBrowserFind | undefined;
    readonly found: (count: number, at: number) => void;
    /** The reader is taken somewhere: nothing holds the document where it was. */
    readonly release: () => void;
}

const rangeOf = (match: FoundWords): Range => {
    const range = match.root.ownerDocument.createRange();
    range.setStart(match.startContainer, match.startOffset);
    range.setEnd(match.endContainer, match.endOffset);
    return range;
};

/** Where a search sets out from: the words it was at, or those selected here; with neither, wherever the reader is. */
const startOf = (root: HTMLElement, shown: FoundWords | undefined): Range | undefined => {
    if (shown !== undefined && root.contains(shown.startContainer)) {
        return rangeOf(shown);
    }
    const selection = getSelection();
    const picked = selection === null || selection.rangeCount === 0 || selection.isCollapsed ? undefined : selection.getRangeAt(0);
    return picked !== undefined && root.contains(picked.startContainer) ? picked : undefined;
};

/** The first of them from there on, counted from 1; the first of all where there is none, and 0 of none. */
const nearest = (matches: readonly FoundWords[], pane: HTMLElement, start: Range | undefined): number => {
    const { top } = pane.getBoundingClientRect();
    const isOn = (match: FoundWords): boolean =>
        start === undefined
            ? (rangeOf(match).getBoundingClientRect?.().bottom ?? top) >= top
            : start.comparePoint(match.startContainer, match.startOffset) >= 0;
    return matches.findIndex(isOn) + 1 || Math.min(1, matches.length);
};

export const useReadingFind = ({ scroller, article, find, found, release }: ReadingFindHost): void => {
    // Its own among those lit: another document may be looked through beside this one.
    const own = {};
    let matches: readonly FoundWords[] = [];
    let shown: FoundWords | undefined;

    const read = (words: string): readonly FoundWords[] => {
        const root = article();
        return root === null ? [] : foundWords([root], words);
    };
    // Code takes its colours a while after it is drawn, and what was found in it stands in letters that are gone.
    let frame: number | undefined;
    const observer = new MutationObserver(() => {
        frame ??= requestAnimationFrame(() => {
            frame = undefined;
            const { open, text, at } = find() ?? { open: false, text: ``, at: 0 };
            if (open) {
                matches = read(text);
                shown = matches[at - 1];
                light(matches, shown, own);
            }
        });
    });
    const stop = (): void => {
        cancelAnimationFrame(frame ?? 0);
        frame = undefined;
        observer.disconnect();
        unlight(own);
    };
    const show = (at: number): void => {
        const pane = scroller();
        shown = matches[at - 1];
        light(matches, shown, own);
        if (shown !== undefined && pane !== null) {
            release();
            bringTo(pane, shown);
        }
    };

    watch(
        [() => (find()?.open === true ? find()?.text : undefined), article],
        ([words, root], [before]) => {
            stop();
            const pane = scroller();
            if (words === undefined || root === null || pane === null) {
                // Over: what was shown last is selected, to be read on from or copied, and the keys are the document's.
                if (before !== undefined && words === undefined && pane !== null) {
                    if (shown !== undefined) {
                        const selection = getSelection();
                        selection?.removeAllRanges();
                        selection?.addRange(rangeOf(shown));
                    }
                    pane.focus({ preventScroll: true });
                }
                matches = [];
                shown = undefined;
                return;
            }
            const start = startOf(root, shown);
            matches = read(words);
            const at = nearest(matches, pane, start);
            show(at);
            found(matches.length, at);
            observer.observe(root, { childList: true, subtree: true, characterData: true });
        },
        { flush: `post` },
    );
    watch(
        () => find()?.at,
        (at) => {
            if (find()?.open === true && at !== undefined && at > 0 && matches[at - 1] !== shown) {
                show(at);
            }
        },
        { flush: `post` },
    );
    onBeforeUnmount(stop);
};
