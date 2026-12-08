// ShareBar.astro's two buttons. Every network is a plain link in the HTML and works without this; the script adds what
// needs the browser: copying the address, and the system's own share sheet on a touch device that has one (there it is
// the way people post, and the row of networks is the fallback).

const COPIED_FOR_MS = 2000;

const wire = (bar: HTMLElement): void => {
    const { url, title, text } = bar.dataset;
    if (url === undefined) {
        return;
    }
    const status = bar.querySelector<HTMLElement>("[data-share-status]");
    const copy = bar.querySelector<HTMLButtonElement>("[data-share-copy]");
    const copyLink = (): void => {
        if (copy === null) {
            return;
        }
        const label = copy.dataset.label ?? "";
        const copied = copy.dataset.copied ?? "";
        void navigator.clipboard.writeText(url).then(() => {
            copy.textContent = copied;
            if (status !== null) {
                status.textContent = copied;
            }
            window.setTimeout(() => {
                copy.textContent = label;
            }, COPIED_FOR_MS);
        });
    };
    copy?.addEventListener("click", copyLink);

    const native = bar.querySelector<HTMLButtonElement>("[data-share-native]");
    if (native !== null && "share" in navigator && window.matchMedia("(pointer: coarse)").matches) {
        native.hidden = false;
        native.addEventListener("click", () => {
            navigator.share({ url, title, text }).catch((error) => {
                // A dismissed sheet rejects with AbortError: the reader changed their mind. Any other refusal (no
                // share target, a blocked permission) still leaves them wanting the link, so it goes to the clipboard.
                if (error instanceof DOMException && error.name === "AbortError") {
                    return;
                }
                copyLink();
            });
        });
    }
};

export const startShare = (): void => {
    for (const bar of document.querySelectorAll<HTMLElement>("[data-share]")) {
        wire(bar);
    }
};
