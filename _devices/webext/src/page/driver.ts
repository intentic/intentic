// What only this extension runs in a page; the walk, reading, what a click is worth asking about, the click, the select, the
// typing, a stored secret's field and the keys are @intentic/browser/in-page's, which every browser an agent drives runs.
// Each helper is nested inside the function that uses it, since executeScript serializes and re-parses that function inside
// the page, where nothing else in this module exists.

// Runs inside the tab via chrome.scripting.executeScript, in the isolated world: same DOM as the page, separate JS
// heap, so neither side can see the other's variables. Refs live in window.intenticPageRefs, scoped to the
// document and dead on navigation, so a stale ref is refused rather than resolved to whatever now fills that slot.

declare global {
    interface Window {
        // markDocument's mark: present for as long as this document is.
        intenticDocumentMark?: string;
    }
}

// Marks the document an action is about to run in, and says where it is. The mark lives on the isolated world's
// window, which dies with the document, so the same mark read back after the action means the same document (a
// single-page app's route change keeps it), and another one means the page was replaced. An existing mark is kept,
// so two looks at one document always agree.
export interface DocumentMark {
    readonly url: string;
    readonly mark: string;
}

export const markDocument = (mark: string): DocumentMark => {
    window.intenticDocumentMark ??= mark;
    return { url: location.href, mark: window.intenticDocumentMark };
};
