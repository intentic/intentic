import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { useT } from "@intentic/ui/i18n";
import { computed } from "vue";
import { usePaneView } from "../../../../models/conversations/panel/useChat-view";
import { useAgents } from "../../../../models/fleet/useAgents";
import { type SecretToKeep, secretGiven, useSecretAnswer } from "../../composer/answer/secretAnswer";
import { freshOffered } from "../../composer/next/composerNext";
import { type PendingAttachment, uploading } from "../../drafts/useChatAttachments";
import { useDock } from "../../dock/dockSeats";
import {
    answersMessage,
    forgetLeftAnswers,
    type GivenAnswer,
    isAnswered,
    isOffer,
    isSettled,
    isSkipped,
    type LeftAnswer,
    leftAnswer,
    setLeftAnswer,
    skipOf,
} from "./leftAnswers";
import { useLeftOpen } from "./leftOpen";
import { useOfferedSend } from "./offeredSend";

// A value still to be stored; one of a thing turned down never is.
const hasSecret = ({ answer: { pick, secret } }: GivenAnswer): boolean => pick !== `skip` && secretGiven(secret);

// WHAT A REPLY LEFT OPEN, ITS ANSWERS SO FAR, AND THE ONE MESSAGE THEY GO OUT IN, for the line that asks one at a time
// (ChatLeftOpen) and the list of them all (LeftOpenList) alike.

