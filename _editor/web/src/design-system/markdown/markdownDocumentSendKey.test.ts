// CTRL+ENTER (⌘+ENTER) IS SAVE'S under `explicit`, as Ctrl-S is: a document field keeps Enter for its blocks, so the chord every
// other field with a Save beside it answers has to reach this one's too. Under the other policies there is no Save of
// the document's own, and the chord goes on to whatever the caller wraps it in (a draft's Create).
import "@intentic/testing/dom";
import PrimeVue from "primevue/config";
import { nextTick } from "vue";
import { MarkdownDocument } from "@intentic/ui";
import { mounting } from "../../testing/mounting";

const draw = mounting();
const mount = (save: `explicit` | `none`) => {
    const saved: string[] = [];
    const heard: boolean[] = [];
    const host = draw(
        MarkdownDocument,
        { modelValue: `edited`, editable: true, save, stored: `on disk`, onSave: (value: string) => saved.push(value) },
        { plugins: [(app) => app.use(PrimeVue)] },
    );
    // The caller's own surface, to see what the chord does once the document is done with it.
    host.addEventListener(`keydown`, (event) => heard.push(event.defaultPrevented));
    const press = (init: KeyboardEventInit): void => {
        const field = host.querySelector(`[contenteditable], textarea`);
        if (field === null) {
            throw new Error(`no field to type in`);
        }
        field.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Enter`, bubbles: true, cancelable: true, ...init }));
    };
    return { saved, heard, press };
};

// jsdom is not a Mac, so Ctrl is the primary modifier here; on a Mac it is ⌘, as the document's other chords read it.
test(`Ctrl+Enter saves an explicit document and stops there, where Enter only starts a block`, async () => {
    const { saved, heard, press } = mount(`explicit`);
    await nextTick();
    press({});
    expect(saved).toEqual([]);
    press({ ctrlKey: true });
    expect(saved).toEqual([`edited`]);
    expect(heard.at(-1)).toBe(true);
});
