// NEW WORDS FOR A SENT MESSAGE, by keyboard: Enter saves, Escape leaves it, and words left as they were are not sent.
import type { S2sThreadMessage } from "@intentic/sandbox-contract/schemas/s2s";
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick } from "vue";
import { MESSAGES_API, type MessagesApi } from "../../../models/messages/messagesApi";
import { forgetOperations } from "../../../workbench/operations/operations";
import MessageEditor from "./MessageEditor.vue";

const ID = `0190a5b2-0000-7000-8000-000000000001`;

let app: App | undefined;
const mount = (edit: MessagesApi[`edit`]) => {
    const seen = { done: 0 };
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(MessageEditor, { message: ID, text: `Ship it`, onDone: () => (seen.done += 1) }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    app.provide(MESSAGES_API, unstubbed<MessagesApi>(`messages`, { edit }));
    app.mount(el);
    const field = el.querySelector(`textarea`);
    if (field === null) {
        throw new Error(`the editor drew no field`);
    }
    const press = (key: string, init: KeyboardEventInit = {}): KeyboardEvent => {
        const event = new KeyboardEvent(`keydown`, { key, bubbles: true, cancelable: true, ...init });
        field.dispatchEvent(event);
        return event;
    };
    const type = async (words: string): Promise<void> => {
        field.value = words;
        field.dispatchEvent(new Event(`input`, { bubbles: true }));
        await nextTick();
    };
    return { el, field, seen, press, type };
};
const recording = () => {
    const edits: [string, string][] = [];
    const edit = async (id: string, text: string): Promise<S2sThreadMessage> => {
        edits.push([id, text]);
        return unstubbed<S2sThreadMessage>(`edited`, {});
    };
    return { edits, edit };
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    forgetOperations();
});

it(`opens on the words as they stand, with the caret after them`, () => {
    const { field } = mount(recording().edit);
    expect(field.value).toBe(`Ship it`);
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(`Ship it`.length);
});

it(`saves on Enter and is done once the daemon has the words`, async () => {
    const { edits, edit } = recording();
    const { press, type, seen } = mount(edit);
    await type(`Ship it on Monday`);
    expect(press(`Enter`).defaultPrevented).toBe(true);
    await waitFor(() => expect(seen.done).toBe(1));
    expect(edits).toEqual([[ID, `Ship it on Monday`]]);
});

it(`breaks the line on Shift+Enter and leaves an input method its Enter`, async () => {
    const { edits, edit } = recording();
    const { press, type, seen } = mount(edit);
    await type(`Ship it on Monday`);
    expect(press(`Enter`, { shiftKey: true }).defaultPrevented).toBe(false);
    expect(press(`Enter`, { isComposing: true }).defaultPrevented).toBe(false);
    await nextTick();
    expect(edits).toEqual([]);
    expect(seen.done).toBe(0);
});

it(`sends nothing for words left as they were, for none, or on Escape`, async () => {
    const { edits, edit } = recording();
    const { press, type, seen, el } = mount(edit);
    press(`Enter`);
    await waitFor(() => expect(seen.done).toBe(1));
    await type(`   `);
    press(`Enter`);
    expect(el.querySelector<HTMLButtonElement>(`[data-edit-save]`)?.disabled).toBe(true);
    await type(`Something else`);
    press(`Escape`);
    expect(seen.done).toBe(2);
    expect(edits).toEqual([]);
});

it(`stays open with the words and why when the daemon refuses them`, async () => {
    const { press, type, seen, el, field } = mount(() => Promise.reject(new Error(`Only its sender may`)));
    await type(`Ship it on Monday`);
    press(`Enter`);
    await waitFor(() => expect(el.textContent).toContain(`Only its sender may`));
    expect(seen.done).toBe(0);
    expect(field.value).toBe(`Ship it on Monday`);
});
