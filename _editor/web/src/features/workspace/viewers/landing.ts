import { clamp } from "@intentic/base/format";
import { lessMotion } from "@intentic/ui/motion";
import type { LineJump } from "../../../models/workspace/tabs/workspaceTabs";

// LANDING ON A PLACE IN A FILE, shared by the two surfaces a line can be asked of (CodeView, MarkdownViewer): which text
// is meant, where to scroll for it, and for how long it is kept in sight. A place is asked for before the pane showing it
// is ready: the surface is drawn under its region's placeholder, takes its real size, loads its face, is sometimes
// rewritten by an agent, and each of those moves the text. So a landing is not one scroll but a place held until the
// reader moves for themselves.

/** A stretch of one line: `line` counts from one, `start` and `end` are offsets into it, equal where only the line is meant. */
export interface Spot {
    readonly line: number;
    readonly start: number;
    readonly end: number;
}

// How far from its line a match is looked for once the file no longer holds it there.
const DRIFT_LINES = 5_000;

/**
 * Where a jump's text stands in the file as it is now. A search answer ages: lines added above a match since then leave
 * its number pointing at something else, so the text it reported is found again, nearest its line first. Text that is
 * gone leaves the line, with the matched words marked in it where they still are.
 */
export const spotOf = (jump: Pick<LineJump, `line` | `match`>, lineCount: number, lineAt: (line: number) => string): Spot => {
    const asked = clamp(jump.line, 1, Math.max(lineCount, 1));
    const text = jump.match?.text ?? ``;
    if (text.trim() === ``) {
        return { line: asked, start: 0, end: 0 };
    }
    // An older sandbox may answer without spans: the line matched, with no word on where.
    const span = jump.match?.spans?.[0] ?? { start: 0, end: 0 };
    for (let away = 0; away <= DRIFT_LINES && (asked - away >= 1 || asked + away <= lineCount); away += 1) {
        for (const line of away === 0 ? [asked] : [asked + away, asked - away]) {
            const at = line >= 1 && line <= lineCount ? lineAt(line).indexOf(text) : -1;
            if (at !== -1) {
                return { line, start: at + span.start, end: at + span.end };
            }
        }
    }
    const words = text.slice(span.start, span.end);
    const at = words === `` ? -1 : lineAt(asked).indexOf(words);
    return at === -1 ? { line: asked, start: 0, end: 0 } : { line: asked, start: at, end: at + words.length };
};

/** A row in a scrolled surface, or the part of the surface on screen: both measured from the top of its content. */
export interface Stretch {
    readonly top: number;
    readonly height: number;
}

/**
 * Where to scroll so `row` can be read with what is around it: the middle of the pane, or undefined where it already
 * stands `lead` clear of both edges, since a page that moves under a reader who can see the place loses it for them.
 */
export const restingTop = (row: Stretch, pane: Stretch, lead: number): number | undefined => {
    const clear = Math.min(lead, pane.height / 4);
    const from = row.top - pane.top;
    if (from >= clear && from + row.height <= pane.height - clear) {
        return undefined;
    }
    return Math.max(0, row.top - (pane.height - row.height) / 2);
};

// Past this many panes a scroll shows nothing on its way but rows going by too fast to read, each drawn at full cost.
const GLIDE_PANES = 1.5;

/** Whether a scroll is short enough to be followed by eye, and wanted: anything further is gone to at once. */
export const glides = (from: number, to: number, paneHeight: number): boolean => Math.abs(to - from) <= paneHeight * GLIDE_PANES && !lessMotion();

// What a reader does to move a surface themselves. Scroll events are not among them: the landing scrolls too.
const MOVES = [`wheel`, `touchmove`, `pointerdown`, `keydown`] as const;

/** Runs `moved` once, on the reader's own first move over `surface`; returns what stops waiting for it. */
export const untilReaderMoves = (surface: HTMLElement, moved: (event: Event) => void): (() => void) => {
    const waiting = new AbortController();
    for (const type of MOVES) {
        surface.addEventListener(
            type,
            (event) => {
                waiting.abort();
                moved(event);
            },
            { capture: true, passive: true, signal: waiting.signal },
        );
    }
    return () => waiting.abort();
};

// Jumps whose reader has since moved on. A surface remounts under the same jump (a reload from disk, Preview and back),
// and going back to the match then would take the reader away from where they had got to.
const spent = new WeakSet<LineJump>();
export const spendJump = (jump: LineJump): void => void spent.add(jump);
/** The jump a surface still owes its reader. */
export const owedJump = (jump: LineJump | undefined): LineJump | undefined => (jump === undefined || spent.has(jump) ? undefined : jump);
