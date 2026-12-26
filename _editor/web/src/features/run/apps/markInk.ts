import type { AppMark } from "@intentic/sandbox-contract/schemas/native-apps";

// HOW A PROGRAM'S GLYPH STANDS ON ITS TILE, wherever it is drawn: by AppMark.vue, and as a picture for a page that cannot
// fetch it (pinnedApps.ts).

/** Its part of the tile, side to side. */
export const MARK_SHARE = 0.56;

/** White on the tile's colour, or near-black where the mark says white would not read. */
export const markInk = (mark: Pick<AppMark, `dark`>): string => (mark.dark === true ? `rgb(0 0 0 / 0.78)` : `#ffffff`);
