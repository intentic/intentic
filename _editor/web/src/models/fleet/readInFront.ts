import { computed, watch } from "vue";
import { embedded } from "../../app/environments/nativeApp";
import { readerHere } from "../../workbench/browser-tab/readerHere";
import { onScreen } from "../../workbench/window/onScreen";

// WHEN THE CHAT IN FRONT COUNTS AS READ. A turn that ends under the reader's eyes is no news, so its card never says
// "Updated". Until 2026-12-26 "under their eyes" was the window being on screen, which one on a second monitor, or beside
// the editor somebody types in, always is, while the chime asks whether they are in the app (readerHere.ts). So the
// open chat's finish rang and marked itself read in the same moment, and the reader who came to see what had rung found
// a board with nothing to show for it. Both ask the same now, and what moved while they were away keeps its word for a
// moment once they are back, or it would go in the same frame as they arrive.

/** How long the chat in front keeps its unread word once the reader is back: enough to look up and find the card. */
export const BACK_FOR_MS = 8_000;

// Inside the phone app the app answers for who is looking, and it rings for its own news (browserTab.ts).
const reading = computed(() => onScreen.value && (readerHere.value || embedded()));

/** Calls `read` with the unread chat in front (`unread`, undefined for none) once the reader has it before them. */
export const readInFront = (unread: () => string | undefined, read: (id: string) => void): void => {
    let settling: ReturnType<typeof setTimeout> | undefined;
    watch([unread, reading] as const, ([id, here], [, wasHere]) => {
        clearTimeout(settling);
        if (id === undefined || !here) {
            return;
        }
        if (wasHere) {
            read(id);
            return;
        }
        settling = setTimeout(() => read(id), BACK_FOR_MS);
    });
};
