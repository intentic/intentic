// Saves a decrypted file under its own name: the bytes go from memory to the browser's download, never back through
// the share host.
export const saveBytes = (name: string, type: string, bytes: Uint8Array): void => {
    // SAFETY: the bytes were opened by this page into an ordinary ArrayBuffer (open.ts), never a SharedArrayBuffer.
    const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: type === `` ? `application/octet-stream` : type }));
    const anchor = document.createElement(`a`);
    anchor.href = url;
    anchor.download = name;
    anchor.rel = `noopener`;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    // The click has handed the URL to the download by the next task; a phone's browser may still be reading it a moment later.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
};
