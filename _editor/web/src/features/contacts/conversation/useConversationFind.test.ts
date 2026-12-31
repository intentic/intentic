// FINDING WORDS IN A CONVERSATION: from the newest match back through the older ones, counted, and holding its place while
// messages arrive under it.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { nextTick, ref } from "vue";
import { mounting } from "../../../testing/mounting";
import { useConversationFind } from "./useConversationFind";

const mount = mounting();
const words = (text: string): HTMLElement => {
    const body = document.createElement(`p`);
    body.dataset[`messageBody`] = ``;
    body.textContent = text;
    return body;
};

const conversation = (...messages: string[]) => {
    const pane = document.createElement(`div`);
    pane.append(...messages.map(words));
    document.body.append(pane);
    const seen = { settled: 0 };
    const host = { scroller: ref(pane), settle: () => (seen.settled += 1), done: () => undefined };
    let find!: ReturnType<typeof useConversationFind>;
    mount({
        setup: () => {
            find = useConversationFind(host);
            return () => null;
        },
    });
    return { find, pane, seen };
};

it(`starts at the newest match and goes back through the older ones, round to the newest`, async () => {
    const { find, seen } = conversation(`the header`, `no match`, `Header and header`);
    await find.open();
    expect(find.place.value).toBeUndefined();
    find.query.value = `header`;
    await nextTick();
    expect(find.place.value).toEqual({ index: 1, count: 3 });
    expect(seen.settled).toBe(1);
    find.older();
    find.older();
    expect(find.place.value).toEqual({ index: 3, count: 3 });
    find.older();
    expect(find.place.value).toEqual({ index: 1, count: 3 });
    find.newer();
    expect(find.place.value).toEqual({ index: 3, count: 3 });
});

it(`stays on its match when a newer one arrives, without taking the reader anywhere`, async () => {
    const { find, pane, seen } = conversation(`the header`, `another header`);
    await find.open();
    find.query.value = `header`;
    await nextTick();
    pane.append(words(`one more header`));
    await waitFor(() => expect(find.place.value).toEqual({ index: 2, count: 3 }));
    expect(seen.settled).toBe(1);
});
