// FINDING WORDS IN A CONVERSATION: from the newest match back through the older ones, counted, and holding its place while
// messages arrive under it.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { type App, createApp, defineComponent, h, nextTick, ref } from "vue";
import { executeCommand } from "../../../workbench/commands/useCommands";
import { useConversationFind } from "./useConversationFind";

let app: App | undefined;
const words = (text: string): HTMLElement => {
    const body = document.createElement(`p`);
    body.dataset[`messageBody`] = ``;
    body.textContent = text;
    return body;
};

const conversation = (...messages: string[]) => {
    const pane = document.createElement(`div`);
    pane.append(...messages.map(words));
    const el = document.createElement(`div`);
    document.body.append(pane, el);
    const seen = { settled: 0, done: 0, focused: 0 };
    let find: ReturnType<typeof useConversationFind> | undefined;
    app = createApp(
        defineComponent({
            setup: () => {
                find = useConversationFind({ scroller: ref(pane), settle: () => (seen.settled += 1), done: () => (seen.done += 1) });
                find.field.value = { focus: () => (seen.focused += 1) };
                return () => h(`div`);
            },
        }),
    );
    app.mount(el);
    if (find === undefined) {
        throw new Error(`the search was not set up`);
    }
    return { find, pane, seen };
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

it(`starts at the newest match and goes back through the older ones, round to the newest`, async () => {
    const { find, seen } = conversation(`the header`, `no match`, `Header and header`);
    await find.open();
    expect(seen.focused).toBe(1);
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

it(`says there is none, and goes nowhere`, async () => {
    const { find, seen } = conversation(`the header`);
    await find.open();
    find.query.value = `footer`;
    await nextTick();
    find.older();
    expect(find.place.value).toEqual({ index: 0, count: 0 });
    expect(seen.settled).toBe(0);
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

it(`forgets its matches when closed and hands the keyboard back`, async () => {
    const { find, seen } = conversation(`the header`);
    await find.open();
    find.query.value = `header`;
    await nextTick();
    find.close();
    await nextTick();
    expect(find.finding.value).toBe(false);
    expect(find.place.value).toEqual({ index: 0, count: 0 });
    expect(seen.done).toBe(1);
});

it(`opens from its command while the conversation is drawn`, async () => {
    const { find } = conversation(`the header`);
    await executeCommand(`messages.find`);
    await nextTick();
    expect(find.finding.value).toBe(true);
});
