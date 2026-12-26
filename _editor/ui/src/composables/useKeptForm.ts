import { getCurrentScope, onScopeDispose, ref, watch, type Ref } from "vue";
import type { StoredJsonValue } from "../lib/browserStorage.js";
import { memoryScope, recall, remember } from "./remembered.js";

/* WHAT WAS TYPED INTO A FORM AND NOT SAVED IS STILL THERE WHEN ITS WRITER COMES BACK (2026-12-26). A phone's Back, the arrow
   in a page's head, a swipe on a sheet, Escape and a press beside a dialog each took a half-written form away without a word,
   and the next opening started it empty. Its words are kept instead (remembered.ts, a `draft`), until it is saved or
   cancelled, and a form left open with something in it is open again. An empty one keeps nothing and leaves nothing behind.

   NEVER A SECRET: these words lie in the browser's storage. A form holding a password, a key or a token asks before it is
   left instead (LeaveAsk.vue), and a form with both hands this only the rest. */

export interface KeptForm<T> {
    /** What is typed, starting from what was kept. */
    readonly words: Ref<T>;
    /** Whether the form is open: again, when it was left open with something in it. For one a press opens in its page. */
    readonly open: Ref<boolean>;
    /** Saved, or cancelled: nothing is kept, the form is empty and closed. */
    readonly clear: () => void;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === `object` && value !== null && !Array.isArray(value);

/** Whether a form was left open with something in it: for the view that decides whether to draw it, where the words are the
 *  form's own. */
export const leftOpen = (id: string): boolean => {
    const kept = recall(id, `draft`);
    return isRecord(kept) && kept[`open`] === true;
};

/**
 * @param id Names the form among everything kept, `<view>.<form>` (`access.person`).
 * @param empty What it holds before anything is typed: plain values only, as what is kept goes through JSON.
 */
export const useKeptForm = <T>(id: string, empty: () => T): KeptForm<T> => {
    const read = (scope: string): { readonly words: T; readonly open: boolean } => {
        const blank = empty();
        const kept = recall(id, `draft`, scope);
        if (!isRecord(kept) || typeof kept[`words`] !== typeof blank) {
            return { words: blank, open: false };
        }
        // Over the empty one, so a field this build has gained since is there. SAFETY: written below from this form's own words.
        const words = (isRecord(blank) && isRecord(kept[`words`]) ? { ...blank, ...kept[`words`] } : kept[`words`]) as T;
        return { words, open: kept[`open`] === true };
    };

    // The sandbox it was read for: the open one may already be another by the time the form goes.
    let scope = memoryScope();
    const first = read(scope);
    const words = ref(first.words) as Ref<T>;
    const open = ref(first.open);

    const keepNow = (): void => {
        const typed = JSON.stringify(words.value);
        // SAFETY: words are plain values, so JSON reads back what it wrote.
        const kept = typed === JSON.stringify(empty()) ? undefined : ({ open: open.value, words: JSON.parse(typed) } as StoredJsonValue);
        remember(id, `draft`, kept, scope);
    };

    watch([words, open], keepNow, { deep: true, flush: `post` });
    watch(
        memoryScope,
        (next) => {
            keepNow();
            scope = next;
            const theirs = read(next);
            words.value = theirs.words;
            open.value = theirs.open;
        },
        { flush: `sync` },
    );
    // Leaving in the tick of the last key takes the write that was waiting for it along.
    if (getCurrentScope() !== undefined) {
        onScopeDispose(keepNow);
    }

    return {
        words,
        open,
        clear: () => {
            words.value = empty();
            open.value = false;
            // At once: a save may land after its form has gone, where no watch is left to say so.
            remember(id, `draft`, undefined, scope);
        },
    };
};
