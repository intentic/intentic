import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { useAgents } from "../../../../models/fleet/useAgents";
import { freshOffered } from "../../composer/fresh/composerFresh";
import {
    answersMessage,
    forgetLeftAnswers,
    type GivenAnswer,
    isAnswered,
    isOffer,
    isSkipped,
    leftAnswer,
    type LeftPick,
    setLeftAnswer,
    skipOf,
} from "./leftAnswers";
import { useLeftOpen } from "./leftOpen";
import { useOfferedSend } from "./offeredSend";

// WHAT A REPLY LEFT OPEN, ITS ANSWERS SO FAR, AND THE ONE MESSAGE THEY GO OUT IN, for the line that asks one at a time
// (ChatLeftOpen) and the list of them all (LeftOpenList) alike.

export const useLeftSending = (answeredHere: () => void) => {
    const t = useT();
    const { conversation } = usePaneView();
    const { setAsideLeftOpen } = useAgents();
    const { agent, held, forYou, couldDo } = useLeftOpen();
    const id = computed(() => conversation.value.conversationId);

    const items = computed(() => [...forYou.value, ...couldDo.value]);
    const asks = computed(() => forYou.value.length > 0);
    const { way, say, sendLabel, doLabel, icon, hint } = useOfferedSend(() => items.value.length > 0);

    const given = computed(() => items.value.map((item): GivenAnswer => ({ item, answer: leftAnswer(id.value, item) })));
    const answered = computed(() => given.value.filter(({ answer }) => isAnswered(answer)));
    const onlySkips = computed(() => answered.value.length > 0 && answered.value.every(isSkipped));

    // Off the record with the answer it got, which the sandbox keeps: the next reply goes on mentioning what was turned
    // down, and read without it that was asked again.
    const setAside = (from: readonly GivenAnswer[]): void => {
        if (held.value !== undefined && from.length > 0) {
            void setAsideLeftOpen(id.value, held.value, new Map(from.map(({ item, answer }) => [item.id, answer])));
            forgetLeftAnswers(
                id.value,
                from.map(({ item }) => item),
            );
        }
    };

    // What a send takes off the record, before the message goes: from then on a turn streams here, and nothing is held
    // (useLeftOpen). What is skipped goes whatever becomes of the message. An offer taken up stays on it, since the next
    // closing says whether it was done, and so does a question whose answer is only written into the message box (`written`),
    // until that is sent.
    const spend = (from: readonly GivenAnswer[], written: boolean): string => {
        const message = answersMessage(from) ?? ``;
        const sent = from.filter(({ answer }) => isAnswered(answer));
        setAside(sent.filter((one) => isSkipped(one) || (!isOffer(one.item) && !written)));
        if (message !== `` && !written) {
            forgetLeftAnswers(
                id.value,
                sent.map(({ item }) => item),
            );
        }
        return message;
    };

    const send = (from: readonly GivenAnswer[]): void => {
        // Offers alone need little of what the last turn read, so where the chat has grown large the next one starts fresh,
        // as the composer's own switch would have it. An answer is to a question that session asked.
        const fresh = !asks.value && freshOffered(agent.value, Date.now());
        const message = spend(from, way.value === `draft`);
        if (message === ``) {
            return;
        }
        if (fresh) {
            conversation.value.startFresh.value = true;
        }
        say(message);
        answeredHere();
    };

    // What the one press over all of them does now: takes every offer while nothing is picked, else sends what is.
    const takesAll = computed(() => !asks.value && answered.value.length === 0);
    const sendWords = computed(() => {
        if (takesAll.value) {
            return doLabel(t(`chat.chatLeftOpen.doAll`));
        }
        const count = Math.max(answered.value.length, 1);
        return onlySkips.value ? t(`chat.chatLeftOpen.skipCount`, { count }) : sendLabel(t(`chat.chatLeftOpen.send`, { count }, count));
    });
    const picked = (from: readonly LeftOpenItem[], pick: LeftPick): void => send(from.map((item) => ({ item, answer: { pick, words: `` } })));

    return {
        id,
        run: computed(() => held.value?.run ?? ``),
        forYou,
        couldDo,
        items,
        asks,
        given,
        answered,
        takesAll,
        sendWords,
        /** The glyph of a send that does not go now, and why. */
        icon: computed(() => (onlySkips.value ? undefined : icon.value)),
        hint: computed(() => (onlySkips.value ? undefined : hint.value)),
        doLabel,
        /** Keeps an answer to one of several, sent with the rest. */
        answer: (item: LeftOpenItem, pick: LeftPick): void => setLeftAnswer(id.value, item, { pick, words: `` }),
        /** Sends the answer to one item alone, there and then. */
        reply: (item: LeftOpenItem, pick: LeftPick): void => send([{ item, answer: { pick, words: `` } }]),
        skip: (from: readonly LeftOpenItem[]): void => setAside(from.map(skipOf)),
        sendAll: (): void => {
            if (takesAll.value) {
                picked(items.value, `do`);
            } else if (answered.value.length > 0) {
                send(given.value);
            }
        },
        /**
         * The reader's next message with every answer given so far before it, spent by going out in it, and the question it
         * was written under where there are several (`about`). One with no answer goes unnamed, unlike in a message of
         * answers alone (`send`): the words may well answer it, and what still needs one is asked again.
         */
        carry: (message: string, about?: LeftOpenItem): string =>
            [spend(answered.value, false), about === undefined ? `` : `> ${about.text}`, message].filter(Boolean).join(`\n\n`),
    };
};

export type LeftSending = ReturnType<typeof useLeftSending>;
