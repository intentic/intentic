import "@intentic/testing/dom";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { createApp, defineComponent, h, nextTick, ref } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import * as actualBatches from "../view/boardBatches";

// One card on a screen of its own: which one an address names, a finding that leads on to its source's board, and what
// the page says once the card is gone.

const opened = jest.fn();
const batches = { ...actualBatches };
const board = {
    asks: ref([{ key: `ext:approvals:refund` }]),
    owed: ref([{ key: `checks:ci`, finding: { id: `ci` }, source: { open: opened } }]),
    wait: ref([{ key: `forge:bump`, finding: { id: `bump` }, source: { open: opened } }]),
    asking: ref([{ id: `shops` }]),
    running: ref([{ id: `docs` }]),
    waiting: ref([{ id: `shops` }]),
    findings: ref<object | undefined>({ waiting: [] }),
    scheduled: ref([{ id: `nightly` }]),
    ahead: ref([{ key: `posts:friday` }]),
    settled: ref([{ key: `posts:launch` }]),
};
// SAFETY: the page hands each card's facts on as they are, to the stubs below.
jest.doMock("../view/boardBatches", () => ({ ...batches, useBoardBatches: () => board as never }));
const named = (name: string) => ({ default: defineComponent({ inheritAttrs: false, setup: (_props, { attrs }) => () => h(`p`, `${name} ${JSON.stringify(attrs)}`) }) });
jest.doMock("../../../asks/AskCard.vue", () => named(`ask`));
jest.doMock("../batches/AheadCard.vue", () => named(`ahead`));
jest.doMock("../batches/SettledRows.vue", () => named(`settled`));
jest.doMock("../batches/BacklogAskCard.vue", () => named(`list-asks`));
jest.doMock("../batches/BacklogCard.vue", () => named(`list`));
jest.doMock("../batches/FindingsCard.vue", () => named(`tonight`));
jest.doMock("../batches/ScheduledCard.vue", () => named(`scheduled`));

const { default: BoardCardScreen } = await import("./BoardCardScreen.vue");

const mounted: (() => void)[] = [];
const showing = async (address: string) => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: `/cards/:card`, component: { render: () => null } }] });
    await router.push(address);
    const host = document.createElement(`div`);
    const app = createApp(BoardCardScreen);
    app.use(router).mount(host);
    mounted.push(() => app.unmount());
    await nextTick();
    return host;
};

beforeEach(() => {
    jest.useFakeTimers();
    opened.mockClear();
    history.replaceState(null, ``);
});
afterEach(() => {
    for (const unmount of mounted.splice(0)) {
        unmount();
    }
    jest.useRealTimers();
});

describe(`a board card's own page`, () => {
    it.each([
        [`/cards/ask:ext:approvals:refund`, `ask`, `"key":"ext:approvals:refund"`],
        [`/cards/list:docs`, `list`, `"id":"docs"`],
        [`/cards/list:shops`, `list`, `"id":"shops"`],
        [`/cards/list-asks:shops`, `list-asks`, `"id":"shops"`],
        [`/cards/tonight`, `tonight`, `"waiting":[]`],
        [`/cards/scheduled`, `scheduled`, `"id":"nightly"`],
    ])(`%s draws that card whole`, async (address, card, holds) => {
        const drawn = [...(await showing(address)).querySelectorAll(`p`)].map((line) => line.textContent ?? ``);
        expect(drawn).toHaveLength(1);
        expect(drawn[0]?.split(` `)[0]).toBe(card);
        expect(drawn[0]).toContain(holds);
        expect(drawn[0]).toContain(`"alone":""`);
    });

    it.each([
        [`/cards/ahead?row=posts:friday`, `ahead`, `posts:friday`],
        [`/cards/settled?row=posts:launch`, `settled`, `posts:launch`],
    ])(`%s draws every one of them, open at the row it names`, async (address, card, row) => {
        const drawn = [...(await showing(address)).querySelectorAll(`p`)].map((line) => line.textContent ?? ``);
        expect(drawn.map((line) => line.split(` `)[0])).toEqual([card]);
        expect(drawn[0]).toContain(`"rows":[{"key":"${row}"}]`);
        expect(drawn[0]).toContain(`"row":"${row}"`);
    });

    it(`leads a finding on to its source's own board, once: coming back is no second press`, async () => {
        await showing(`/cards/owed?row=checks:ci`);
        expect(opened.mock.calls).toEqual([[`ci`]]);
        await showing(`/cards/owed?row=checks:ci`);
        expect(opened).toHaveBeenCalledTimes(1);
    });

    it(`leads one that can wait on to its board too, and one whose standing changed since the app drew it`, async () => {
        await showing(`/cards/can-wait?row=forge:bump`);
        history.replaceState(null, ``);
        await showing(`/cards/owed?row=forge:bump`);
        expect(opened.mock.calls).toEqual([[`bump`], [`bump`]]);
    });

    it(`says a card is gone only once what holds it had its moment to load`, async () => {
        const host = await showing(`/cards/ask:answered`);
        const before = host.textContent;
        await advanceTimersByTimeAsync(4_100);
        expect([before?.includes(`This was answered`), host.textContent?.includes(`This was answered`)]).toEqual([false, true]);
    });
});
