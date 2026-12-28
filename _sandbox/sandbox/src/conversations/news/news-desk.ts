import { isHomeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { type CardTells, tellsIn } from "@intentic/sandbox-contract/models/board/news";
import type { NewsKind } from "@intentic/sandbox-contract/schemas/agent-news";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { NOTHING_TO_SAY } from "@intentic/sandbox-contract/schemas/automation-target";
import { spokenByPerson } from "@intentic/sandbox-contract/schemas/speaker";
import type { DomainEventMap } from "../../seams/domain-events.js";
import { opt } from "../../opt.js";
import type { AgentsRegistry } from "../registry/agents-registry.js";
import type { PersistedAgent } from "../registry/agents-store.js";
import type { NewsMarks } from "./news-marks.js";

// WHERE THE FLEET'S NEWS IS DECIDED, once for every window, phone and badge (sandbox-contract schemas/agent-news.ts): it
// reads the board as it stands (board/news.ts tellsIn), lets each thing on it stand a moment, writes on the record that it
// was told, and only then does a card carry it and a phone hear of it. Until 2026-12-26 every window worked that out for
// itself from two readings of the fleet, and the phone by a rule of its own at each turn's end, so they rang for states
// that passed, for endings nobody waited on, and not always for the same thing.

/** How long an ask stands before it is told: past it, whatever answers cards by itself has had its turn. */
export const ASKS_STAND_MS = 3_000;

/** How long an ending stands, from when the card first reads as finished: a follow-up, a re-run or a subagent's next turn starts well within it. */
export const FINISHED_STANDS_MS = 10_000;

/**
 * How long after it first reads the fleet the desk only watches: what a restart cut short resumes, and no card's land
 * has been read from git yet, so a card may say for some seconds what is not so.
 */
export const BOOT_QUIET_MS = 20_000;

// How soon it reads the board again: after a change somebody made, and after a running turn's own frames, which come many
// a second and rarely move a card, while each reading builds every card on the board.
const READ_AFTER_MS = 250;
const READ_AFTER_PROGRESS_MS = 2_000;

type Finished = DomainEventMap["turn.finished"];

/** One thing just told: what a phone's push is worded from (push/news-push.ts). */
export interface ToldNews {
    readonly kind: NewsKind;
    readonly card: AgentSummary;
    /** The turn it ended with, as it was announced; absent for one that ended before the sandbox last started. */
    readonly turn: Finished | undefined;
    /** The ending of what a person asked it for, rather than of a turn nobody was waiting on (agents-store.ts `awaited`). */
    readonly awaited: boolean;
    /** Who asked to be told of this very ending, lowercased; the record forgets them as it is written down as told. */
    readonly tell: readonly string[];
}

export interface NewsDeskDeps {
    readonly agents: Pick<AgentsRegistry, "list" | "entry" | "onMoved" | "markTold">;
    /** Every turn as it ends; answers the unsubscribe. */
    readonly turns: (ended: (turn: Finished) => void) => () => void;
    readonly told: (news: ToldNews) => unknown;
    readonly failed: (error: unknown) => void;
    readonly now?: () => number;
    /** Arms the one timer; answers its disarm. A suite hands its own clock's. */
    readonly wake?: (afterMs: number, run: () => void) => () => void;
}

const defaultWake = (afterMs: number, run: () => void): (() => void) => {
    // allow(product-polling): one timer, armed by a card moving or for the next thing due to be told, and by nothing else
    const timer = setTimeout(run, afterMs);
    timer.unref();
    return () => clearTimeout(timer);
};

// What one conversation has to tell and has not told yet: `key` is what makes it this thing and not the last one.
interface Standing {
    readonly key: string;
    readonly since: number;
}

interface Weighed {
    readonly marks?: NewsMarks;
    readonly news?: ToldNews;
    readonly due?: number;
}

// Which ending it is: the turn the provider answered then. One it never answered ends in a failure, which is an ask.
const keyOf = (tells: CardTells, card: AgentSummary): string | undefined =>
    tells.kind === "asks" ? "asks" : card.answeredAt === undefined ? undefined : `finished-${card.answeredAt}`;

const wasTold = (tells: CardTells, card: AgentSummary, marks: NewsMarks): boolean =>
    tells.kind === "asks" ? marks.asks !== undefined : marks.finished?.turn === card.answeredAt;

// A person's assistant that answered words nobody typed (a signal, a subagent's report) may have nothing to tell them,
// and says so itself. One whose words a restart lost is taken at that: it had nobody waiting.
const nothingToSay = (entry: PersistedAgent, turn: Finished | undefined): boolean => {
    if (!isHomeConversationId(entry.id) || entry.typed === "sent" || spokenByPerson(turn?.speaker)) {
        return false;
    }
    const said = turn?.closing?.trim() ?? "";
    return said === "" || said === NOTHING_TO_SAY;
};

/** Whether somebody's words still wait for this conversation's ending; a record from before that was kept goes by its last turn. */
export const awaitedOf = (entry: Pick<PersistedAgent, "awaited" | "typed">): boolean => entry.awaited ?? entry.typed !== undefined;

// The marks once nothing is asked any more; the ones held where nothing was.
const withoutAsk = (marks: NewsMarks | undefined): NewsMarks | undefined => {
    if (marks?.asks === undefined) {
        return marks;
    }
    const { asks: _over, ...rest } = marks;
    return rest;
};

/** The marks with this written on them as told. */
const markedTold = (marks: NewsMarks, tells: CardTells, card: AgentSummary, { at, quiet = false, awaited = false }: { readonly at: number; readonly quiet?: boolean; readonly awaited?: boolean }): NewsMarks => {
    if (tells.kind === "asks") {
        return { ...marks, asks: { at } };
    }
    return card.answeredAt === undefined ? marks : { ...marks, finished: { turn: card.answeredAt, at, ...(quiet ? { quiet: true as const } : {}), ...(awaited ? { awaited: true as const } : {}) } };
};

export interface NewsDesk {
    readonly stop: () => void;
}

/** Opens the desk over this fleet; it reads nothing until a card moves. */
export const openNewsDesk = ({ agents, turns, told, failed, now = Date.now, wake = defaultWake }: NewsDeskDeps): NewsDesk => {
    const standing = new Map<string, Standing>();
    // Each conversation's last turn, for the words of its ending; forgotten with its card.
    const ended = new Map<string, Finished>();
    let watchingUntil: number | undefined;
    let armed: { readonly at: number; readonly disarm: () => void } | undefined;
    let stopped = false;

    // The soonest reading asked for wins; whatever comes later is read by it too.
    const readAt = (at: number): void => {
        if (stopped || (armed !== undefined && armed.at <= at)) {
            return;
        }
        armed?.disarm();
        armed = { at, disarm: wake(Math.max(0, at - now()), run) };
    };

    // Since when it has had this to tell. Under a land the clock has not started: landed it is the ending, refused an ask.
    const standsSince = (id: string, key: string, undecided: boolean, at: number): number => {
        const held = standing.get(id);
        const since = held?.key === key && !undecided ? held.since : at;
        standing.set(id, { key, since });
        return since;
    };

    // What a card's reading comes to: the marks to write now, what that tells somebody, and when it is worth looking again.
    const weigh = (card: AgentSummary, tells: CardTells | undefined, at: number, watching: boolean): Weighed => {
        const entry = agents.entry(card.id);
        if (entry === undefined) {
            return {};
        }
        const key = tells === undefined ? undefined : keyOf(tells, card);
        // An ask that is over is told of no more, so the next one is news.
        const kept = tells?.kind === "asks" ? entry.news : withoutAsk(entry.news);
        const untold = tells !== undefined && key !== undefined && !(kept !== undefined && wasTold(tells, card, kept));
        const since = untold ? standsSince(card.id, key, tells.undecided === true, at) : at;
        if (!untold) {
            standing.delete(card.id);
        }
        if (watching) {
            return {};
        }
        if (kept === undefined) {
            // From before the sandbox told any news: whoever uses it knows how it stands, so it is told to nobody.
            return { marks: untold ? markedTold({}, tells, card, { at: tells.kind === "asks" ? card.updatedAt : (card.answeredAt ?? at) }) : {} };
        }
        const cleared = kept === entry.news ? {} : { marks: kept };
        const due = since + (tells?.kind === "asks" ? ASKS_STAND_MS : FINISHED_STANDS_MS);
        if (!untold || tells.undecided === true || due > at) {
            return { ...cleared, ...(untold && tells.undecided !== true ? { due } : {}) };
        }
        standing.delete(card.id);
        const turn = ended.get(card.id);
        const quiet = tells.kind === "finished" && nothingToSay(entry, turn);
        const awaited = awaitedOf(entry);
        const news = { kind: tells.kind, card, turn, awaited, tell: entry.social.tellWhenDone ?? [] };
        return { marks: markedTold(kept, tells, card, { at: since, quiet, awaited }), ...(quiet ? {} : { news }) };
    };

    // What left the board has nothing to tell from it, and no words kept for it.
    const forgetGone = (live: ReadonlySet<string>): void => {
        for (const known of [standing, ended]) {
            for (const id of known.keys()) {
                if (!live.has(id)) {
                    known.delete(id);
                }
            }
        }
    };

    const read = async (): Promise<void> => {
        const at = now();
        watchingUntil ??= at + BOOT_QUIET_MS;
        const watching = at < watchingUntil;
        const cards = agents.list();
        const tells = tellsIn(cards.map((card) => ({ ...card, ...opt("typed", agents.entry(card.id)?.typed) })));
        forgetGone(new Set(cards.map((card) => card.id)));
        const marks = new Map<string, NewsMarks>();
        const news: ToldNews[] = [];
        let next = watching ? watchingUntil : Number.POSITIVE_INFINITY;
        for (const card of cards) {
            const weighed = weigh(card, tells.get(card.id), at, watching);
            if (weighed.marks !== undefined) {
                marks.set(card.id, weighed.marks);
            }
            if (weighed.news !== undefined) {
                news.push(weighed.news);
            }
            next = Math.min(next, weighed.due ?? next);
        }
        if (Number.isFinite(next)) {
            readAt(next);
        }
        // On the record before anybody hears of it, so a restart in between tells nobody twice.
        if (marks.size > 0) {
            await agents.markTold(marks);
        }
        for (const one of news) {
            told(one);
        }
    };

    const run = (): void => {
        armed = undefined;
        read().catch(failed);
    };

    const stops = [
        agents.onMoved((progressed) => readAt(now() + (progressed ? READ_AFTER_PROGRESS_MS : READ_AFTER_MS))),
        turns((turn) => ended.set(turn.conversationId, turn)),
    ];
    return {
        stop: () => {
            stopped = true;
            armed?.disarm();
            armed = undefined;
            for (const stop of stops) {
                stop();
            }
        },
    };
};
