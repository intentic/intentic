import type { NewsItems, TabFrame } from "../../workbench/browser-tab/tabSignal";

// NEWS SOUNDS ONCE IT HAS STOOD (2026-12-26). The chime rang on the first reading that carried it, and a turn's end is
// often not the last word: another turn follows at once (a queued message, a land handed back, a move to another
// account), or its closing words are read a few seconds later and turn out to ask something, which filed the card in
// Finished and then in Attention. The reader heard a finish, came to the board and found the card at work again, or was
// rung twice for one turn. So each piece of news is held until it has been true for as long as such a turn-round takes,
// and told only if it is true still. On this sandbox over a day and a half, 35 of 513 turns were followed by another
// within ten seconds, and 54 of the 64 that ended on an ask raised it within ten.

/** How long news stands before it is told. An ask is short: what answers a card by itself does so at once. */
export const STANDS_MS = { asks: 3_000, finished: 10_000 } as const;

type Held = { readonly due: number } & (
    | { readonly kind: `asks`; readonly source: string; readonly key: string }
    | { readonly kind: `finished`; readonly key: string }
);

// Whether a reading still carries it. A source it no longer reads (a sandbox switched away from) vouches for nothing.
const stillTrue = (held: Held, frame: TabFrame): boolean =>
    held.kind === `asks` ? frame.asks.get(held.source)?.has(held.key) === true : frame.settled.has(held.key);

// A finish whose land is under way has a verdict to come: landed it is the finish, refused it is an ask.
const undecided = (held: Held, frame: TabFrame): boolean => held.kind === `finished` && frame.landing.has(held.key);

export interface NewsHold {
    /** A new reading: takes up its news, and lets go of what it no longer carries. */
    readonly read: (news: NewsItems, frame: TabFrame, now: number) => void;
    /** What has stood long enough by now, each told once. */
    readonly take: (frame: TabFrame, now: number) => NewsItems;
    /** When the next of it will have, or undefined while nothing waits on the clock alone. */
    readonly next: (frame: TabFrame) => number | undefined;
    /** The reader is back, and the board says it all. */
    readonly clear: () => void;
}

export const newsHold = (): NewsHold => {
    const holds = new Map<string, Held>();
    return {
        read: (news, frame, now) => {
            for (const [id, held] of holds) {
                if (!stillTrue(held, frame)) {
                    holds.delete(id);
                }
            }
            for (const { source, key } of news.asked) {
                holds.set(`asks:${source}/${key}`, { kind: `asks`, source, key, due: now + STANDS_MS.asks });
            }
            for (const key of news.finished) {
                holds.set(`finished:${key}`, { kind: `finished`, key, due: now + STANDS_MS.finished });
            }
        },
        take: (frame, now) => {
            const told = [...holds].filter(([, held]) => held.due <= now && !undecided(held, frame));
            for (const [id] of told) {
                holds.delete(id);
            }
            return {
                asked: told.flatMap(([, held]) => (held.kind === `asks` ? [{ source: held.source, key: held.key }] : [])),
                finished: told.flatMap(([, held]) => (held.kind === `finished` ? [held.key] : [])),
            };
        },
        next: (frame) => {
            const due = [...holds.values()].filter((held) => !undecided(held, frame)).map((held) => held.due);
            return due.length === 0 ? undefined : Math.min(...due);
        },
        clear: () => holds.clear(),
    };
};
