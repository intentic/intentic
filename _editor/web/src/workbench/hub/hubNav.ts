import type { ViewBadge } from "@intentic/extension-api";
import type { IconName } from "@intentic/ui";

/* <HubLayout>'s row model, in a plain module for the reason <NavRail>'s own group model lives in one (see navRail.ts). */
export interface HubTab {
    /** The `:tab` route param this row selects, and what marks it current. A row with parts is no route: this is its key. */
    readonly slug: string;
    readonly label: string;
    /** The name at the head of a phone's screen, for a page whose own is cut off there; absent, the label. */
    readonly short?: string | undefined;
    /** Every row carries one. */
    readonly icon: IconName;
    /** The trailing chip, in the same shape the rail's tiles use, so a count, a glyph and a tone mean the same thing on both surfaces. */
    readonly badge?: ViewBadge | undefined;
    /** Whether the section takes the wide column (<SplitView>'s `wide`): a drawing or a grid, never a list of settings. */
    readonly wide?: boolean | undefined;
    /**
     * The sections this one row stands for, in tab order: drawn as tabs above whichever of them is open, the row current
     * while any is. The row opens the first. Never empty; a row left with nothing to open leaves the index instead.
     */
    readonly parts?: readonly HubTab[] | undefined;
    /**
     * Pages opened from inside this row's section: an address each, under this row in the index, with no row and no tab
     * of their own. The hub draws the way back to the section they were opened from.
     */
    readonly pages?: readonly HubTab[] | undefined;
}

/** The sections a row's own press and tabs open: its parts, or the row itself. */
export const hubRowParts = (row: HubTab): readonly HubTab[] => row.parts ?? [row];

/** Every section drawn under a row: what it opens, and the pages opened from inside that. */
export const hubRowSections = (row: HubTab): readonly HubTab[] => [...hubRowParts(row), ...(row.pages ?? [])];

/** The row a section is drawn under, if any row holds it. */
export const hubRowOf = (rows: readonly HubTab[], slug: string): HubTab | undefined =>
    rows.find((row) => hubRowSections(row).some((section) => section.slug === slug));

/** What the rows a narrow pane does not show have to say, folded into the one mark its section switcher carries. */
type HubElsewhere = { readonly tone: `info` | `warning` | `danger` } | { readonly running: string };

// Most pressing first: the mark wears the worst of what is waiting, so a broken section is never told as a count.
const PRESSING = [`danger`, `warning`, `info`] as const;

/**
 * The news behind the rows other than the open one: the most pressing tone among their chips, else the first run in
 * flight behind one of them, else nothing. A neutral count is an inventory with nothing owed, so it raises no mark.
 */
export const hubNewsElsewhere = (rows: readonly HubTab[], openSlug: string | undefined): HubElsewhere | undefined => {
    const others = rows.filter((row) => row.slug !== openSlug).flatMap((row) => (row.badge === undefined ? [] : [row.badge]));
    const owed = new Set(others.filter((badge) => (badge.count ?? 0) > 0 || badge.mark !== undefined).map((badge) => badge.tone ?? `info`));
    const tone = PRESSING.find((each) => owed.has(each));
    if (tone !== undefined) {
        return { tone };
    }
    const running = others.find((badge) => badge.running !== undefined)?.running;
    return running === undefined ? undefined : { running };
};
