import type { S2sThread, S2sThreadMessage } from "@intentic/sandbox-contract/schemas/s2s";
import { unstubbed } from "@intentic/testing";
import { chatAnswered, chatsThere } from "./chatsThere";

// Which chat over there a message reaches, worked out as that sandbox does (s2s/chats/hearers.ts `answeredChat` in the
// daemon), so the composer names the chat that will hear it before it goes.

const said = (id: string, sentAt: number, extra: Partial<S2sThreadMessage> = {}): S2sThreadMessage =>
    unstubbed<S2sThreadMessage>(`message`, { id, thread: `t1`, direction: `in`, kind: `message`, text: id, attachments: [], sentAt, fromChat: undefined, ...extra });
const thread = (id: string, ...messages: S2sThreadMessage[]): S2sThread => ({ thread: unstubbed(`thread`, { id }), messages });

const THREADS = [
    thread(`t1`, said(`m1`, 1, { fromChat: `finch` }), said(`m2`, 2, { direction: `out` }), said(`m3`, 3, { fromChat: `wren` })),
    thread(`t2`, said(`m4`, 4, { fromChat: `finch` }), said(`m5`, 5)),
    thread(`t3`, said(`m6`, 6, { kind: `report`, fromChat: `owl` })),
];

it(`lists each chat that wrote here once, the last to write first`, () => {
    expect(chatsThere(THREADS)).toEqual([`finch`, `wren`]);
});

it(`reaches the chat that sent the message answered, else the last to write in the thread, and none where a person did`, () => {
    const answering = (thread: number, at: number) => {
        const message = THREADS[thread]!.messages[at]!;
        return chatAnswered(THREADS, `t1`, message);
    };
    expect(chatAnswered(THREADS, `t1`, undefined)).toBe(`wren`);
    expect(answering(0, 0)).toBe(`finch`);
    // An answer to this side's own words says nothing of whom it is for, so the thread does.
    expect(answering(0, 1)).toBe(`wren`);
    // The last words there are a person's.
    expect(chatAnswered(THREADS, `t2`, undefined)).toBeUndefined();
    // A report is no chat's to be answered in, and a new topic answers nobody.
    expect([chatAnswered(THREADS, `t3`, undefined), chatAnswered(THREADS, undefined, undefined)]).toEqual([undefined, undefined]);
});
