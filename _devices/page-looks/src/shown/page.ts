import { watchShown } from "./shown.js";

// The script of it, in every document of a tab's and every frame of one, in a world the page cannot reach (the app's
// browser/engine/shown.rs).

interface Link {
    /** The app's ear: bound once the document is there. */
    intenticShownSay?: (word: string) => void;
    /** It is there now, and knows this document by `frame`. */
    intenticShownHeard?: (frame: string) => void;
}
// SAFETY: this world's own globals, each put there by the app that runs this script or by this file.
const link = globalThis as unknown as Link;

let frame = ``;
const again = watchShown(document, (shown) => link.intenticShownSay?.(JSON.stringify({ frame, shown })));
link.intenticShownHeard = (own) => {
    frame = own;
    again();
};
