// WHAT MOVED IN THE ARCHIVE, by id, for a reader who holds it already (conversations/archived-cards.ts): each change is a
// numbered line, and whoever last read at a number asks which conversations moved since. A line only says a card may read
// differently, or that it came into the archive or left it; whoever asks looks at the card itself to tell.

export interface ArchiveJournal {
    /** This conversation's card may read differently now, or it was filed, restored or deleted. */
    readonly moved: (id: string) => void;
    /** Any card may: something every card is read by changed. */
    readonly allMoved: () => void;
    /** The number of the latest line; it only grows. */
    readonly version: () => number;
    /** The conversations of every line after `version`, or undefined where that may be any of them. */
    readonly since: (version: number) => ReadonlySet<string> | undefined;
}

// Past this the older half goes, and whoever read before it looks at every card once.
const LINES_KEPT = 4096;

export const archiveJournal = (linesKept = LINES_KEPT): ArchiveJournal => {
    let lines: string[] = [];
    // How many lines came before the first one kept.
    let before = 0;
    return {
        moved: (id) => {
            lines.push(id);
            if (lines.length > linesKept) {
                const dropped = Math.ceil(linesKept / 2);
                lines = lines.slice(dropped);
                before += dropped;
            }
        },
        allMoved: () => {
            before += lines.length + 1;
            lines = [];
        },
        version: () => before + lines.length,
        since: (version) => (version < before ? undefined : new Set(lines.slice(version - before))),
    };
};
