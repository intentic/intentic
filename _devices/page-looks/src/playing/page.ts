import { type Does, Playing, type Plays } from "./playing.js";

// THE SCRIPT OF WHAT PLAYS, in every document of a tab's and every frame of one, in a world the page cannot reach
// (the app's browser/engine/playing.rs). The page's own world hands it one thing nobody else has, as the document begins.

/** What the page's own world hands that by, once. */
const HANDED = `intentic-playing`;

interface Link {
    /** The app's ear: bound once the document is there. */
    intenticPlayingSay?: (word: string) => void;
    /** It is there now, and knows this document by `frame`. */
    intenticPlayingHeard?: (frame: string) => void;
    intenticPlayingDo?: (asked: Does) => void;
}
// SAFETY: this world's own globals, each put there by the app that runs this script or by this file.
const link = globalThis as unknown as Link;

let frame = ``;
const playing = new Playing(
    (plays: Plays | undefined) => link.intenticPlayingSay?.(JSON.stringify({ frame, plays: plays ?? null })),
    (small) => link.intenticPlayingSay?.(JSON.stringify({ frame, small })),
);
link.intenticPlayingHeard = (own) => {
    frame = own;
    playing.again();
};
link.intenticPlayingDo = (asked) => playing.does(asked);

addEventListener(
    HANDED,
    (event) => {
        event.stopImmediatePropagation();
        const hands = (event as MouseEvent).relatedTarget;
        if (hands !== null) {
            playing.handed(hands);
        }
    },
    { capture: true, once: true },
);
playing.listen();
