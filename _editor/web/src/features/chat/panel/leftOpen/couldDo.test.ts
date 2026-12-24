import "@intentic/testing/dom";
import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { Conversation } from "../../../../models/conversations/session/conversation";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { doThese } from "./couldDo";

// Do these sends what the last turn left as the next message, in a fresh session where the chat has grown large.
const LEXER: LeftOpenItem = { id: `i1`, kind: `work`, text: `The lexer is untouched` };
const DOCS: LeftOpenItem = { id: `i2`, text: `The docs still name the old flag` };
// SAFETY: only what the card says of its context, its cache and whether a turn runs is read.
const LARGE = {
    status: `ready`,
    attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
    freshPays: `now`,
    updatedAt: 0,
} as unknown as FleetAgent;

const pressed = (items: readonly LeftOpenItem[], card: FleetAgent = LARGE) => {
    const chat = new Conversation(`c1`);
    chat.draft.value = `half a thought`;
    const words = doThese(chat, items, card, 1);
    return { words, fresh: chat.startFresh.value, draft: chat.draft.value };
};

it(`names every item, and leaves what is typed in the composer alone`, () => {
    expect(pressed([LEXER, DOCS])).toEqual({
        words: expect.stringContaining(`- The lexer is untouched\n- The docs still name the old flag`),
        fresh: true,
        draft: `half a thought`,
    });
});

it(`stays in the session of a chat a fresh start would not pay for`, () => {
    expect(pressed([LEXER], { ...LARGE, freshPays: undefined }).fresh).toBe(false);
});
