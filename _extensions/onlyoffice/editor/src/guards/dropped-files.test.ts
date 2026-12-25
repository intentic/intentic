// SPDX-License-Identifier: AGPL-3.0-only
import { leaveDroppedFiles } from "./dropped-files.js";

// ONLYOFFICE's own answer to a drag over a document that only opens to be read, and what reaches it.

const dragged = (type: string, types: readonly string[]): Event =>
    Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer: { types, dropEffect: `copy` } });

test(`files held over the editor never reach it, and anything else does`, () => {
    const heard: string[] = [];
    const refuse = (event: Event): void => {
        heard.push(event.type);
        event.preventDefault();
    };
    for (const type of [`dragenter`, `dragover`, `drop`]) {
        document.addEventListener(type, refuse);
    }
    // Applied again and again while the editor boots.
    leaveDroppedFiles(window);
    leaveDroppedFiles(window);
    for (const type of [`dragenter`, `dragover`, `drop`]) {
        const files = dragged(type, [`Files`]);
        document.body.dispatchEvent(files);
        expect(files.defaultPrevented).toBe(false);
    }
    expect(heard).toEqual([]);
    const words = dragged(`dragover`, [`text/plain`]);
    document.body.dispatchEvent(words);
    expect(words.defaultPrevented).toBe(true);
});
