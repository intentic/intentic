import type { MenuItem } from "primevue/menuitem";
import type { IconName } from "../../icons/iconSets.js";

/* WHAT A MENU HOLDS, AND HOW IT STAYS SHORT. A menu is opened to do something to the thing under the pointer, now. So:
 *
 * - ACTS, NOT SETTINGS. What stays set after the press (a posture, an account, a level of notice) has a
 *   screen of its own, and the menu has at most one row leading there.
 * - THE VERBS EVERY THING HAS STAND SIDE BY SIDE at its top (`quickRow`): rename, copy, share, delete, each a glyph over
 *   its word, in the same order wherever they are. Five rows of a list become one line a hand learns.
 * - WHAT GROWS WITH THE READER'S OWN THINGS IS ONE ROW (`foldRows`): accounts, sandboxes, versions, monitors.
 * - WHAT WOULD DO NOTHING IS LEFT OUT, not greyed. A greyed row is for a press that is only held for a moment.
 *
 * About seven lines is what is read at a glance; `menuPresses` is how a test counts and finds them. */

/** The most `quickRow` holds: past it the words under the glyphs are cut. */
export const QUICK_MOST = 5;

/** Presses standing side by side as one line of the menu, each its glyph over its word. One alone is an ordinary row. */
export const quickRow = (presses: readonly MenuItem[]): MenuItem[] => (presses.length < 2 ? [...presses] : [{ quick: presses }]);

/** The presses of a line that is one of `quickRow`'s. */
export const quickOf = (item: MenuItem): readonly MenuItem[] | undefined => item[`quick`] as readonly MenuItem[] | undefined;

/** Rows behind one that names them, opened beside it. Fewer than `least` stand as they are: a press more is worse than a row more. */
export const foldRows = (under: { readonly label: string; readonly icon?: IconName }, rows: readonly MenuItem[], least = 2): MenuItem[] =>
    rows.length < least ? [...rows] : [{ ...under, items: [...rows] }];

/** The groups that have rows, a rule between them: almost every row is conditional, and a rule written beside one would stand under nothing. */
export const menuGroups = (...groups: readonly (readonly MenuItem[])[]): MenuItem[] =>
    groups.filter((group) => group.length > 0).flatMap((group, at) => (at === 0 ? [...group] : [{ separator: true }, ...group]));

/** Every press a menu offers, wherever it stands in it: in a line, in the strip over them or behind a row. */
export const menuPresses = (items: readonly MenuItem[]): MenuItem[] =>
    items.flatMap((item) => (item.separator === true ? [] : menuPressesOf(item)));
const menuPressesOf = (item: MenuItem): MenuItem[] => {
    const within = quickOf(item) ?? item.items;
    return within === undefined || within.length === 0 ? [item] : menuPresses(within);
};
