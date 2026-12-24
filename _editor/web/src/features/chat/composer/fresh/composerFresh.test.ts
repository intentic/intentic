import "@intentic/testing/dom";
import { chatStateOf } from "@intentic/sandbox-contract/models/board/chat-situation";
import { computed, ref, shallowRef } from "vue";
import { conversationView } from "../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../models/conversations/session/conversation";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { inSetup } from "../../../../testing/inSetup";
import { useComposerFresh } from "./composerFresh";

// The composer's Start fresh: on the row once words are in the box of a conversation it pays for, off until pressed, and
// standing once on, since it is then what Send does.

// SAFETY: the switch reads only what the card says of its context, its cache and whether a turn runs.
const LARGE = {
    status: `ready`,
    attention: { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false },
    contextTokens: 346_000,
    freshPays: `now`,
    updatedAt: 0,
} as unknown as FleetAgent;

let stop: (() => void) | undefined;
const pill = () => {
    const chat = new Conversation(`c1`);
    const card = shallowRef<FleetAgent | undefined>(LARGE);
    const claimed = ref(false);
    const setUp = inSetup(() => useComposerFresh(conversationView(computed(() => chat)), card, () => claimed.value));
    stop = setUp.stop;
    return { chat, card, claimed, fresh: setUp.result };
};

afterEach(() => {
    stop?.();
    stop = undefined;
});

it(`is offered over the reader's own words, off until pressed`, () => {
    const { chat, fresh } = pill();
    chat.draft.value = `now the lexer`;
    expect([fresh.shown.value, fresh.on.value, fresh.tokens.value]).toEqual([true, false, 346_000]);
    fresh.toggle();
    expect(chat.startFresh.value).toBe(true);
    fresh.toggle();
    expect(chat.startFresh.value).toBe(false);
});

it(`is not offered where starting fresh does not pay, over a command, or while something else settles what Send does`, () => {
    const { chat, card, claimed, fresh } = pill();
    chat.draft.value = `/compact`;
    expect(fresh.shown.value).toBe(false);
    chat.draft.value = `now the lexer`;
    claimed.value = true;
    expect(fresh.shown.value).toBe(false);
    claimed.value = false;
    expect(fresh.shown.value).toBe(true);
    card.value = { ...LARGE, freshPays: undefined };
    expect(fresh.shown.value).toBe(false);
});

it(`leaves the question to a held turn that already asks how the conversation goes on`, () => {
    const { chat, card, fresh } = pill();
    chat.draft.value = `continue`;
    const ending = { reason: `limit`, held: { ran: true, handoff: { suggested: `trim`, basis: `size` } } } as const;
    card.value = { ...LARGE, status: `error`, chat: chatStateOf({ status: `error`, ending, continues: { id: `r1` } }) };
    expect(fresh.shown.value).toBe(false);
});

it(`stands once on, whatever changes around it`, () => {
    const { chat, card, claimed, fresh } = pill();
    fresh.toggle();
    claimed.value = true;
    card.value = undefined;
    chat.draft.value = ``;
    expect(fresh.shown.value).toBe(true);
});
