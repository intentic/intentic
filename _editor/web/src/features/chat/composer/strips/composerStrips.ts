import type { IconName } from "@intentic/ui";

// ONE STRIP OVER THE COMPOSER AT A TIME: the composerMore rule (../composerMore.ts: a control at its default waits in More)
// carried to the strips that stack above the box. Up to a dozen of them could stand there at once (a gate, the dock, the
// queue, an armed edit, a command's answer…), each its own card, and the box sank under them. Now the one that matters
// most stands alone against the box, and each of the rest is a small icon that stands it instead: on the dock's own row of
// icons where the dock stands (dockSeats.ts), else on a row over the strip that does. A quiet "2 more" opened them all at
// once until 2026-12-27, which was the stack again.
//
// THE ORDER, most pressing first, by the question each strip answers for the reader at the box:
//
// | Strip     | What it is                                              | Why it ranks here                                          |
// | --------- | ------------------------------------------------------- | ---------------------------------------------------------- |
// | `edit`    | An armed edit of a sent message, and its way out        | The reader's own press: the box now means something else    |
// | `unsent`  | Nothing went out before a stop took the turn back       | The answer to the press that put these words back           |
// | `starts`  | Conversations one press was to start that did not       | The answer to the press that sent the words                 |
// | `command` | What a `/` command the composer answered says back      | The answer to what the reader just typed                    |
// | `dock`    | The asks, the stopped turn's way on, its land (ChatDock) | What the agent waits on the reader for                      |
// | `gate`    | Whether this chat can send: account, shield, hours        | A send would be refused                                    |
// | `fresh`   | A fresh session's draft                                 | What the next send opens on                                 |
// | `queue`   | Messages waiting for the next turn                      | What goes in next, already the reader's                    |
// | `fleet`   | Another machine with room for a new chat               | An offer                                                    |
// | `status`  | What the runtime's extensions show while the turn runs  | A reading                                                   |
//
// What stands in the BOX's place is not a strip and never gives way: the subagent bar, a reader's read-only line, and the
// account refusal or wait that replaces the whole footer (ChatPane).

const STRIP_PRIORITY = [`edit`, `unsent`, `starts`, `command`, `dock`, `gate`, `fresh`, `queue`, `fleet`, `status`] as const;
export type ComposerStrip = (typeof STRIP_PRIORITY)[number];

/** Top to bottom on the page: the least pressing furthest from the box, so the one standing alone is always against it. */
export const STRIP_SEATS: readonly ComposerStrip[] = STRIP_PRIORITY.toReversed();

/** The strip the reader brought up, and what stood and was asked over the box by then. */
export interface StripPick {
    readonly strip: ComposerStrip;
    readonly beside: readonly ComposerStrip[];
    readonly asked: readonly string[];
}

/**
 * Which of the present strips is drawn: the reader's pick, while it is there and nothing more pressing than it has come
 * since; else the first by priority. `news`: the dock asks something it did not when they picked.
 */
export const stripDrawn = (present: Iterable<ComposerStrip>, picked?: StripPick, news = false): ComposerStrip | undefined => {
    const here = new Set(present);
    const ranked = STRIP_PRIORITY.filter((strip) => here.has(strip));
    if (picked !== undefined && here.has(picked.strip)) {
        const over = ranked.slice(0, ranked.indexOf(picked.strip));
        if (over.every((strip) => picked.beside.includes(strip) && !(strip === `dock` && news))) {
            return picked.strip;
        }
    }
    return ranked[0];
};

/** What each strip is as an icon; the dock's lines are icons of their own. */
export const STRIP_ICONS = {
    edit: `pencil`,
    unsent: `undo`,
    starts: `th-large`,
    command: `terminal`,
    gate: `exclamation-triangle`,
    fresh: `user`,
    queue: `clock`,
    fleet: `server`,
    status: `info-circle`,
} as const satisfies Record<Exclude<ComposerStrip, "dock">, IconName>;
