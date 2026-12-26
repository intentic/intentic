import { computed, type ComputedRef, ref, watch } from "vue";
import { activeSandboxId } from "../../app/storage/activeSandbox";
import { uuid } from "../../lib/uuid";
import { onScreen } from "../window/onScreen";

// Is the reader in the app right now: this window focused, or one of its popped-out panels. Stricter than onScreen,
// which a window visible on a second monitor answers yes to while the reader types elsewhere: a sound and a "finished
// while you were away" mark are for exactly that reader. Every window of the app answers for itself over a channel,
// so a chat popped out beside the main window does not read as the reader having left. Visible is onScreen's word, which
// in the desktop app includes the app's own on a window hidden in the tray.

type ReaderNote =
    // `sandbox`: the one that window shows; absent where it shows none.
    { readonly kind: `focus`; readonly id: string; readonly focused: boolean; readonly sandbox?: string | undefined } | { readonly kind: `roll` };

const id = uuid();

// whether this window has the reader's focus, one answer per document
const focusedHere = ref(false);
// the other windows of the app that say the reader is in them, each with the sandbox it shows
const focusedElsewhere = ref<ReadonlyMap<string, string | undefined>>(new Map());

export const readerHere: ComputedRef<boolean> = computed(() => focusedHere.value || focusedElsewhere.value.size > 0);

/**
 * Whether the reader is in a window showing this sandbox, whose board says what finished in it: `readerHere` is true in
 * a window on any other one, where nothing of it is on screen.
 */
export const readerIn = (sandbox: string | undefined): boolean =>
    (focusedHere.value && activeSandboxId.value === sandbox) || [...focusedElsewhere.value.values()].includes(sandbox);

const channel = window.BroadcastChannel === undefined ? undefined : new BroadcastChannel(`intentic.reader`);

const post = (note: ReaderNote): void => {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel has no targetOrigin.
    channel?.postMessage(note);
};

const say = (): void => post({ kind: `focus`, id, focused: focusedHere.value, sandbox: activeSandboxId.value });

const sync = (): void => {
    const focused = onScreen.value && document.hasFocus();
    if (focused) {
        // One window has the focus at a time, so whatever another window said last is over. Also what heals a claim a
        // crashed window never took back.
        focusedElsewhere.value = new Map();
    }
    if (focused !== focusedHere.value) {
        focusedHere.value = focused;
        say();
    }
};

/** The one entry point for a note from another window; exported for tests. */
export const receiveReaderNote = (note: ReaderNote): void => {
    if (note.kind === `roll`) {
        say();
        return;
    }
    const known = focusedElsewhere.value.has(note.id);
    if (note.focused ? known && focusedElsewhere.value.get(note.id) === note.sandbox : !known) {
        return;
    }
    const next = new Map(focusedElsewhere.value);
    if (note.focused) {
        next.set(note.id, note.sandbox);
    } else {
        next.delete(note.id);
    }
    focusedElsewhere.value = next;
};

window.addEventListener(`focus`, sync);
// Read a beat later: focus moving into one of this page's own frames (the preview, an extension) blurs the window first
// and only then settles where hasFocus() can see it.
window.addEventListener(`blur`, () => setTimeout(sync, 0));
document.addEventListener(`visibilitychange`, sync);
watch(onScreen, sync);
// The window the reader is in moved to another sandbox.
watch(activeSandboxId, () => (focusedHere.value ? say() : undefined));
window.addEventListener(`pagehide`, () => post({ kind: `focus`, id, focused: false }));
channel?.addEventListener(`message`, (event: MessageEvent<ReaderNote>) => receiveReaderNote(event.data));
sync();
post({ kind: `roll` });
