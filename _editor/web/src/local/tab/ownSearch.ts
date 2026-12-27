import { isApplePlatform } from "@intentic/ui/keys";

/* THE SEARCH A VIEWER HAS OF ITS OWN: a file's lines and a PDF's pages are only there where they are looked at, so the
   engine's own find in page would not see the rest. Pressed in the page, Ctrl+F is theirs already; from the address bar or
   the browser's menu the app asks this page first (browser/find.rs). */

/** What the app asks with, in a script that shares this page's document and none of its names. Taken is answered yes. */
export const ASKS = `intentic-search`;

const VIEWERS = `.monaco-editor .native-edit-context, .monaco-editor textarea.inputarea, .pdf-reader`;

/** Has the viewer in `page` that has a search put it up, and says whether there was one. */
export const ownSearch = (page: ParentNode = document): boolean => {
    const viewer = page.querySelector<HTMLElement>(VIEWERS);
    if (viewer === null) {
        return false;
    }
    viewer.focus();
    const isMac = isApplePlatform();
    // The code editor goes by the key's number.
    const chord = { key: `f`, code: `KeyF`, keyCode: 70, ctrlKey: !isMac, metaKey: isMac };
    return !viewer.dispatchEvent(new KeyboardEvent(`keydown`, { ...chord, bubbles: true, cancelable: true }));
};
