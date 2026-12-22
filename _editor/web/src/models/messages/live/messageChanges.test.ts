import type { S2sReact, S2sThreadMessage } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { S2S_THREADS } from "../../../lib/queryKeys";
import { queryClient } from "../../../lib/queryPersistence";
import { inSetup, provided } from "../../../testing/inSetup";
import { forgetOperations } from "../../../workbench/operations/operations";
import { changesUndelivered, MESSAGE_REACTIONS, mayEdit, messageChips, useEdit, useReactions, withPresses } from "./messageChanges";
import { MESSAGES_API, type MessagesApi } from "../messagesApi";

// What changes a message after it was sent: the reactions on it, drawn as pressed before the daemon answers and sent one
// at a time in the order pressed, and new words for the reader's own. Nothing is said about a change that got there.

const ID = `0190a5b2-0000-7000-8000-000000000001`;
const AT = 1_790_000_000_000;
const sent = (over: Partial<S2sThreadMessage> = {}): S2sThreadMessage => ({
    id: ID,
    thread: `t-1`,
    contact: `c-ada`,
    direction: `out`,
    kind: `message`,
    text: `Ship it`,
    attachments: [],
    sentAt: AT,
    read: true,
    by: { kind: `person`, email: `Maya@Example.com` },
    delivery: { state: `sent`, attempts: 1 },
    ...over,
});
const left = (...emojis: string[]) => ({ emojis, at: AT });

const open = <T>(api: Partial<MessagesApi>, setup: () => T) =>
    inSetup(setup, { provides: [provided(MESSAGES_API, unstubbed<MessagesApi>(`messages`, api))] });

afterEach(() => {
    forgetOperations();
    queryClient.removeQueries({ queryKey: S2S_THREADS.of() });
});

describe(`a message's reactions`, () => {
    it(`are one chip an emoji, the contact's first, each saying whose it is`, () => {
        expect(messageChips([`🎉`, `👀`], [`👍`, `🎉`])).toEqual([
            { emoji: `🎉`, ours: true, theirs: true },
            { emoji: `👀`, ours: false, theirs: true },
            { emoji: `👍`, ours: true, theirs: false },
        ]);
        expect(messageChips([], [])).toEqual([]);
    });

    it(`stand as they will once every press is answered`, () => {
        const on = (emoji: string): S2sReact => ({ emoji, on: true });
        const off = (emoji: string): S2sReact => ({ emoji, on: false });
        expect(withPresses([`👍`], [on(`❤️`), off(`👍`), on(`❤️`)])).toEqual([`❤️`]);
        expect(withPresses([`👍`], [off(`🎉`)])).toEqual([`👍`]);
    });

    it(`offer each emoji once in the picker`, () => {
        expect(new Set(MESSAGE_REACTIONS).size).toBe(MESSAGE_REACTIONS.length);
        expect(MESSAGE_REACTIONS[0]).toBe(`👍`);
    });

    it(`are drawn as they are pressed, and go out one at a time in that order`, async () => {
        const asked: S2sReact[] = [];
        const answers: PromiseWithResolvers<S2sThreadMessage>[] = [];
        const react = (_id: string, reaction: S2sReact): Promise<S2sThreadMessage> => {
            asked.push(reaction);
            const answer = Promise.withResolvers<S2sThreadMessage>();
            answers.push(answer);
            return answer.promise;
        };
        const message = sent({ reactions: { theirs: left(`🎉`) } });
        const { result, stop } = open({ react }, () => useReactions(() => message));
        const first = result.press(`🎉`);
        const second = result.press(`🎉`);
        const third = result.press(`👍`);
        expect(result.chips.value).toEqual([
            { emoji: `🎉`, ours: false, theirs: true },
            { emoji: `👍`, ours: true, theirs: false },
        ]);
        await waitFor(() => expect(asked).toEqual([{ emoji: `🎉`, on: true }]));
        answers[0]?.resolve(message);
        await first;
        await waitFor(() => expect(asked).toHaveLength(2));
        answers[1]?.resolve(message);
        await second;
        await waitFor(() => expect(asked).toHaveLength(3));
        answers[2]?.resolve(message);
        await third;
        expect(asked).toEqual([
            { emoji: `🎉`, on: true },
            { emoji: `🎉`, on: false },
            { emoji: `👍`, on: true },
        ]);
        stop();
    });

    it(`lose a press the daemon refused, and say so`, async () => {
        const { result, stop } = open({ react: () => Promise.reject(new Error(`This contact is blocked`)) }, () => useReactions(() => sent()));
        const pressing = result.press(`👍`);
        expect(result.worn.value.has(`👍`)).toBe(true);
        await pressing;
        expect(result.chips.value).toEqual([]);
        expect(result.failure.value?.detail).toBe(`This contact is blocked`);
        stop();
    });
});

