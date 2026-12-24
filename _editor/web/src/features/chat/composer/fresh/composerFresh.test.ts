// The composer's Start fresh: offered over the reader's own words where it pays, off until pressed, and standing once
// on, since it is then what Send does.
import "@intentic/testing/dom";
import { chatStateOf } from "@intentic/sandbox-contract/models/board/chat-situation";
import { computed, ref, shallowRef } from "vue";
import { conversationView } from "../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../models/conversations/session/conversation";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { inSetup } from "../../../../testing/inSetup";
import { useComposerFresh } from "./composerFresh";

// SAFETY: the switch reads only what the card says of its context, its cache and whether a turn runs.
const LARGE = { status: `ready`, contextTokens: 346_000, freshPays: `now`, updatedAt: 0 } as unknown as FleetAgent;
// A held turn that already asks how the conversation goes on, which is the same question.
const ending = { reason: `limit`, held: { ran: true, handoff: { suggested: `trim`, basis: `size` } } } as const;
const HELD: FleetAgent = { ...LARGE, status: `error`, chat: chatStateOf({ status: `error`, ending, continues: { id: `r1` } }) };

const pressable = (words: string, on: FleetAgent, claims: boolean) => {
    const chat = new Conversation(`c1`);
    chat.draft.value = words;
    const card = shallowRef<FleetAgent | undefined>(on);
    const claimed = ref(claims);
    const { result: fresh, stop } = inSetup(() => useComposerFresh(conversationView(computed(() => chat)), card, () => claimed.value));
    return { chat, card, claimed, fresh, stop };
};

it.each([
    [true, `the reader's words`, `now the lexer`, LARGE, false],
    [false, `an empty box`, ``, LARGE, false],
    [false, `a command`, `/compact`, LARGE, false],
    [false, `a Send something else already settles`, `now the lexer`, LARGE, true],
    [false, `a chat it does not pay for`, `now the lexer`, { ...LARGE, freshPays: undefined }, false],
    [false, `a held turn asking the same`, `continue`, HELD, false],
])(`is offered %s over %s`, (offered, _name, words, card, claimed) => {
    const { fresh, stop } = pressable(words, card, claimed);
    expect([fresh.shown.value, fresh.on.value]).toEqual([offered, false]);
    stop();
});

it(`stands once on, whatever changes around it, until pressed off`, () => {
    const { chat, card, claimed, fresh, stop } = pressable(`now the lexer`, LARGE, false);
    fresh.toggle();
    claimed.value = true;
    card.value = undefined;
    chat.draft.value = ``;
    expect([fresh.shown.value, chat.startFresh.value]).toEqual([true, true]);
    fresh.toggle();
    expect(chat.startFresh.value).toBe(false);
    stop();
});
