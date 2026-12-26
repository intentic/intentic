import { homeTalkOf, homeTalkQuery } from "./homeTalk";

test.each([
    [`the assistant's own conversation`, {}, { conversationId: undefined, sandboxId: undefined }],
    [`one in this sandbox`, { conversationId: `calm-1` }, { conversationId: `calm-1`, sandboxId: undefined }],
    [`one in another sandbox`, { conversationId: `calm-1`, sandboxId: `box-2` }, { conversationId: `calm-1`, sandboxId: `box-2` }],
])(`an address names %s and reads back as it`, (_name, talk, read) => {
    // SAFETY: the query holds one string, which a location's query reads back as it was written.
    expect(homeTalkOf(homeTalkQuery(talk) as Record<string, string>)).toEqual(read);
});

test(`the bare address is the room`, () => {
    expect(homeTalkOf({})).toBeUndefined();
    expect(homeTalkOf({ show: `models` })).toBeUndefined();
});
