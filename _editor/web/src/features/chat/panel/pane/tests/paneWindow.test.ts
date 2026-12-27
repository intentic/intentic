import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { effectScope, type EffectScope, nextTick, ref } from "vue";
import type { ChatMessage, ChatTurn } from "../../../../../models/conversations/transcript/transcript";
import { nextBudget, useRowBudget, windowTurns } from "../paneWindow";

// The rows of a chat drawn: its newest, then more a slice at a time at idle up to a window, the rest as the reader climbs.

const rows = (from: number, to: number): ChatMessage[] => Array.from({ length: to - from + 1 }, (_, at) => ({ id: from + at, role: `assistant`, text: `` }));

// A turn cut by the budget keeps its prompt, so it still pins over the part of its answer on screen.
it(`draws the newest turns the budget covers, and the opening row of one it cuts`, () => {
    const turns: ChatTurn[] = [rows(1, 3), rows(4, 7)].map((messages) => ({ id: messages[0]!.id, messages, folded: [] }));
    const drawn = (budget: number) => windowTurns(turns, 7, budget).map((turn) => turn.messages.map((message) => message.id));
    expect(windowTurns(turns, 7, 7)).toBe(turns);
    expect(drawn(3)).toEqual([[4, 5, 6, 7]]);
    expect(drawn(2)).toEqual([[4, 6, 7]]);
});

it(`keeps a truncated page's prompt beside either a windowed or a whole tail`, () => {
    const turns: ChatTurn[] = [{ id: 2, messages: rows(2, 7), folded: [] }];
    const prompt: ChatMessage = { id: 0, role: `user`, text: `the question`, at: 0 };
    const drawn = (budget: number) => windowTurns(turns, 6, budget, prompt)[0]?.messages.map((message) => message.id);
    expect(drawn(2)).toEqual([0, 2, 6, 7]);
    expect(drawn(6)).toEqual([0, 2, 3, 4, 5, 6, 7]);
});

const STANDING = rows(401, 410);
it.each<[string, number, ChatMessage[], ChatMessage[], boolean, number]>([
    // "Widen by what arrived" once drew every row of an open, which lands on an empty list.
    [`starts at the first paint, however many rows an open brings`, 4, [], rows(1, 400), true, 4],
    [`widens by rows appended while the reader is away from the newest`, 5, rows(1, 5), rows(1, 8), false, 8],
    [`never narrows`, 5, rows(1, 5), rows(1, 3), false, 5],
    [`grows to the window while the reader is at the newest`, 4, rows(1, 5), rows(1, 6), true, 5],
    [`then slides`, 6, rows(1, 9), rows(1, 12), true, 6],
    [`leaves a window already wider to the trim, not cut mid-arrival`, 9, rows(1, 9), rows(1, 10), true, 9],
    [`draws a slice of a page put above, not the whole page`, 6, STANDING, [...rows(1, 400), ...STANDING], false, 8],
])(`sizes the window as rows arrive: %s`, (_name, budget, before, after, atNewest, expected) => {
    expect(nextBudget(budget, before, after, { first: 4, slice: 2, most: 6 }, atNewest)).toBe(expected);
});

describe(`the budget of a pane`, () => {
    const idle: (() => void)[] = [];
    const drain = (): void => {
        while (idle.length > 0) {
            idle.shift()!();
        }
    };
    let report: (entries: { isIntersecting: boolean }[]) => void;
    let scope: EffectScope;
    beforeEach(() => {
        idle.length = 0;
        scope = effectScope();
        stubGlobal(`requestIdleCallback`, (callback: () => void) => idle.push(callback));
        stubGlobal(
            `IntersectionObserver`,
            class {
                constructor(callback: typeof report) {
                    report = callback;
                }
                observe(): void {}
                disconnect(): void {}
            },
        );
    });
    afterEach(() => {
        scope.stop();
        unstubAllGlobals();
    });
    const scrolled = () => {
        const scroller = document.createElement(`div`);
        scroller.className = `chat-scroller`;
        const edge = document.createElement(`div`);
        scroller.append(edge);
        return { scroller, edge };
    };
    const paneOf = (count: number, edge?: HTMLElement) => {
        const state = { messages: ref<readonly ChatMessage[]>(rows(1, count)), conversationId: ref(`a`), parked: ref(true), edge: ref(edge) };
        return { ...state, budget: scope.run(() => useRowBudget(state))! };
    };

    it(`opens on the newest rows, whenever they arrive, and mounts more at idle up to the window`, async () => {
        const { messages, conversationId, budget } = paneOf(0);
        messages.value = rows(1, 4_000);
        await nextTick();
        expect(budget.value).toBe(48);
        idle.shift()!();
        expect(budget.value).toBe(96);
        drain();
        expect(budget.value).toBe(320);
        conversationId.value = `b`;
        await nextTick();
        expect(budget.value).toBe(48);
    });

    // A chat of calls folded to a line each: the first rows fill a corner of the pane, and the rest used to be seen landing.
    it(`widens before the first frame while the rows it opened on stand short of the pane`, async () => {
        const { scroller, edge } = scrolled();
        const { budget } = paneOf(400, edge);
        Object.defineProperties(scroller, { clientHeight: { value: 600 }, scrollHeight: { get: () => budget.value * 10 } });
        for (let tick = 0; tick < 4; tick += 1) {
            await nextTick();
        }
        // Nothing waited for an idle moment to get there.
        expect([budget.value, idle.length]).toEqual([144, 1]);
    });

    it(`draws the rows above as the reader climbs to its edge, and takes them down once they are back at the newest`, async () => {
        const { parked, budget } = paneOf(1_000, scrolled().edge);
        await nextTick();
        drain();
        parked.value = false;
        await nextTick();
        report([{ isIntersecting: true }]);
        idle.shift()!();
        idle.shift()!();
        expect(budget.value).toBe(416);
        // Far enough from the top again: the climb stops where it is.
        report([{ isIntersecting: false }]);
        drain();
        expect(budget.value).toBe(416);
        parked.value = true;
        await nextTick();
        drain();
        expect(budget.value).toBe(320);
    });
});
