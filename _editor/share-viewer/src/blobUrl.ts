import { onBeforeUnmount } from "vue";

// A decrypted file's address in this page, for an <img>, a <video> or an <audio>; given back when the view goes, so a
// long visit through a folder does not keep every file it showed alive.
export const useBlobUrls = (): ((bytes: Uint8Array, type: string) => string) => {
    const made: string[] = [];
    onBeforeUnmount(() => {
        for (const url of made) {
            URL.revokeObjectURL(url);
        }
    });
    return (bytes, type) => {
        // SAFETY: the bytes were opened by this page into an ordinary ArrayBuffer (open.ts), never a SharedArrayBuffer.
        const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
        made.push(url);
        return url;
    };
};
