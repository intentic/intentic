import "@intentic/testing/dom";
import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { Conversation } from "../../../../models/conversations/session/conversation";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { carryInto } from "./carryOn";

// Carry on puts what the last turn left into the composer, and where the chat has grown large turns its Start fresh on,
// except for a decision alone, which is made on what was just said.
const LEXER: LeftOpenItem = { id: `i1`, kind: `work`, text: `The lexer is untouched` };
const NAME: LeftOpenItem = { id: `i2`, kind: `owner`, text: `Pick a name for the flag` };
// SAFETY: only what the card says of its context, its cache and whether a turn runs is read.
const LARGE = {
    status: `ready`,
    attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
    freshPays: `now`,
    updatedAt: 0,
} as unknown as FleetAgent;

const carried = (items: readonly LeftOpenItem[], card: FleetAgent = LARGE, typed = ``) => {
    const chat = new Conversation(`c1`);
    chat.draft.value = typed;
    carryInto(chat, items, card, 1);
    return { words: chat.draft.value, fresh: chat.startFresh.value };
};

it(`carries work on in a fresh session where the chat has grown large`, () => {
    expect(carried([LEXER])).toEqual({ words: expect.stringContaining(`The lexer is untouched`), fresh: true });
});

it(`starts fresh for a list with any work on it, and stays for decisions alone`, () => {
    expect(carried([LEXER, NAME])).toEqual({ words: expect.stringContaining(`- The lexer is untouched\n- Pick a name for the flag`), fresh: true });
    expect(carried([NAME])).toEqual({ words: expect.stringContaining(`Pick a name for the flag`), fresh: false });
});

it(`stays in the session of a chat a fresh start would not pay for`, () => {
    expect(carried([LEXER], { ...LARGE, freshPays: undefined }).fresh).toBe(false);
});

it(`goes behind words already typed`, () => {
    expect(carried([LEXER], LARGE, `Also the docs`).words).toBe(`Also the docs\n\nThe lexer is untouched`);
});
