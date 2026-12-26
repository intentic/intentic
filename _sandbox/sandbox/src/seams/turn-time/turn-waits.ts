/* WHAT HELD A CONVERSATION'S TURN THAT ITS FRAMES CANNOT SAY (2026-12-14), for the turn's time split
   (@intentic/sandbox-contract/time/turn-time). A heavy command the memory gate held is answered on the room socket
   (workload/room-socket.ts), and a hook's time is measured around the SDK's callback (hook-timing.ts): neither is a frame
   the turn folds. Each is noted here under the conversation it was for as it happens, and the turn takes the sum of what
   was noted since it started as it settles. In memory only: a restart ends the turns these belong to as well. */

export type TurnWaitKind = "memory" | "callHooks" | "turnHooks";

interface Noted {
    readonly at: number;
    readonly kind: TurnWaitKind;
    readonly ms: number;
}

export interface TurnWaits {
    readonly memory: number;
    readonly callHooks: number;
    readonly turnHooks: number;
}

// A turn longer than this is not split any better by its oldest waits; and how many a conversation keeps, at most, so one
// that never settles cannot grow without bound (a busy turn notes two hooks a tool call).
const KEEP_MS = 24 * 60 * 60_000;
const KEEP_NOTES = 20_000;

const noted = new Map<string, Noted[]>();

/** Notes `ms` of `kind` for the conversation whose turn it held; nothing for a wait of no time. */
export const noteTurnWait = (conversationId: string, kind: TurnWaitKind, ms: number, at: number = Date.now()): void => {
    if (!(ms > 0)) {
        return;
    }
    const list = noted.get(conversationId) ?? [];
    list.push({ at, kind, ms });
    if (list.length > KEEP_NOTES || list[0] === undefined || list[0].at < at - KEEP_MS) {
        noted.set(
            conversationId,
            list.filter((entry) => entry.at >= at - KEEP_MS).slice(-KEEP_NOTES),
        );
        return;
    }
    noted.set(conversationId, list);
};

/** Forgets a conversation's notes as its run ends: every turn of the run has taken its sum by then, and a conversation
 *  nobody returns to would hold them for as long as the daemon is up (8.5 MB after a day, 2026-12-26). */
export const forgetTurnWaits = (conversationId: string): void => {
    noted.delete(conversationId);
};

/** A stretch of time, epoch ms. */
export interface Span {
    readonly from: number;
    readonly to: number;
}

/** When the memory gate held the conversation's commands, from `since` on. A wait still going on is not among them: the
 *  gate notes one as it answers, a minute at a time at most. */
export const memoryHeldSince = (conversationId: string, since: number): Span[] =>
    (noted.get(conversationId) ?? [])
        .filter((entry) => entry.kind === "memory" && entry.at > since)
        .map((entry) => ({ from: Math.max(since, entry.at - entry.ms), to: entry.at }));

/** How long `spans` cover together, stretches they share counted once. */
export const coveredMs = (spans: readonly Span[]): number => {
    let covered = 0;
    let until = Number.NEGATIVE_INFINITY;
    for (const { from, to } of spans.toSorted((left, right) => left.from - right.from)) {
        covered += Math.max(0, to - Math.max(from, until));
        until = Math.max(until, to);
    }
    return covered;
};

/** What was noted for the conversation since `since`, by kind; everything older is forgotten, since no turn still running
 *  started before the one asking. */
export const turnWaitsSince = (conversationId: string, since: number): TurnWaits => {
    const sums = { memory: 0, callHooks: 0, turnHooks: 0 } satisfies Record<TurnWaitKind, number>;
    const kept = (noted.get(conversationId) ?? []).filter((entry) => entry.at >= since);
    for (const entry of kept) {
        sums[entry.kind] += entry.ms;
    }
    if (kept.length === 0) {
        noted.delete(conversationId);
    } else {
        noted.set(conversationId, kept);
    }
    return sums;
};
