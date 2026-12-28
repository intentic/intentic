import { computed, ref, watch, type WritableComputedRef } from "vue";
import type { LocalBrowserBarField } from "../../../app/environments/localHost";

// WHOSE THE WORDS IN A PAGE'S FIELD ARE. The field is drawn here and read there, a page away: what the page says of it was
// said of the words as they were a moment ago. Drawn as it comes, a letter typed meanwhile would be taken back under the
// caret. So the words are the reader's while they write: each change is numbered, the page says the last one it has `heard`,
// and its own words (a filter it cleared, a query it kept) stand here only once that is the last there is.

/** The most a field holds, and nothing that turns the text round it (the app's setup_link/bar.rs `is_text`, which refuses it). */
export const LONGEST_TEXT = 500;
const UNPLAIN = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu;
export const plainText = (text: string): string => Array.from(text.replace(UNPLAIN, ``)).slice(0, LONGEST_TEXT).join(``);

export interface HeldText {
    /** What the page says of its field now. */
    readonly said: () => Pick<LocalBrowserBarField, `text` | `heard`>;
    /** The page that said it is being loaded again: the next one has heard nothing, and starts anew. */
    readonly isGone: () => boolean;
    readonly tell: (text: string, nth: number) => void;
}

/** The words that stand in the field; written to, they are told. */
export const useHeldText = ({ said, isGone, tell }: HeldText): WritableComputedRef<string> => {
    const text = ref(said().text);
    let nth = said().heard;
    let isAnew = false;
    watch([said, isGone], ([now, gone]) => {
        if (gone) {
            isAnew = true;
            return;
        }
        if (isAnew) {
            isAnew = false;
            nth = now.heard;
        }
        if (now.heard >= nth) {
            text.value = now.text;
        }
    });
    return computed({
        get: () => text.value,
        set: (written) => {
            const plain = plainText(written);
            if (plain !== text.value) {
                text.value = plain;
                nth += 1;
                tell(plain, nth);
            }
        },
    });
};
