import { computed, type ComputedRef, onScopeDispose, ref, watch, type Ref } from "vue";
import { memoryScope, recall, remember } from "./remembered.js";

// An editable draft of a saved value: seeded on load, followed when the saved value changes elsewhere, but never
// overwritten mid-edit. `seededFrom` tells not-yet-seeded (undefined) from an untouched draft (still the same as it) from
// the user's own typing; `saved` returning undefined means not loaded yet, never empty. `same` is what "still the same"
// means for this value. Named (`id`), what was typed and not saved is there again when its writer comes back to the page
// (a `draft`, remembered.ts), so never a secret.
//
// Kept with the text it was written over, and only as good as that: saved anew by somebody else meanwhile, the newer text
// is what is shown. A document that writes itself (MarkdownDocument's `auto`) would otherwise put days-old words over it
// the moment its reader left the page, having typed nothing.
interface KeptText {
    readonly text: string;
    /** What was saved while it was typed. */
    readonly over: string;
}
const isKeptText = (value: unknown): value is KeptText =>
    typeof value === `object` && value !== null && `text` in value && typeof value.text === `string` && `over` in value && typeof value.over === `string`;

const followedDraft = (saved: () => string | undefined, same: (draft: string, seeded: string) => boolean, id?: string): Ref<string> => {
    const draft = ref(``);
    const scope = memoryScope();
    let seededFrom: string | undefined;
    // The words brought back, while nobody has typed since.
    let broughtBack: string | undefined;
    const keepNow = (): void => {
        if (id !== undefined && seededFrom !== undefined) {
            remember(id, `draft`, same(draft.value, seededFrom) ? undefined : { text: draft.value, over: seededFrom }, scope);
        }
    };
    watch(
        saved,
        (value) => {
            if (value === undefined) {
                return;
            }
            if (seededFrom === undefined) {
                const kept = id === undefined ? undefined : recall(id, `draft`, scope);
                broughtBack = isKeptText(kept) && same(kept.over, value) ? kept.text : undefined;
                draft.value = broughtBack ?? value;
            } else if (same(draft.value, seededFrom) || draft.value === broughtBack) {
                // The first value may be the last visit's, read again a moment later: words brought back over it give way too.
                draft.value = value;
            }
            seededFrom = value;
            keepNow();
        },
        { immediate: true },
    );
    watch(draft, keepNow, { flush: `post` });
    onScopeDispose(keepNow, true);
    return draft;
};

/** @param id Names what is being written, among everything kept: `<view>.<field>`. */
export function useDraft(saved: () => string | undefined, id?: string): Ref<string> {
    return followedDraft(saved, (draft, seeded) => draft === seeded, id);
}

/** A draft of a text setting the app saves trimmed, and the stored value as a document editor should measure it. */
export interface TrimmedDraft {
    readonly draft: Ref<string>;
    /** What is saved, reading as the draft itself while the two differ only by the whitespace a save trims. */
    readonly stored: ComputedRef<string | undefined>;
}

// For a setting saved as `text.trim()`. The document editor's text ends in the gap after its last block, so the draft
// never equals what its own save wrote: measured raw, a finished save still read "Not saved yet" and its button stayed
// pressable, and 18 presses later the owner still did not know it had saved. Only ends are forgiven, never a change
// inside the text; the draft still follows a change made elsewhere while it holds nothing of its own.
export function useTrimmedDraft(saved: () => string | undefined, id?: string): TrimmedDraft {
    const draft = followedDraft(saved, (text, seeded) => text.trim() === seeded.trim(), id);
    const stored = computed(() => {
        const disk = saved();
        return disk !== undefined && draft.value.trim() === disk.trim() ? draft.value : disk;
    });
    return { draft, stored };
}
