import { ICON_RAIL_WIDTH_REM } from "../../workbench/window/iconRailWidth";

// The rail's measures as the custom properties its stylesheet reads (iconRail.css), for the shell to set on its grid: one
// table for every shell that draws a rail, so a tile in a window on a folder is the tile the sandbox shell draws. Rail
// measures divide out --ui-text-scale: chrome doesn't grow with the reader's text size, only with the app's base (tokens.css).
const rail = (value: string): string => `calc(${value} / var(--ui-text-scale))`;

export const railFrame = () => ({
    "--icon-rail-width": rail(`${ICON_RAIL_WIDTH_REM}rem`),
    // 36px plates (38px until 2026-12-08, when the owner asked for a slightly more compact rail): every measure below
    // came down with the tile, so the rail keeps its proportions and only takes less room.
    "--icon-rail-tile-size": rail(`2.25rem`),
    // A picture (the sandbox's logo at the top, the account's avatar at the foot, the others' avatars beside them) is
    // filled edge to edge where a glyph is a line drawing, so it is drawn smaller than the tile: 26px, between the 19px
    // glyph and the 36px plate, so it weighs what a glyph does rather than standing out as the largest thing here.
    "--icon-rail-picture-size": rail(`1.625rem`),
    "--icon-rail-divider-width": rail(`1.875rem`),
    // 6px between tiles, so a tile and the one under it are 42px apart (46px before).
    "--icon-rail-gap": rail(`0.375rem`),
    "--icon-rail-padding": rail(`0.625rem`),
    // The page's corners where it meets the rail (iconRail.css `.icon-rail-page`).
    "--icon-rail-round": rail(`1rem`),
    // A 19px glyph in the 36px tile: about 9px of plate either side, enough to read as a tile without a slab of colour.
    "--icon-rail-glyph-size": rail(`1.1875rem`),
    // The type size every corner mark is drawn from: a 1.6em plate on the chip, a 1.1em glyph on a bare mark. 9.5px,
    // down from 10px with the tile, so a count keeps its weight against the glyph it sits on.
    "--icon-rail-mark-size": rail(`0.59375rem`),
});

// THE PHONE'S RAIL (MobileRail.vue): the same column at a finger's size rather than a pointer's. The width is the 64px
// the desktop rail once had, and the tiles take the room its padding held: 52px plates with 6px either side, glyphs
// 28px, since on a phone the icon is the whole label (no tooltip ever opens) and has to read at a glance.
export const phoneRailFrame = () => ({
    "--icon-rail-width": rail(`4rem`),
    "--icon-rail-tile-size": rail(`3.25rem`),
    "--icon-rail-picture-size": rail(`2.75rem`),
    "--icon-rail-divider-width": rail(`2.25rem`),
    "--icon-rail-gap": rail(`0.25rem`),
    "--icon-rail-padding": rail(`0.5rem`),
    "--icon-rail-glyph-size": rail(`1.75rem`),
    "--icon-rail-mark-size": rail(`0.6875rem`),
});
