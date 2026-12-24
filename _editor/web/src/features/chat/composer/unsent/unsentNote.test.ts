import "@intentic/testing/dom";
import { computed, createApp, h, nextTick, provide, type Ref, shallowRef } from "vue";
import { Conversation } from "../../../../models/conversations/session/conversation";
import { conversationView, PANE_VIEW } from "../../../../models/conversations/panel/useChat-view";
import ChatUnsentNote from "./ChatUnsentNote.vue";
import { useModelOpen } from "./composerModelOpen";

// What the composer does as a stop hands its words back before anything of them was sent: the line over the box says so,
// and the model picker opens by itself, since a turn stopped that early was about to go to the wrong place.

let unmount: (() => void) | undefined;
afterEach(() => {
    unmount?.();
    unmount = undefined;
});

const mounted = () => {
    const chat = shallowRef(new Conversation(`c1`));
    const host = document.createElement(`div`);
    let open: Ref<boolean> | undefined;
    const app = createApp({
        setup: () => {
            provide(PANE_VIEW, conversationView(computed(() => chat.value)));
            open = useModelOpen(() => chat.value);
            return () => h(ChatUnsentNote);
        },
    });
    app.mount(host);
    unmount = () => app.unmount();
    return { chat, host, open: open! };
};
const back = (here: boolean) => ({ provider: `claude`, here }) as const;

it(`says nothing was sent, and opens the picker, until the next turn opens`, async () => {
    const { chat, host, open } = mounted();
    expect(host.textContent).toBe(``);

    chat.value.turn.back.calledBack.value = back(true);
    await nextTick();
    expect(host.querySelector(`[role="status"]`)?.textContent).toBe(`Nothing was sent to Claude`);
    expect(open.value).toBe(true);

    chat.value.turn.back.opened(undefined);
    await nextTick();
    expect(host.querySelector(`[role="status"]`)).toBeNull();
    expect(open.value).toBe(false);
});

it(`says it where the stop was pressed in another window too, opening nothing there`, async () => {
    const { chat, host, open } = mounted();
    chat.value.turn.back.calledBack.value = back(false);
    await nextTick();
    expect(host.textContent).toBe(`Nothing was sent to Claude`);
    expect(open.value).toBe(false);
});

it(`opens nothing for a chat shown in the pane with its turn already called back`, async () => {
    const { chat, open } = mounted();
    const other = new Conversation(`c2`);
    other.turn.back.calledBack.value = back(true);
    chat.value = other;
    await nextTick();
    expect(open.value).toBe(false);
});
