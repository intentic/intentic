// NEW WORDS FOR A SENT MESSAGE, by keyboard: Enter saves, Escape leaves it, and words left as they were are not sent.
import type { S2sThreadMessage } from "@intentic/sandbox-contract/schemas/s2s";
import "@intentic/testing/dom";
import { unstubbed } from "@intentic/testing";
import { waitFor } from "@intentic/testing/bun";
import PrimeVue from "primevue/config";
import { nextTick } from "vue";
import { MESSAGES_API, type MessagesApi } from "../../../models/messages/messagesApi";
import { provided } from "../../../testing/inSetup";
import { mounting } from "../../../testing/mounting";
import { forgetOperations } from "../../../workbench/operations/operations";
import MessageEditor from "./MessageEditor.vue";

const ID = `0190a5b2-0000-7000-8000-000000000001`;

const mountEditor = mounting();
const mount = (edit: MessagesApi[`edit`]) => {
    const seen = { done: 0 };
    const el = mountEditor(MessageEditor, { message: ID, text: `Ship it`, onDone: () => (seen.done += 1) }, {
        provides: [provided(MESSAGES_API, unstubbed<MessagesApi>(`messages`, { edit }))],
        plugins: [(app) => app.use(PrimeVue)],
    });
    const field = el.querySelector(`textarea`)!;
    const press = (key: string, init: KeyboardEventInit = {}): void =>
        void field.dispatchEvent(new KeyboardEvent(`keydown`, { key, bubbles: true, cancelable: true, ...init }));
    const type = async (words: string): Promise<void> => {
        field.value = words;
        field.dispatchEvent(new Event(`input`, { bubbles: true }));
        await nextTick();
    };
    return { el, field, seen, press, type };
};

afterEach(() => forgetOperations());

it(`sends the new words once on Enter, and nothing for an input method's Enter, words as they were, none, or Escape`, async () => {
    const edits: [string, string][] = [];
    const { press, type, seen } = mount(async (id, text) => {
        edits.push([id, text]);
        return unstubbed<S2sThreadMessage>(`edited`, {});
    });
    press(`Enter`);
    await waitFor(() => expect(seen.done).toBe(1));
    await type(`   `);
    press(`Enter`);
    await type(`Ship it on Monday`);
    press(`Enter`, { shiftKey: true });
    press(`Enter`, { isComposing: true });
    press(`Escape`);
    expect(seen.done).toBe(2);
    expect(edits).toEqual([]);
    press(`Enter`);
    await waitFor(() => expect(seen.done).toBe(3));
    expect(edits).toEqual([[ID, `Ship it on Monday`]]);
});

it(`stays open with the words and why when the daemon refuses them`, async () => {
    const { press, type, seen, el, field } = mount(() => Promise.reject(new Error(`Only its sender may`)));
    await type(`Ship it on Monday`);
    press(`Enter`);
    await waitFor(() => expect(el.textContent).toContain(`Only its sender may`));
    expect(seen.done).toBe(0);
    expect(field.value).toBe(`Ship it on Monday`);
});