/** `reads`: whether this pane offers them at all, to a reader who may answer. */
export const useLeftSending = (reads: () => boolean, answeredHere: () => void) => {
    const t = useT();
    const { conversation } = usePaneView();
    const secrets = useSecretAnswer(() => conversation.value);
    const { setAsideLeftOpen } = useAgents();
    const { agent, held, ...open } = useLeftOpen();
    const forYou = computed(() => (reads() ? open.forYou.value : []));
    const couldDo = computed(() => (reads() ? open.couldDo.value : []));
    const id = computed(() => conversation.value.conversationId);

    const items = computed(() => [...forYou.value, ...couldDo.value]);
    const asks = computed(() => forYou.value.length > 0);
    const { way, say, sendLabel, doLabel, icon, hint } = useOfferedSend(() => items.value.length > 0);

    const given = computed(() => items.value.map((item): GivenAnswer => ({ item, answer: leftAnswer(id.value, item) })));
    const answered = computed(() => given.value.filter(({ answer }) => isAnswered(answer)));
    const sendsFile = computed(() => given.value.some(({ answer }) => uploading(answer.files ?? [])));

    // What is in the message box goes with a press that sends, as the answers go with it at the box's own send (`carry`).
    // Where the press only writes them into the box, they join it there.
    const dock = useDock();
    const box = computed(() => {
        const under = dock?.box.value;
        return way.value !== `draft` && under?.rides.value === true ? under : undefined;
    });
    // With words of the reader's own to go beside it, only a skip still ends there.
    const settles = (one: GivenAnswer): boolean => (box.value === undefined ? isSettled(one) : isSkipped(one));
    // Nothing in them for the agent, so the press over them sends nothing.
    const onlySettled = computed(() => answered.value.length > 0 && answered.value.every(settles));

    // Off the record with the answer it got, which the sandbox keeps: the next reply goes on mentioning what was turned
    // down, and read without it that was asked again.
    const setAside = (from: readonly GivenAnswer[]): void => {
        if (held.value !== undefined && from.length > 0) {
            void setAsideLeftOpen(id.value, held.value, new Map(from.map(({ item, answer: { pick, words } }) => [item.id, { pick, words }])));
            forgetLeftAnswers(
                id.value,
                from.map(({ item }) => item),
            );
        }
    };

    // What a send takes off the record, before the message goes: from then on a turn streams here, and nothing is held
    // (useLeftOpen). What settles by itself goes whatever becomes of the message. An offer taken up stays on it, since the next
    // closing reads the selection from the message that actually ran. A question drafted into the box (`written`) waits too.
    // `noted`: the reader's own words go out with them.
    const spend = (from: readonly GivenAnswer[], { written = false, noted = false }): { readonly text: string; readonly files: readonly PendingAttachment[] } => {
        const text = answersMessage(from, noted) ?? ``;
        const sent = from.filter(({ answer }) => isAnswered(answer));
        const files = sent.flatMap(({ answer }) => answer.files ?? []).filter(({ status }) => status === `done`);
        setAside(sent.filter((one) => isSettled(one) || (!isOffer(one.item) && !written)));
        if (text !== `` && !written) {
            forgetLeftAnswers(
                id.value,
                sent.map(({ item }) => item),
            );
        }
        return { text, files };
    };

    // The values among the answers go to the store before a message does, and their references into it. Undefined where one
    // cannot be stored, and then nothing is sent: it stays in its field with why under it, and the ones before it stand as
    // the references they became.
    const store = async (from: readonly GivenAnswer[]): Promise<readonly GivenAnswer[] | undefined> => {
        const { conversationId } = conversation.value;
        const stored = new Map<string, LeftAnswer>();
        const values = from.filter(hasSecret).map(
            ({ item, answer: { pick, words, secret = `` } }): SecretToKeep => ({
                asked: item.text,
                value: secret,
                kept: (reference) => {
                    const answer = { pick, words: [words.trim(), reference].filter(Boolean).join(` `) };
                    stored.set(item.id, answer);
                    setLeftAnswer(conversationId, item, answer);
                },
            }),
        );
        if (!(await secrets.keep(values))) {
            return undefined;
        }
        return from.map((one) => ({ item: one.item, answer: { ...one.answer, ...stored.get(one.item.id), secret: undefined } }));
    };

    // Whether it went; with a value of one still being stored, not yet.
    const send = async (from: readonly GivenAnswer[]): Promise<boolean> => {
        const chat = conversation.value;
        const under = from.some((one) => isAnswered(one.answer) && !settles(one)) ? box.value : undefined;
        if (under !== undefined) {
            if (under.stuck.value) {
                return false;
            }
            for (const { item, answer } of from.filter((one) => isAnswered(one.answer))) {
                setLeftAnswer(id.value, item, answer);
            }
            under.send();
            return !from.some(hasSecret);
        }
        // Gone at the press where there is nothing to store first.
        const stored = from.some(hasSecret) ? await store(from) : from;
        // Another chat in this pane meanwhile: the answers stand on the one they were given in, for its own press.
        if (stored === undefined || conversation.value !== chat) {
            return false;
        }
        // Offers alone need little of what the last turn read, so where the chat has grown large the next one starts fresh,
        // as picked on the composer's own pill. An answer is to a question that session asked.
        const fresh = !asks.value && freshOffered(agent.value, Date.now());
        const { text, files } = spend(stored, { written: way.value === `draft` });
        if (text === ``) {
            return true;
        }
        if (fresh) {
            chat.nextWay.value = `summary`;
        }
        say(text, files);
        answeredHere();
        return true;
    };

    // What the one press over all of them does now: takes every offer while nothing is picked, else sends what is.
    const takesAll = computed(() => !asks.value && answered.value.length === 0);
    const sendWords = computed(() => {
        if (takesAll.value) {
            return doLabel(t(`chat.chatLeftOpen.doAll`));
        }
        const count = Math.max(answered.value.length, 1);
        if (onlySettled.value) {
            return answered.value.every(isSkipped) ? t(`chat.chatLeftOpen.skipCount`, { count }) : t(`chat.chatLeftOpen.done`);
        }
        // Offers aren't part of the question counter beside this press.
        return sendLabel(answered.value.some(({ item }) => isOffer(item)) ? t(`ui.action.send`) : t(`chat.chatLeftOpen.send`, { count }, count));
    });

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
        icon: computed(() => (onlySettled.value ? undefined : icon.value)),
        hint: computed(() => (onlySettled.value ? undefined : (hint.value ?? (box.value === undefined ? undefined : t(`chat.dock.withBox`))))),
        /** Whether an answer ends at the press that gives it, with nothing sent. */
        settles,
        /** What is in the message box would go with them and cannot yet (DockBox). */
        stuck: computed(() => !onlySettled.value && box.value?.stuck.value === true),
        doLabel,
        sendLabel,
        /** Whether an answer may be a secret here, and why the last one given could not be stored. */
        secrets,
        /** Nothing goes while a value is being stored, or a file is still on its way up. */
        waits: computed(() => secrets.busy.value || sendsFile.value),
        /** Keeps an answer to one of several, sent with the rest. */
        answer: (item: LeftOpenItem, answer: LeftAnswer): void => setLeftAnswer(id.value, item, answer),
        /** Sends the answer to one item alone, there and then. */
        reply: (item: LeftOpenItem, answer: LeftAnswer): void => void send([{ item, answer }]),
        skip: (from: readonly LeftOpenItem[]): void => setAside(from.map(skipOf)),
        /** Once no question is left that the agent has to hear about, they come off the record there and then. */
        settle: (): void => {
            const questions = given.value.filter(({ item }) => !isOffer(item));
            if (questions.every(settles)) {
                setAside(questions);
            }
        },
        /** Sends every answer there is, or takes every offer while none is picked; whether it went. */
        sendAll: async (): Promise<boolean> => {
            if (takesAll.value) {
                return send(items.value.map((item) => ({ item, answer: { pick: `do`, words: `` } })));
            }
            return answered.value.length > 0 && send(given.value);
        },
        /** Whether a file of theirs is still going up, and the store of the secrets among them, for `carry`. */
        uploading: sendsFile,
        store: computed(() => (given.value.some(hasSecret) ? async (): Promise<boolean> => (await store(given.value)) !== undefined : undefined)),
        /**
         * The reader's next message with every answer given so far before it, spent by going out in it, and the question it
         * was written under where there are several (`about`). One with no answer goes unnamed, unlike in a message of
         * answers alone (`send`): the words may well answer it, and what still needs one is asked again.
         */
        carry: (message: string, about?: LeftOpenItem): ReturnType<typeof spend> => {
            const { text, files } = spend(answered.value, { noted: true });
            return { text: [text, about === undefined ? `` : `> ${about.text}`, message].filter(Boolean).join(`\n\n`), files };
        },
    };
};

export type LeftSending = ReturnType<typeof useLeftSending>;
