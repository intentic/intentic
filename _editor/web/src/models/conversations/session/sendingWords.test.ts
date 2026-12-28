import type { ConversationQueue } from "@intentic/sandbox-contract/schemas/agent";
import { shallowRef } from "vue";
import type { ChatMessage } from "../transcript/transcript";
import { SENDING_SEEN_MS, SendingList, STOOD_SEEN_MS } from "./sendingWords";

// What stands as sending, against a queue and a transcript that are nothing but refs.
const listOf = () => {
    const queue = shallowRef<ConversationQueue | undefined>();
    const messages = shallowRef<readonly ChatMessage[]>([]);
    return { list: new SendingList({ queue, messages }), queue, messages };
};

afterEach(() => {
    jest.useRealTimers();
});

describe(`words on their way`, () => {
    it(`is not taken for a row before its id is named, nor for words still waiting to send`, () => {
        const { list, messages } = listOf();
        const key = list.begin(`ship it`, []);
        messages.value = [{ id: 1, role: `user`, text: `ship it`, messageId: `m1`, unsent: true }];

        expect(list.shown.value).toHaveLength(1);
        list.named(key, `m1`);
        expect(list.shown.value).toHaveLength(1);
        messages.value = [{ id: 1, role: `user`, text: `ship it`, messageId: `m1` }];
        expect(list.shown.value).toEqual([]);
    });

    it(`goes after a while when taken words are never shown here`, () => {
        jest.useFakeTimers();
        const { list } = listOf();
        const key = list.begin(`ship it`, []);
        list.named(key, `m1`);

        list.taken(key);
        jest.advanceTimersByTime(SENDING_SEEN_MS - 1);
        expect(list.shown.value).toHaveLength(1);
        jest.advanceTimersByTime(1);
        expect(list.shown.value).toEqual([]);
    });

    // One turn joins what waited together in one row, which names only the first of them.
    it(`keeps words that left the queue together until the row that joins them, and never fades them in`, () => {
        jest.useFakeTimers();
        const { list, messages } = listOf();
        list.standOn([
            { id: `m1`, text: `ship it` },
            { id: `m2`, text: `and the docs`, attachments: [`a.png`] },
        ]);
        list.standOn([{ id: `m1`, text: `ship it` }]);
        jest.advanceTimersByTime(STOOD_SEEN_MS - 1);
        expect(list.shown.value.map(({ text, attachments, stood }) => [text, attachments, stood])).toEqual([
            [`ship it`, [], true],
            [`and the docs`, [`a.png`], true],
        ]);
        messages.value = [{ id: 1, role: `user`, text: `ship it\n\nand the docs`, messageId: `m1` }];
        expect(list.shown.value).toEqual([]);
    });
});
