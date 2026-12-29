// What the next message starts from, as the composer says it: before a word is typed on a chat gone cold, over the reader's
// words on a warm one, and standing once another way is picked, since it is then what Send does.
import "@intentic/testing/dom";
import { chatStateOf } from "@intentic/sandbox-contract/models/board/chat-situation";
import type { HandoffOffer } from "@intentic/sandbox-contract/schemas/providers/handoff";
import { computed, ref, shallowRef, toValue } from "vue";
import { conversationView } from "../../../../models/conversations/panel/useChat-view";
import { Conversation } from "../../../../models/conversations/session/conversation";
import type { FleetAgent } from "../../../../models/fleet/useAgents-fleet";
import { inSetup } from "../../../../testing/inSetup";

const HOUR = 3_600_000;
// SAFETY: the pill reads only what the card says of its context, its cache and whether a turn runs.
const COLD = { status: `ready`, contextTokens: 240_000, freshPays: `now`, updatedAt: 0 } as unknown as FleetAgent;
const WARM: FleetAgent = { ...COLD, promptCache: { at: Date.now(), ttlMs: HOUR } };
// Moved to another account while its cache is warm, which the next message then reads nothing of.
const MOVED: FleetAgent = { ...WARM, promptCache: { at: Date.now(), ttlMs: HOUR, left: true } };
// One working on another machine, which is offered no fresh session there.
const ELSEWHERE: FleetAgent = { ...COLD, freshPays: undefined, runner: `runner-1` };
// A held turn that already asks how the conversation goes on, which is the same question.
const ending = { reason: `limit`, held: { ran: true, handoff: { suggested: `trim`, basis: `size` } } } as const;
const HELD: FleetAgent = { ...COLD, status: `error`, chat: chatStateOf({ status: `error`, ending, continues: { id: `r1` } }) };

const TRIMS: HandoffOffer = { suggested: `trim`, basis: `size`, carry: { tokens: 240_000 }, trim: { tokens: 120_000, cleared: 49 }, summary: { tokens: 24_000, reads: 90_000 } };
const WHOLE: HandoffOffer = { suggested: `carry`, basis: `size`, carry: { tokens: 240_000 }, summary: { tokens: 24_000 } };

const THERE: HandoffOffer = { suggested: `trim`, basis: `size`, carry: { tokens: 240_000 }, trim: { tokens: 120_000, cleared: 49 } };

// What the sandbox measured, answered where the pill's own gate asks for it.
let measured: HandoffOffer | undefined;
jest.doMock(`../../../../client/sandbox/useSandboxQuery`, () => ({
    useSandboxQuery: ({ enabled }: { enabled?: unknown }) => ({
        query: { data: computed(() => (toValue(enabled) === true ? { offer: measured } : undefined)) },
    }),
}));
const { nextRows, useComposerNext } = await import("./composerNext");

const composer = (words: string, on: FleetAgent, offer: HandoffOffer | undefined, claims = false) => {
    measured = offer;
    const chat = new Conversation(`c1`);
    chat.draft.value = words;
    const card = shallowRef<FleetAgent | undefined>(on);
    const claimed = ref(claims);
    const { result: next, stop } = inSetup(() => useComposerNext(conversationView(computed(() => chat)), card, () => claimed.value));
    return { chat, card, claimed, next, stop };
};

it.each([
    [true, `a cold chat before a word is typed`, ``, COLD, TRIMS, false],
    [true, `the reader's words on a cold chat`, `now the lexer`, COLD, TRIMS, false],
    [false, `an empty box on a warm chat`, ``, WARM, WHOLE, false],
    [true, `the reader's words on a warm chat`, `now the lexer`, WARM, WHOLE, false],
    [true, `a warm chat moved to another account`, ``, MOVED, TRIMS, false],
    // Its account ran out while it rested, which only the sandbox knows.
    [true, `a warm chat the sandbox will move`, ``, WARM, TRIMS, false],
    [true, `a cold chat on another machine`, ``, ELSEWHERE, THERE, false],
    [false, `one that machine has nothing to trim from`, `now the lexer`, ELSEWHERE, undefined, false],
    [false, `a warm one there`, ``, { ...ELSEWHERE, promptCache: WARM.promptCache }, THERE, false],
    [false, `a small one there`, ``, { ...ELSEWHERE, contextTokens: 60_000 }, THERE, false],
    [false, `a command`, `/compact`, COLD, TRIMS, false],
    [false, `a Send something else already settles`, `now the lexer`, COLD, TRIMS, true],
    [false, `a chat it does not pay for`, `now the lexer`, { ...COLD, freshPays: undefined }, undefined, false],
    [false, `a held turn asking the same`, `continue`, HELD, undefined, false],
])(`is said %s over %s`, (said, _name, words, card, offer, claimed) => {
    const { next, stop } = composer(words, card, offer, claimed);
    expect([next.shown.value, next.on.value]).toEqual([said, false]);
    stop();
});

it(`says what a cold chat does by itself and at what size, and what the reader picked instead`, () => {
    const { chat, next, stop } = composer(``, COLD, TRIMS);
    expect([next.way.value, next.size.value]).toEqual([`trim`, `120K`]);
    next.pick(`carry`);
    expect([next.way.value, next.size.value, next.on.value, chat.nextWay.value]).toEqual([`carry`, `240K`, true, `carry`]);
    // Back to what the sandbox does by itself asks for nothing.
    next.pick(`trim`);
    expect([next.on.value, chat.nextWay.value]).toEqual([false, undefined]);
    stop();
});

it(`offers a chat on another machine its two ways, and no fresh start`, () => {
    const { next, stop } = composer(``, ELSEWHERE, THERE);
    expect(next.rows.value.map(({ value, tag }) => [value, tag])).toEqual([
        [`carry`, undefined],
        [`trim`, `Suggested`],
    ]);
    next.pick(`carry`);
    expect([next.way.value, next.on.value]).toEqual([`carry`, true]);
    stop();
});

it(`stands once another way is picked, whatever changes around it`, () => {
    const { chat, card, claimed, next, stop } = composer(``, COLD, TRIMS);
    next.pick(`summary`);
    claimed.value = true;
    card.value = undefined;
    expect([next.shown.value, chat.nextWay.value]).toEqual([true, `summary`]);
    next.pick(`trim`);
    expect(next.shown.value).toBe(false);
    stop();
});

it(`draws each way beside the largest, and says what a fresh start knows`, () => {
    expect(nextRows(TRIMS).map(({ value, tokens, share, tag }) => [value, tokens, share, tag])).toEqual([
        [`carry`, 240_000, 1, undefined],
        [`trim`, 120_000, 0.5, `Suggested`],
        [`summary`, 24_000, 0.1, undefined],
    ]);
    expect(nextRows(TRIMS).at(-1)?.note).toBe(`A summary and the latest messages`);
    expect(nextRows(WHOLE).at(-1)?.note).toBe(`Only the latest messages`);
});
