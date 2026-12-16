import { computed, type ComputedRef, ref, watch } from "vue";
import { messageOr } from "../../composables/useAsyncAction.js";
import { t } from "../../i18n/index.js";
import { dropHeldWrite, type HeldWriteOptions, heldWriteOf, holdWrite, sendHeldWrite, watchHeldWrite } from "../../composables/heldWrites.js";

// Save-timing state machine, no DOM: ships on `@intentic/ui/markdown-document` so tests reach it without a component.
// Reading a document must never write it; `stored` is the caller's copy of what disk says, so writing only happens when
// the text actually differs from it.
//
// Under `auto`, a document given a key (`held`) hands its waiting write to the kit (composables/heldWrites.ts) rather than keeping
// it in a timer of its own: the surface going sends it from there, leaving the page sends it, and a refusal is kept with
// the text it refused, for the next surface opened on the key, or said as a receipt when none is open.

/** `auto` writes on a debounce and on the way out: right for a document that IS the file. */
export type SavePolicy = "auto" | "explicit" | "none";

export interface SaveDraftInput {
    policy: () => SavePolicy;
    /** The document as it stands right now. */
    text: () => string;
    /** The document as it stands on disk, or undefined when the caller does not track it. */
    stored: () => string | undefined;
    /** Is a write in flight. */
    saving: () => boolean;
    /** Write this text, for a document that does not hand its writes to the kit (`held`). */
    write: (text: string) => void;
    /** Whether the text may be written at all; false (over a cap) holds every write back. Absent: always. */
    fits?: () => boolean;
    /** The document's key and its write, for an `auto` document whose writes the kit holds. */
    held?: DocumentHeld;
}

/** An `auto` document's writes, held by the kit under its key rather than by the surface. */
export interface DocumentHeld {
    /** Names the document (`automations/<id>/prompt`); undefined holds nothing. */
    readonly key: () => string | undefined;
    readonly options: HeldWriteOptions<string>;
}

export interface SaveDraft {
    /** Does what is on screen differ from disk. False whenever the caller has not said what disk holds. */
    dirty: ComputedRef<boolean>;
    /** The one status vocabulary: `Unsaved` · `Not saved yet` · `Saving…` · `Saved` · a refusal · nothing. */
    status: ComputedRef<string>;
    /** Why the last held write was refused, until the next change; it stands in the status. */
    failure: ComputedRef<string | undefined>;
    /** The text a held write still carries, or kept when refused: what a surface opened on the key puts back. */
    kept: () => string | undefined;
    /** The document changed. Schedules a write under `auto`, and nothing under the other two. */
    touched: () => void;
    /** Write it now, unless we know nothing changed. */
    commit: () => void;
    /** The surface is going away: the last sentence is written, under `auto` only. */
    leave: () => void;
}

// Long enough that a sentence is one write, not fifteen; short enough to never race the timer on the way out.
export const SAVE_AFTER_MS = 700;

// The one status line. "Saved" is a recent event, not a standing fact: matching disk because nothing changed isn't
// "saved", so it is set only on a finished write.
const useSaveStatus = (
    policy: () => SavePolicy,
    saving: ComputedRef<boolean>,
    failure: ComputedRef<string | undefined>,
    dirty: ComputedRef<boolean>,
): ComputedRef<string> => {
    const justSaved = ref(false);
    watch(saving, (now, before) => {
        if (before && !now) {
            justSaved.value = true;
        }
    });
    watch(dirty, (now) => {
        if (now) {
            justSaved.value = false;
        }
    });
    return computed<string>(() => {
        if (policy() === `none`) {
            return ``;
        }
        if (saving.value) {
            return t(`ui.status.saving`);
        }
        if (failure.value !== undefined) {
            return failure.value;
        }
        if (dirty.value) {
            // Two promises: `auto` is about to write it, `explicit` won't until told; conflating them costs a prompt.
            return policy() === `auto` ? t(`ui.markdownDocument.unsaved`) : t(`ui.markdownDocument.notSavedYet`);
        }
        return justSaved.value ? t(`ui.markdownDocument.saved`) : ``;
    });
};

export const useSaveDraft = (input: SaveDraftInput): SaveDraft => {
    const dirty = computed(() => {
        const disk = input.stored();
        return disk !== undefined && input.text() !== disk;
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    const fits = (): boolean => input.fits?.() !== false;

    // The key the kit holds this document's writes under: `auto` only, since the other two write when told.
    const heldKey = (): string | undefined => (input.policy() === `auto` ? input.held?.key() : undefined);
    const record = () => {
        const key = heldKey();
        return key === undefined ? undefined : heldWriteOf<string>(key);
    };
    if (input.held !== undefined) {
        watchHeldWrite(heldKey);
    }
    const saving = computed(() => input.saving() || record()?.state === `saving`);
    const failure = computed(() => {
        const held = record();
        return held?.state === `failed` ? messageOr(held.error, input.held?.options.failed() ?? ``) : undefined;
    });

    // Writes unless we know nothing changed. Without `stored`, the caller hasn't said what disk holds, so the request
    // always goes through — which is what makes `none` work: the caller decides.
    const commit = (): void => {
        clearTimeout(timer);
        timer = undefined;
        const disk = input.stored();
        if ((disk !== undefined && input.text() === disk) || !fits()) {
            return;
        }
        const key = heldKey();
        if (key !== undefined && input.held !== undefined) {
            holdWrite(key, input.text(), input.held.options, 0);
            void sendHeldWrite(key);
            return;
        }
        input.write(input.text());
    };

    const touched = (): void => {
        clearTimeout(timer);
        timer = undefined;
        if (input.policy() !== `auto`) {
            return;
        }
        const changed = input.text() !== input.stored() && fits();
        const key = heldKey();
        if (key !== undefined && input.held !== undefined) {
            // Typed back to what disk holds (or past the cap): nothing to write, and a refusal kept there is moot.
            if (changed) {
                holdWrite(key, input.text(), input.held.options, SAVE_AFTER_MS);
            } else {
                dropHeldWrite(key);
            }
            return;
        }
        if (changed) {
            timer = setTimeout(commit, SAVE_AFTER_MS);
        }
    };

    // Every way out (unmount, route change) reaches here. Flushes only under `auto`; under `explicit` the reader chose
    // not to save, and writing it anyway would be the surprise that policy avoids. A held write is sent by the kit, so
    // what it comes to is the kit's to keep, not this surface's.
    const leave = (): void => {
        clearTimeout(timer);
        timer = undefined;
        if (input.policy() !== `auto`) {
            return;
        }
        const key = heldKey();
        if (key === undefined) {
            commit();
        } else {
            void sendHeldWrite(key);
        }
    };

    const status = useSaveStatus(input.policy, saving, failure, dirty);

    return { dirty, status, failure, kept: () => record()?.draft, touched, commit, leave };
};
