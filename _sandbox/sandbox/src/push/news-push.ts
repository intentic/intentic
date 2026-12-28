import { isHomeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { automationOf } from "@intentic/sandbox-contract/models/agent-stack";
import type { BoardWhy } from "@intentic/sandbox-contract/schemas/agent-board";
import type { PushNotification } from "@intentic/sandbox-contract/schemas/push";
import type { Caller } from "../auth/auth.js";
import { type Reader as MarkReader, readerOf } from "../auth/scope/read-markers.js";
import type { ToldNews } from "../conversations/news/news-desk.js";
import type { PersistedAgent } from "../conversations/registry/agents-store.js";
import { assistantSaid, isLeftWaiting, leftWaiting, turnFinished } from "./notifications.js";
import type { PacedSender } from "./pace/pace.js";
import { askedAudience, finishedAudience } from "./push-audience.js";

// THE FLEET'S NEWS ON A PHONE: what the news desk told (conversations/news/news-desk.ts), which every window sounds from
// too, worded for the lock screen. Until 2026-12-26 a turn's end pushed by itself, at once, so a failure the sandbox ran
// again by itself, and a reply its agent went on from, each reached a phone as an ending.

// The asks that failed rather than wait for anything of the reader's own.
const FAILED: ReadonlySet<BoardWhy> = new Set(["limit", "failure", "error", "interrupted"]);

// What this ask says, or nothing where a push of its own says it already: a parked card (awaiting-detail.ts) and a need
// (needs/needs-slice.ts) push themselves with what exactly they ask, and an automation's run is told of by what runs it
// (automations/fire/run-fire.ts).
const askWords = ({ card, turn }: ToldNews): PushNotification | undefined => {
    const why = card.board?.why ?? "none";
    if (FAILED.has(why)) {
        const error = turn?.outcome.error ?? card.failure;
        return turnFinished(card.id, turn?.prompt ?? card.title ?? "", { ok: false, ...(error === undefined ? {} : { error }) });
    }
    return isLeftWaiting(why) ? leftWaiting(card.id, why, card.title) : undefined;
};

// A person's assistant is the one conversation that writes to them, so what they are sent of it is what it said.
const endingWords = ({ card, turn }: ToldNews): PushNotification => {
    const said = turn?.closing?.trim() ?? "";
    return isHomeConversationId(card.id) && said !== "" ? assistantSaid(card.id, said) : turnFinished(card.id, turn?.prompt ?? card.title ?? "", { ok: true });
};

/** Tells the phones and browsers of the people this news is for, while they are away. */
export const pushNews = async (
    services: {
        readonly agents: { readonly entry: (id: string) => PersistedAgent | undefined };
        readonly pushSender: Pick<PacedSender, "notifyIfAway" | "ended">;
        /** Who each person is on the roster now (member-caller.ts rosterReader), for whose read marker theirs is. */
        readonly roster: () => Promise<{ readonly callerOf: (email: string) => Caller | undefined }>;
    },
    news: ToldNews,
): Promise<void> => {
    const { card } = news;
    const entry = services.agents.entry(card.id);
    if (entry === undefined) {
        return;
    }
    if (news.kind === "asks") {
        const words = automationOf(card) === undefined || entry.typed !== undefined ? askWords(news) : undefined;
        if (words !== undefined) {
            // Held for somebody who only just left, it is sent only if it still waits by then.
            const still = (): boolean => services.agents.entry(card.id)?.news?.asks !== undefined;
            await services.pushSender.notifyIfAway(words, askedAudience(services.agents.entry, card.id), { still });
        }
        return;
    }
    const { callerOf } = await services.roster();
    const markerOf = (email: string): MarkReader => {
        const caller = callerOf(email);
        // Off the roster since: the sender drops them, whatever they had read.
        return caller === undefined ? { email } : readerOf(caller);
    };
    // The record has let go of whoever asked to be told of this one, so they are put back for the asking.
    const heard = news.tell.length === 0 ? entry : { ...entry, social: { ...entry.social, tellWhenDone: [...news.tell] } };
    const to = finishedAudience(heard, markerOf);
    const { awaited, tell } = news;
    await services.pushSender.ended({ id: card.id, words: endingWords(news), awaited, tell, said: isHomeConversationId(card.id) }, to);
};
