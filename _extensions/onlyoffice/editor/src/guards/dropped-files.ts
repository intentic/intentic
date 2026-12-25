// SPDX-License-Identifier: AGPL-3.0-only

// Files from another program held over the editor, whose own handlers refuse them all in a document that only opens to be
// read: "no drop here", with the event cancelled, so the browser never gets to do with them what it does on any page.

const DRAGGED = [`dragenter`, `dragover`, `drop`];

const heard = new WeakSet<Document>();

// Leaves files held over the frame to the browser, before the editor hears of them.
export const leaveDroppedFiles = (win: Window): void => {
    // A frame that loads is given another document and loses its listeners, on the window it had.
    if (heard.has(win.document)) {
        return;
    }
    heard.add(win.document);
    for (const type of DRAGGED) {
        win.addEventListener(
            type,
            (event) => {
                // SAFETY: only drag events have these names.
                if ((event as DragEvent).dataTransfer?.types.includes(`Files`) === true) {
                    event.stopImmediatePropagation();
                }
            },
            true,
        );
    }
};