describe(`new words for a message`, () => {
    it(`are the reader's to give only to what they sent, and what the contact has or will have`, () => {
        expect(mayEdit(sent(), `maya@example.com`)).toBe(true);
        expect(mayEdit(sent({ delivery: { state: `queued`, attempts: 2 } }), `maya@example.com`)).toBe(true);
        expect(mayEdit(sent({ delivery: { state: `undelivered`, attempts: 9 } }), `maya@example.com`)).toBe(false);
        expect(mayEdit(sent(), `sam@example.com`)).toBe(false);
        expect(mayEdit(sent(), undefined)).toBe(false);
        expect(mayEdit(sent({ direction: `in` }), `maya@example.com`)).toBe(false);
        expect(mayEdit(sent({ kind: `report` }), `maya@example.com`)).toBe(false);
    });

    it(`are taken once the daemon has them, and the threads are read again`, async () => {
        queryClient.setQueryData(S2S_THREADS.of(), { threads: [], requests: 0 });
        const edits: [string, string][] = [];
        const edit = async (id: string, text: string): Promise<S2sThreadMessage> => {
            edits.push([id, text]);
            return sent({ text });
        };
        const { result, stop } = open({ edit }, () => useEdit(() => ID));
        await result.save(`Ship it on Monday`);
        expect(result.saved.value).toBe(true);
        expect(edits).toEqual([[ID, `Ship it on Monday`]]);
        expect(queryClient.getQueryState(S2S_THREADS.of())?.isInvalidated).toBe(true);
        stop();
    });

    it(`are not taken when the daemon refuses them, and why stays on the message`, async () => {
        const { result, stop } = open({ edit: () => Promise.reject(new Error(`Only its sender may`)) }, () => useEdit(() => ID));
        await result.save(`Ship it on Monday`);
        expect(result.saved.value).toBe(false);
        expect(result.failure.value?.detail).toBe(`Only its sender may`);
        stop();
    });
});

describe(`a change under its message`, () => {
    it(`is silent while it goes and once it is there`, () => {
        expect(changesUndelivered({ edited: { at: AT, delivery: { state: `queued`, attempts: 3 } }, reactions: { ours: { ...left(`👍`), delivery: { state: `sent`, attempts: 1 } } } })).toEqual([]);
        expect(changesUndelivered({ reactions: { theirs: left(`👍`) } })).toEqual([]);
    });

    it(`says which one did not get there, and why`, () => {
        const reason = `its daemon is too old for this`;
        const notices = changesUndelivered({
            edited: { at: AT, delivery: { state: `undelivered`, attempts: 1, reason } },
            reactions: { ours: { ...left(`👍`), delivery: { state: `undelivered`, attempts: 1 } } },
        });
        expect(notices.map(({ what }) => what)).toEqual([`edit`, `reactions`]);
        expect(notices[0]?.words).toEndWith(` · ${reason}`);
        expect(notices[1]?.words).not.toContain(`·`);
    });
});
