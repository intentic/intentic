// Shared markup reading for the rules over Vue templates: one blanking pass, tag walk and site-comment lookup, so a fix
// reaches all of them at once. Works on a bare checkout, no node_modules or parser, since checks run before `pnpm install`.
import { blank as blankMarkup, tags } from "../../../_shared/extension-ui/check/scan.mjs";
import { allowingLine } from "./allow.mjs";

// The pure markup walk lives with the kit (`_shared/extension-ui/check/scan.mjs`), whose published checker judges
// extensions built outside this repository by the same reading; the repository's gates take it from there.

export { classesOf, classWordsOf, tags, VOID } from "../../../_shared/extension-ui/check/scan.mjs";

// The last file's scan is kept: the template rules each ask for it, one file after another.
let blanked = [];
export const blank = (source) => {
    if (blanked[0] !== source) {
        blanked = [source, blankMarkup(source)];
    }
    return blanked[1];
};

/** A finding the kit's own checker anchors `path:line` (`{ at, why }`), as a rule answers one. */
export const located = ({ at: where, why }) => ({ line: Number(where.slice(where.lastIndexOf(`:`) + 1)), why });

// The index of the tag whose markup holds `offset` in a blanked scan, or undefined when it sits outside every tag.
const tagHolding = (scan, offset) => {
    for (const { index, end } of tags(scan)) {
        if (index > offset) {
            return undefined;
        }
        if (offset < end) {
            return index;
        }
    }
    return undefined;
};

/**
 * The line of the `allow(<check>): <reason>` comment that excuses the finding at `offset` of `source` (lib/allow.mjs),
 * or undefined: above its line, or above the tag whose attributes hold it, since markup has no room for a comment
 * between attributes. `scan` is the blanked markup; without it only the line is read.
 */
export const excusingLine = (source, scan, offset, check) => {
    const lines = source.split(`\n`);
    const lineOf = (index) => source.slice(0, index).split(`\n`).length;
    const tag = scan === undefined ? undefined : tagHolding(scan, offset);
    return allowingLine(lines, lineOf(offset), check) ?? (tag === undefined ? undefined : allowingLine(lines, lineOf(tag), check));
};
