/* WHERE IN THE APP, AND WHICH OF ITS COMMANDS (2026-12-15). A click's address said which page it was on (the route
   pattern, router/routePattern.ts) but not where on it: a rail tile was told from a chat's press only by its localized
   label, and a press in the side panel carried the page's path. Nor could anyone read which commands are run. These are
   the words analytics may use to say so, and every one is a word the product itself wrote, so none can carry anything
   a workspace named:

   - `data-area` on the shell's regions and the kit's overlays names the region a click was in, from AREAS below. Any
     other value is masked (replayPrivacy.ts `attributeMask`), and analytics.ts stamps the innermost region on the event as
     `area` (clickPlace.ts).
   - `data-tile` on a rail tile names the view it opens: one of the product's own places, or `extension` for a view an
     owner wrote or installed. Stamped as `tile`.
   - `command_run` names the command a person ran from the palette, a key chord or a menu (commandWord below): a built-in's
     fixed id, a first-party extension's declared one, the family of one whose id holds a name (`project.focus`,
     `view.extension`), and `extension` for a command any other extension contributes.

   The tables that define the product's names sit above this layer (the views, the settings sections, the commands), so
   router/routePattern.ts builds ProductWords from them and main.ts hands it in. */

/** The product's own names, as predicates over a value seen in the app. */
export interface ProductWords {
    /** A place the product names: a core section or view, a first-party extension's view, a tile of the rail's own table. */
    readonly place: (id: string) => boolean;
    /** A section or part of the sandbox's settings, its hub or the account's. */
    readonly section: (slug: string) => boolean;
    /** A command the product declares under this owner: a built-in's fixed id, or one a first-party extension's manifest declares. */
    readonly command: (owner: string, command: string) => boolean;
}

/** Before anything is handed in, and in a test that names none: no value is the product's. */
export const NO_PRODUCT_WORDS: ProductWords = { place: () => false, section: () => false, command: () => false };

/** The shell's regions and the kit's overlays, the whole set `data-area` may name. */
export const AREAS: ReadonlySet<string> = new Set([
    // The rail, folded or unrolled, a phone's and a local window's.
    `rail`,
    // A bar across the screen: Intentic OS's, a phone's sandbox bar.
    `bar`,
    // The open view's own body.
    `main`,
    // The column of things opened beside the page.
    `side-panel`,
    // A chat, wherever it stands: beside the page, popped out, Home's own, the tucked chat's pill.
    `chat`,
    `terminal`,
    // The command palette and go-to-anything.
    `palette`,
    // A phone's Menu page.
    `mobile-menu`,
    `notifications`,
    // The kit's overlays (_editor/ui): a centred box, a phone's sheet, a menu, a panel hung off a control.
    `dialog`,
    `sheet`,
    `menu`,
    `popover`,
]);

/** What a view or a command the product does not name is reported as: an extension an owner wrote or installed. */
export const EXTENSION = `extension`;

// The tiles that open no view of their own, and a local window's sections (local/LocalShell.vue), which the view
// tables do not hold.
const TILE_WORDS: ReadonlySet<string> = new Set([`more`, `new-agent`, `capabilities`, `repair`, `sandbox-setup`, `passwords`]);

/** A `data-area` value as analytics may keep it: one of AREAS, or undefined. */
export const areaWord = (value: string): string | undefined => (AREAS.has(value) ? value : undefined);

/** A `data-tile` value as analytics may keep it: a place the product names, or EXTENSION. */
export const tileWord = (value: string, words: ProductWords): string => (value === EXTENSION || TILE_WORDS.has(value) || words.place(value) ? value : EXTENSION);

/** How a person ran a command: `command_run`'s `via`. */
export type CommandVia = `palette` | `keyboard` | `menu`;

/**
 * A command as `command_run` reports it. A command the product declares is its own id. The shell's commands with a name
 * in their id are reported by family: `view.<place>` for a destination the product names (its activation key dropped,
 * since a repository-scoped view's key is a repository), `view.settings` and `view.sandbox` for a section the product
 * does not name, `view.extension` for an owner's view, `project.focus` for any one project. Any other built-in is
 * `builtin`, and a command any extension but a first-party one contributes is `extension`.
 */
export const commandWord = (owner: string, command: string, words: ProductWords): string => {
    if (words.command(owner, command)) {
        return command;
    }
    if (owner !== `builtin`) {
        return EXTENSION;
    }
    const [family, place, ...rest] = command.split(`.`);
    if (family === `view` && place !== undefined) {
        if (place === `settings` || place === `sandbox`) {
            return rest.length === 1 && words.section(rest[0] ?? ``) ? command : `view.${place}`;
        }
        return words.place(place) ? `view.${place}` : `view.${EXTENSION}`;
    }
    return family === `project` ? `project.focus` : `builtin`;
};
