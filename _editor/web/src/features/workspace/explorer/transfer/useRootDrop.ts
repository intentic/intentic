import { useUploadQueue } from "../../files/upload/useUploadQueue";
import { useFilesDropped } from "./useFilesDropped";

// THE FLOOR OF A FILE SURFACE: OS files dropped anywhere on it that no row, tile or crumb took for itself land in one
// folder, the one its explorer is rooted at. Rows and the home's tiles take their own drops and stop them there; this
// catches the rest, which on an empty folder is every drop there is. The workspace's desktop wears it, and so does a
// desktop window on a folder of this computer (local/LocalFiles.vue): a surface without it refuses whatever misses a row.

export interface RootDropOptions {
    // Where a drop no row took lands.
    readonly targetDir: () => string;
    // Whether this surface takes files at all. One that doesn't answers with the no-drop cursor and draws no hint.
    readonly accepts?: () => boolean;
    // The last word, at the drop itself: true refuses it (the workspace's read-only tier, which says why as it refuses).
    readonly refuse?: () => boolean;
}

export const useRootDrop = (options: RootDropOptions) => {
    const { enqueueFromDataTransfer } = useUploadQueue();
    const { dragging, onDragEnter, onDragOver, onDragLeave, onDrop } = useFilesDropped({
        accepts: options.accepts ?? ((): boolean => true),
        take: (files) => {
            // Synchronous: webkitGetAsEntry needs the drop's items alive, and the queue shows its scan at once.
            if (options.refuse?.() !== true) {
                enqueueFromDataTransfer(options.targetDir(), files);
            }
        },
    });
    return { rootDragging: dragging, onRootDragEnter: onDragEnter, onRootDragOver: onDragOver, onRootDragLeave: onDragLeave, onRootDrop: onDrop };
};
