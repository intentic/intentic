import "@intentic/testing/dom";
import type { LeftOpenItem } from "@intentic/sandbox-contract/schemas/agents";
import { unstubbed } from "@intentic/testing";
import { computed } from "vue";
import type { PendingAsk } from "../../../../models/conversations/panel/pendingAsks";
import type { LeftSending } from "../leftOpen/leftSending";
import { createNeedsYou } from "./needsYou";

// What waits on the reader is one list with one count, and one line of the dock: which of it stands is decided here.

const question: LeftOpenItem = { id: `q1`, kind: `owner`, asks: `yes-no`, text: `Drop the old column?` };
const upOver = (on: { asked: number; asks: number; parked?: boolean; brought?: boolean }) => {
    const forYou = Array.from({ length: on.asked }, (_, at) => ({ ...question, id: `q${at}` }));
    const left = unstubbed<LeftSending>(`left`, { forYou: computed(() => forYou), asks: computed(() => forYou.length > 0) });
    // SAFETY: only how many there are is read here.
    const asks = Array.from({ length: on.asks }, () => ({}) as PendingAsk);
    const { front, asksFirst, total } = createNeedsYou(left, {
        asks: computed(() => asks),
        parked: computed(() => on.parked === true),
        brought: computed(() => on.brought === true),
    });
    return { front: front.value, asksFirst: asksFirst.value, total: total.value };
};

it.each<[string, Parameters<typeof upOver>[0], ReturnType<typeof upOver>]>([
    [`the reply's questions, with nothing else waiting`, { asked: 2, asks: 0 }, { front: `reply`, asksFirst: false, total: 2 }],
    [`the asks, with nothing asked in words`, { asked: 0, asks: 1 }, { front: `asks`, asksFirst: false, total: 1 }],
    [`a card the turn is parked on, before what a reply asked`, { asked: 1, asks: 1, parked: true }, { front: `asks`, asksFirst: true, total: 2 }],
    // One stood for days in front of every reply's question.
    [`what the reply asked, before a need the agent went on without`, { asked: 1, asks: 2 }, { front: `reply`, asksFirst: false, total: 3 }],
    [`the need the reader brought up`, { asked: 1, asks: 2, brought: true }, { front: `asks`, asksFirst: false, total: 3 }],
    [`the offers' line, with nothing asked at all`, { asked: 0, asks: 0 }, { front: `reply`, asksFirst: false, total: 0 }],
])(`stands %s`, (_what, on, expected) => {
    expect(upOver(on)).toEqual(expected);
});
