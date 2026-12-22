import { computed, type ComputedRef, type Ref, shallowRef, watch } from "vue";

// THE COLUMNS SCROLLED OUT OF A SPLIT ARE NOT KEPT DRAWN. A window of its own draws every chat in the pane set side by
// side (ChatPanel's `paneIds`) and scrolls sideways past its floor, so a run's band or a long selection kept every column's
// whole transcript and composer in the page, streaming, while the reader looked at three: a five-column split in a
// 2048px window held 11.7k nodes, 7k of them in the two columns scrolled out of sight (2026-12-17). A column farther than
// one floor past the row's edge is drawn as an empty column of the same width instead, and comes back as it nears view.
// Only a column the reader never worked in is let go: one never pressed, typed, focused or scrolled into stands where a
// fresh mount puts it (its draft and every pick live on the conversation, its transcript at the newest row), so dropping
// it loses nothing. One they did work in may hold what a remount would lose (a fold opened, a place read up to, a caret),
// so it stays drawn while it stays in the split. The focused column is always drawn.

/** The columns drawn empty: away from view, never worked in, and not the focused one. */
export const withheldPanes = (
    columns: readonly string[],
    away: ReadonlySet<string>,
    kept: ReadonlySet<string>,
    focused: string | undefined,
): ReadonlySet<string> => new Set(columns.filter((id) => id !== focused && away.has(id) && !kept.has(id)));

// How far up from the newest row a column's scroller has to stand to count as read into rather than following
// (useStickToBottom's own THRESHOLD for parked).
const AWAY_FROM_NEWEST_PX = 80;

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((id) => b.has(id));

export interface OffscreenHost {
    // The pane row, the scroller every column stands in.
    readonly row: Readonly<Ref<HTMLElement | undefined>>;
    // The columns that may be let go, in row order; empty unless the row is a split.
    readonly columns: () => readonly string[];
    readonly focused: () => string | undefined;
    // How far past the row's edges a column still counts as near view, in screen pixels.
    readonly margin: () => number;
}

// Each column carries its conversation's id (`data-pane-id`), drawn or empty alike.
const columnOf = (target: EventTarget | null, row: HTMLElement): string | undefined => {
    const column = target instanceof Element ? target.closest<HTMLElement>(`[data-pane-id]`) : null;
    return column?.parentElement === row ? column.dataset[`paneId`] : undefined;
};

// Where each column stands, observed afresh after every render that swaps a column for its empty stand-in or back: the
// observer reports the new element where the old one was, which leaves the set as it was.
const watchWhereColumnsStand = (host: OffscreenHost, withheld: Readonly<Ref<ReadonlySet<string>>>, away: Ref<ReadonlySet<string>>): void => {
    const setAway = (next: ReadonlySet<string>): void => {
        if (!sameSet(next, away.value)) {
            away.value = next;
        }
    };
    watch(
        [host.row, () => host.columns().join(`\n`), withheld, host.margin],
        ([row], _previous, onCleanup) => {
            // A component-test DOM has no IntersectionObserver: every column stays drawn.
            if (row === undefined || host.columns().length < 2 || !(`IntersectionObserver` in globalThis)) {
                setAway(new Set());
                return;
            }
            const observer = new IntersectionObserver(
                (entries) => {
                    const next = new Set(away.value);
                    for (const entry of entries) {
                        const id = entry.target instanceof HTMLElement ? entry.target.dataset[`paneId`] : undefined;
                        if (id !== undefined) {
                            if (entry.isIntersecting) {
                                next.delete(id);
                            } else {
                                next.add(id);
                            }
                        }
                    }
                    setAway(next);
                },
                { root: row, rootMargin: `0px ${host.margin()}px` },
            );
            for (const column of row.querySelectorAll<HTMLElement>(`:scope > [data-pane-id]`)) {
                observer.observe(column);
            }
            onCleanup(() => observer.disconnect());
        },
        { immediate: true, flush: `post` },
    );
};

// What working in a column is. A sideways wheel over the row scrolls the row, not the column under the pointer.
const watchWork = (host: OffscreenHost, kept: (id: string | undefined) => boolean, keep: (id: string | undefined) => void): void => {
    watch(
        host.row,
        (row, _previous, onCleanup) => {
            if (row === undefined) {
                return;
            }
            const listening = new AbortController();
            const options = { capture: true, passive: true, signal: listening.signal };
            const worked = (event: Event): void => keep(columnOf(event.target, row));
            for (const kind of [`pointerdown`, `keydown`, `focusin`, `touchstart`] as const) {
                row.addEventListener(kind, worked, options);
            }
            row.addEventListener(`wheel`, (event) => Math.abs(event.deltaY) > Math.abs(event.deltaX) && worked(event), options);
            // Moved off the newest row by anything at all (a scrollbar, find in page, a reveal from elsewhere).
            row.addEventListener(
                `scroll`,
                (event) => {
                    const scroller = event.target;
                    // Asked first: past the first scroll the answer never changes, and measuring styles the page mid-frame.
                    if (kept(columnOf(scroller, row))) {
                        return;
                    }
                    if (scroller instanceof HTMLElement && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > AWAY_FROM_NEWEST_PX) {
                        worked(event);
                    }
                },
                options,
            );
            onCleanup(() => listening.abort());
        },
        { immediate: true },
    );
};

/** Which columns of the row to draw empty, from where each stands and whether the reader worked in it. */
export const useOffscreenPanes = (host: OffscreenHost): ComputedRef<ReadonlySet<string>> => {
    const away = shallowRef<ReadonlySet<string>>(new Set());
    const kept = shallowRef<ReadonlySet<string>>(new Set());
    const withheld = computed(() => withheldPanes(host.columns(), away.value, kept.value, host.focused()));
    // A column that leaves the split is forgotten, so coming back is a fresh column like any other.
    watch(
        () => host.columns().join(`\n`),
        () => {
            const columns = new Set(host.columns());
            const keptNow = new Set([...kept.value].filter((id) => columns.has(id)));
            if (!sameSet(keptNow, kept.value)) {
                kept.value = keptNow;
            }
            const awayNow = new Set([...away.value].filter((id) => columns.has(id)));
            if (!sameSet(awayNow, away.value)) {
                away.value = awayNow;
            }
        },
    );
    watchWhereColumnsStand(host, withheld, away);
    const isKept = (id: string | undefined): boolean => id === undefined || kept.value.has(id);
    watchWork(host, isKept, (id) => {
        if (id !== undefined && !isKept(id)) {
            kept.value = new Set([...kept.value, id]);
        }
    });
    return withheld;
};
