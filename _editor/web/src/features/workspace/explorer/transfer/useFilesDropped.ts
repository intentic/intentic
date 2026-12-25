import { onScopeDispose, ref } from "vue";
import { filesOffered, watchDragSource } from "./dragSource";

// FILES OF THE OS'S OVER A SURFACE, and let go there: the whole surface takes them, whatever becomes of them (an upload,
// useRootDrop.ts; a tab each, local/browser/LocalBrowser.vue).

export interface FilesDropped {
    // Whether this surface takes files at all. One that doesn't answers with the no-drop cursor and draws no hint.
    readonly accepts: () => boolean;
    // What was let go, in the event itself: the drop's items are gone once it returns.
    readonly take: (files: DataTransfer) => void;
}

export const useFilesDropped = ({ accepts, take }: FilesDropped) => {
    // The hint drawn over the surface while files are over it; an enter/leave depth stops the crossing of child elements
    // from flickering it off.
    const dragging = ref(false);
    let depth = 0;
    const reset = (): void => {
        depth = 0;
        dragging.value = false;
    };
    // Always taken, so the platform never opens a dropped file in place of the page (and its unsaved edits with it).
    const onDragOver = (event: DragEvent): void => {
        event.preventDefault();
        if (event.dataTransfer !== null && filesOffered(event)) {
            event.dataTransfer.dropEffect = accepts() ? `copy` : `none`;
        }
    };
    // Taken here as well as in the dragover: files that come over an element and are let go before they move again are
    // only offered to it by this, and Chromium drops nothing where that was not taken.
    const onDragEnter = (event: DragEvent): void => {
        if (!filesOffered(event)) {
            return;
        }
        onDragOver(event);
        if (accepts()) {
            depth += 1;
            dragging.value = true;
        }
    };
    const onDragLeave = (): void => {
        depth -= 1;
        if (depth <= 0) {
            reset();
        }
    };
    const onDrop = (event: DragEvent): void => {
        event.preventDefault();
        const files = filesOffered(event);
        reset();
        if (event.dataTransfer !== null && files && accepts()) {
            take(event.dataTransfer);
        }
    };

    // Who started a drag (dragSource.ts), so an image or a link dragged inside the page is never read as files.
    const unwatchDragSource = watchDragSource();
    // A row's own drop stops propagation; the window resets in the capture phase, before that, so the hint never sticks.
    window.addEventListener(`drop`, reset, true);
    window.addEventListener(`dragend`, reset, true);
    onScopeDispose(() => {
        unwatchDragSource();
        window.removeEventListener(`drop`, reset, true);
        window.removeEventListener(`dragend`, reset, true);
    });

    return { dragging, onDragEnter, onDragOver, onDragLeave, onDrop };
};
