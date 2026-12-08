import { UI_BASE } from "@intentic/ui/text-size";

/* THE RAIL'S WIDTH, written down once: a 36px tile (railFrame.ts) with 9px of the rail's wash either side, about what
   the glyph keeps inside its tile, so plate and column share one inset. At 6px (until 2026-12-04) a tile's plate and its
   corner badge sat against the page's edge and the rail read cramped; the 9px stayed when the tile came down from 38px
   (2026-12-08), so the rail narrowed without crowding. One size for every desktop rail; a phone draws its own
   (phoneRailFrame). */
export const ICON_RAIL_WIDTH_REM = 3.375;
// On screen the rail is drawn at the app's base (tokens.css `--ui-base`) and not at the reader's text size (railFrame.ts).
export const ICON_RAIL_SCREEN_PX = ICON_RAIL_WIDTH_REM * 16 * UI_BASE;
