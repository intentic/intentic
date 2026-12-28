import { isHomeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { supervising, turnInFlight } from "@intentic/sandbox-contract/models/agent-standing";
import { hears, recordFacts, wantsEveryEnding } from "@intentic/sandbox-contract/schemas/agent-people";
import type { PushNotification, PushReach } from "@intentic/sandbox-contract/schemas/push";
import type { Caller } from "../../auth/auth.js";
import { framedSummary } from "../../auth/fleet-scope.js";
import type { PersistedAgent } from "../../conversations/registry/agents-store.js";
import type { RosterCard } from "../../conversations/registry/projection/board-places.js";
import { opt } from "../../opt.js";
import type { LastLooked } from "../../system/presence.js";
import { finishedSummary } from "../notifications.js";
import { asksOnTheirWay, type PushDelivery, type PushSender } from "../push.js";
import { type Audience, peopleAudience } from "../push-audience.js";

// WHAT RINGS A PERSON'S PHONE, AND WHAT IT ONLY SHOWS (2026-12-28). Every push used to ring, at once, so a day of 59
// conversations rang one phone some seventy times, eight of them for something it was asked. This stands before the sender
// and weighs each push for each person by themselves:
// - What waits on them rings, once they have been gone a minute; more within ten minutes joins it without a sound, while
//   the one that rang still waits.
// - An ending rings when nothing else they asked for is still at work: with one agent that is every ending, with eight it
//   is the last. The ones before it gather in one quiet summary, rewritten as they come, which rings by itself after half
//   an hour away, then after 1, 2 and 4 hours, so somebody who does not look is called less and less.
// - An ending nobody asked for (a watch woke it, another agent did) is in the summary and never rings.
// - Coming back to any screen starts all of it over.
// What each person chose for the sandbox (`all`, `asks`) or for one conversation stands over it. In memory: a restart
// forgets who was rung when, which costs one ring at most.

/** How long somebody has to be gone before they are rung for what waits on them. */
export const ASK_GRACE_MS = 60_000;
/** The same for an ending, from a desk: an editor that was only covered is mostly looked at again. A phone put away is a phone put away. */
export const ENDING_GRACE_MS = 5 * 60_000;
/** How long after one ask rang the next only joins it. */
export const ASKS_JOIN_MS = 10 * 60_000;
export const FIRST_GAP_MS = 30 * 60_000;
const MOST_GAP_MS = 4 * 60 * 60_000;

/**
 * What a push is to its reader: `ask`, they are waited for; `now`, it is over in minutes (a call, an alert); `said`,
 * somebody wrote to them; `news`, something they may find when they look.
 */
export type Weight = "ask" | "now" | "said" | "news";

/** A turn's ending, as whoever is told of it by itself reads it. */
export interface Ending {
    readonly id: string;
    readonly words: PushNotification;
    readonly awaited: boolean;
    readonly tell: readonly string[];
    /** Words written to its reader, an assistant's, rather than a turn that is over: a message, whatever else is at work. */
    readonly said?: boolean;
}

/** How a push is weighed: `ask` unless said, and, for one that may be held, whether it is still worth sending by then. */
export interface PushTerms {
    readonly weight?: Weight;
    readonly still?: () => boolean;
}

export interface PacedSender extends PushSender {
    readonly notifyIfAway: (notification: PushNotification, to: Audience, terms?: PushTerms) => Promise<PushDelivery>;
    /** Tells the people `to` names, while they are away, that a conversation finished: now, later, or in the summary. */
    readonly ended: (ending: Ending, to: Audience) => Promise<void>;
    readonly stop: () => void;
}

export interface PaceDeps {
    readonly sender: PushSender;
    readonly agents: { readonly list: () => readonly RosterCard[]; readonly entry: (id: string) => PersistedAgent | undefined };
    /** As the news desk reads an ending: whether a person's words wait for it, and how long it stands before it is told. */
    readonly endings: { readonly awaited: (entry: PersistedAgent) => boolean; readonly standsMs: number };
    readonly reach: (member: string) => Promise<PushReach>;
    readonly roster: () => Promise<{ readonly callerOf: (email: string) => Caller | undefined }>;
    readonly presence: {
        /** Who has an editor on screen now, by lowercased email. */
        readonly here: () => ReadonlySet<string>;
        readonly lastLooked: (email: string) => LastLooked | undefined;
        /** Hears every change in who is at an editor; answers the unsubscribe. */
        readonly visits: (listener: () => void) => () => void;
    };
    readonly failed: (error: unknown) => void;
    readonly now?: () => number;
    /** Arms the one timer; answers its disarm. A suite hands its own clock's. */
    readonly wake?: (afterMs: number, run: () => void) => () => void;
}

interface Push extends PushTerms {
    readonly notification: PushNotification;
    readonly to: Audience;
}
interface Held extends Push {
    readonly due: number;
}

// One person, from the first thing they are told while away until they are back.
interface Away {
    readonly held: Held[];
    // When they were last rung, and the ask that did it while it still waits.
    rungAt: number;
    ask: { readonly tag: string | undefined; readonly at: number } | undefined;
    gap: number;
    // An ending they waited for has not rung; the summary on their screen, if any, is behind.
    owed: boolean;
    behind: boolean;
    summarised: boolean;
    // Endings told by themselves, by conversation, so the summary does not say them again; and the last words of each.
    readonly alone: Map<string, string | undefined>;
    readonly words: Map<string, PushNotification>;
    reviewAt: number | undefined;
}

const freshAway = (): Away => ({
    held: [],
    rungAt: 0,
    ask: undefined,
    gap: FIRST_GAP_MS,
    owed: false,
    behind: false,
    summarised: false,
    alone: new Map(),
    words: new Map(),
    reviewAt: undefined,
});

const defaultWake = (afterMs: number, run: () => void): (() => void) => {
    // allow(product-polling): one timer, armed for the soonest thing held for somebody away, and by nothing else
    const timer = setTimeout(run, afterMs);
    timer.unref();
    return () => clearTimeout(timer);
};

const HELD: PushDelivery = { delivered: 0, failed: 0, skipped: "held for now" };
const UNWANTED: PushDelivery = { delivered: 0, failed: 0, skipped: "they chose not to hear it" };
const WATCHING: PushDelivery = { delivered: 0, failed: 0, skipped: "everyone is watching" };

// What came of a push over everybody it was for: the counts, or, where nothing went to anyone, the first reason why.
const together = (each: readonly PushDelivery[]): PushDelivery => {
    const delivered = each.reduce((sum, one) => sum + one.delivered, 0);
    const failed = each.reduce((sum, one) => sum + one.failed, 0);
    return delivered + failed > 0 ? { delivered, failed } : { delivered, failed, ...opt("skipped", each.find((one) => one.skipped === HELD.skipped)?.skipped ?? each[0]?.skipped) };
};

const endingOf = (card: RosterCard): string | undefined => (card.answeredAt === undefined ? undefined : `finished-${card.answeredAt}`);

export const createPacedSender = ({ sender, agents, endings, reach, roster, presence, failed, now = Date.now, wake = defaultWake }: PaceDeps): PacedSender => {
    const people = new Map<string, Away>();
    const flying = asksOnTheirWay();
    let armed: { readonly at: number; readonly disarm: () => void } | undefined;
    let stopped = false;

    const awayOf = (email: string): Away => {
        const known = people.get(email);
        if (known !== undefined) {
            return known;
        }
        const away = freshAway();
        people.set(email, away);
        return away;
    };
    const leftAt = (email: string): number => presence.lastLooked(email)?.at ?? 0;
    const endingGrace = (email: string): number => (presence.lastLooked(email)?.handheld === true ? ASK_GRACE_MS : ENDING_GRACE_MS);

    const arm = (): void => {
        const due = [...people.values()].flatMap(({ held, reviewAt }) => [...held.map((one) => one.due), ...(reviewAt === undefined ? [] : [reviewAt])]);
        const at = due.length === 0 ? undefined : Math.min(...due);
        if (stopped || armed?.at === at) {
            return;
        }
        armed?.disarm();
        armed = at === undefined ? undefined : { at, disarm: wake(Math.max(0, at - now()), run) };
    };

    const reviewBy = (away: Away, at: number): void => {
        away.reviewAt = Math.min(away.reviewAt ?? at, at);
        arm();
    };

    // Rings them, or lets an ask join the one that did.
    const deliver = (email: string, { notification, to, weight = "ask" }: Push): Promise<PushDelivery> => {
        const away = awayOf(email);
        const joins = weight === "ask" && away.ask !== undefined && now() - away.ask.at < ASKS_JOIN_MS;
        if (!joins) {
            away.rungAt = now();
            away.ask = weight === "ask" ? { tag: notification.tag, at: now() } : away.ask;
        }
        return sender.notifyOne(joins ? { ...notification, quiet: true } : notification, to, email);
    };

    const hold = (email: string, held: Held): PushDelivery => {
        awayOf(email).held.push(held);
        arm();
        return HELD;
    };

    const toOne = async (email: string, push: Push): Promise<PushDelivery> => {
        const { notification, to, weight = "ask" } = push;
        const chosen = await reach(email);
        if (chosen === "all" || weight === "now") {
            return sender.notifyOne(notification, to, email);
        }
        if (weight === "news") {
            return chosen === "asks" ? UNWANTED : sender.notifyOne({ ...notification, quiet: true }, to, email);
        }
        const due = leftAt(email) + ASK_GRACE_MS;
        return due > now() ? hold(email, { ...push, due }) : deliver(email, push);
    };

    // The chats that finished since this person left and that they have not opened, theirs first; and how many they asked
    // for are still at work. An ending that stands and is not told yet is still on its way.
    const standing = async (email: string, away: Away) => {
        const caller = (await roster()).callerOf(email);
        const cards =
            caller === undefined
                ? []
                : agents.list().flatMap((card) => {
                      const framed = isHomeConversationId(card.id) ? undefined : framedSummary(caller, card);
                      const entry = agents.entry(card.id);
                      return framed === undefined || entry === undefined ? [] : [{ card, framed, entry }];
                  });
        // After a restart nobody is known to have left: the last chat they opened says when they were last here.
        const left = leftAt(email) || Math.max(0, ...cards.map(({ framed }) => framed.seenAt ?? 0));
        const since = left - endings.standsMs;
        const chats: { readonly id: string; readonly title: string; readonly awaited: boolean }[] = [];
        let going = 0;
        for (const { card, framed, entry } of cards) {
            if (framed.news?.kind === "finished") {
                if (framed.news.at >= since && away.alone.get(card.id) !== framed.news.id) {
                    chats.push({ id: card.id, title: framed.title ?? "", awaited: card.told?.finished?.awaited === true });
                }
                continue;
            }
            const untold = card.board?.lane === "finished" && card.told?.finished?.turn !== card.answeredAt;
            if (endings.awaited(entry) && (turnInFlight(card) || supervising(card) || untold) && hears(recordFacts(entry), email, "finished")) {
                going += 1;
            }
        }
        return { chats: chats.toSorted((a, b) => Number(b.awaited) - Number(a.awaited)), going };
    };

    // What the endings since they left come to for this person now: a ring, the summary rewritten without one, or nothing yet.
    const review = async (email: string, away: Away): Promise<void> => {
        away.reviewAt = undefined;
        if ((await reach(email)) !== "smart") {
            return;
        }
        const { chats, going } = await standing(email, away);
        // Back meanwhile, which forgot them, or everything was read elsewhere.
        if (people.get(email) !== away || chats.length === 0) {
            return;
        }
        const next = Math.max(leftAt(email), away.rungAt) + away.gap;
        const rings = away.owed && (going === 0 || now() >= next);
        if (!rings && away.owed) {
            reviewBy(away, next);
        }
        if (!rings && !away.behind) {
            return;
        }
        if (rings) {
            away.gap = going === 0 ? away.gap : Math.min(away.gap * 2, MOST_GAP_MS);
            away.rungAt = now();
            away.owed = false;
        }
        away.behind = false;
        const [only] = chats;
        const words = chats.length === 1 && rings && !away.summarised && only !== undefined ? away.words.get(only.id) : undefined;
        if (words !== undefined && only !== undefined) {
            const card = agents.list().find((one) => one.id === only.id);
            away.alone.set(only.id, card === undefined ? undefined : endingOf(card));
            await sender.notifyOne(words, peopleAudience([email]), email);
            return;
        }
        away.summarised = true;
        await sender.notifyOne({ ...finishedSummary(chats, going), ...(rings ? {} : { quiet: true as const }) }, peopleAudience([email]), email);
    };

    const back = (): void => {
        const here = presence.here();
        for (const email of people.keys()) {
            if (here.has(email)) {
                people.delete(email);
            }
        }
        arm();
    };

    const run = (): void => {
        armed = undefined;
        back();
        const at = now();
        for (const [email, away] of people) {
            for (const held of away.held.filter((one) => one.due <= at)) {
                away.held.splice(away.held.indexOf(held), 1);
                if (held.still?.() !== false) {
                    flying.track(held.notification, deliver(email, held)).catch(failed);
                }
            }
            if (away.reviewAt !== undefined && away.reviewAt <= at) {
                review(email, away).catch(failed);
            }
        }
        arm();
    };

    const endedFor = async (email: string, ending: Ending, to: Audience): Promise<void> => {
        const chosen = await reach(email);
        const entry = agents.entry(ending.id);
        const asked = ending.tell.some((person) => person.toLowerCase() === email) || (entry !== undefined && wantsEveryEnding(recordFacts(entry), email));
        if (chosen === "all") {
            await sender.notifyOne(ending.words, to, email);
            return;
        }
        if (asked || (ending.said === true && chosen === "smart")) {
            const away = awayOf(email);
            away.alone.set(ending.id, entry?.answeredAt === undefined ? undefined : `finished-${entry.answeredAt}`);
            await toOne(email, { notification: ending.words, to, weight: "said" });
            return;
        }
        if (chosen === "asks") {
            return;
        }
        const away = awayOf(email);
        away.words.set(ending.id, ending.words);
        away.owed ||= ending.awaited;
        away.behind = true;
        reviewBy(away, Math.max(now(), leftAt(email) + endingGrace(email)));
    };

    const unsubscribe = presence.visits(back);
    return {
        ...sender,
        // Presence is read as the push is asked for, not once the store answers (push.ts).
        notifyIfAway: (notification, to, terms = {}) => {
            const here = presence.here();
            const work = async (): Promise<PushDelivery> => {
                const { registered, members, unnamed } = await sender.reached(to);
                if (!registered || (members.length === 0 && !unnamed)) {
                    return { delivered: 0, failed: 0, skipped: registered ? "nobody it is for has a device" : "no device registered" };
                }
                return together(
                    await Promise.all([
                        ...members.map((email) => (here.has(email) ? WATCHING : toOne(email, { notification, to, ...terms }))),
                        ...(unnamed ? [sender.notifyUnnamed(notification, to)] : []),
                    ]),
                );
            };
            return flying.track(notification, work());
        },
        ended: async (ending, to) => {
            const here = presence.here();
            const { members } = await sender.reached(to);
            await Promise.all(members.filter((email) => !here.has(email)).map((email) => endedFor(email, ending, to)));
        },
        withdraw: async (replacement) => {
            // One still being weighed may yet be held, so that is let settle first.
            await flying.landed(replacement.tag);
            for (const away of people.values()) {
                away.held.splice(0, away.held.length, ...away.held.filter((one) => one.notification.tag !== replacement.tag));
                away.ask = away.ask?.tag === replacement.tag ? undefined : away.ask;
            }
            arm();
            return sender.withdraw(replacement);
        },
        stop: () => {
            stopped = true;
            armed?.disarm();
            armed = undefined;
            unsubscribe();
        },
    };
};
