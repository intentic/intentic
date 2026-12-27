import "@intentic/testing/dom";
import { realYield } from "@intentic/testing/bun";
import { reactive } from "vue";
import type { LocalBrowserAct, LocalBrowserFind, LocalBrowserTab } from "../../../app/environments/localHost";
import { mounting } from "../../../testing/mounting";
import PaneFind from "./PaneFind.vue";

const mount = mounting();

const field = (find: LocalBrowserFind, active = true) => {
    const asked: LocalBrowserAct[] = [];
    const tab: LocalBrowserTab = { id: 7, url: `https://harbour.example/`, loading: false, back: false, forward: false, find };
    const props = reactive({ tab, active, onAct: (act: LocalBrowserAct) => void asked.push(act) });
    const place = mount(PaneFind, props);
    const input = place.querySelector(`input`);
    if (input === null) {
        throw new Error(`no field`);
    }
    const press = (key: string, shiftKey = false): void =>
        void input.dispatchEvent(new KeyboardEvent(`keydown`, { key, shiftKey, bubbles: true, cancelable: true }));
    return { asked, props, input, press, count: () => place.querySelector(`[data-find-count]`)?.textContent };
};

it(`looks for what is written as it is written, and goes on from there with the keys`, () => {
    const { asked, input, press } = field({ text: `tide`, open: true, at: 0 });
    expect(input.value).toBe(`tide`);
    input.value = `tides`;
    input.dispatchEvent(new Event(`input`, { bubbles: true }));
    press(`Enter`);
    press(`Enter`, true);
    press(`Escape`);
    expect(asked).toEqual([
        { do: `find`, id: 7, text: `tides` },
        { do: `findStep`, id: 7, back: false },
        { do: `findStep`, id: 7, back: true },
        { do: `findEnd`, id: 7 },
    ]);
});

it.each<[string, LocalBrowserFind, string]>([
    [`nothing before anything is written`, { text: ``, open: true, count: 3, at: 1 }, ``],
    [`nothing until it is known`, { text: `tide`, open: true, at: 0 }, ``],
    [`which it is at`, { text: `tide`, open: true, count: 17, at: 3 }, `3 of 17`],
    [`how many, where the engine says no more`, { text: `tide`, open: true, count: 17, at: 0 }, `17`],
    [`that there are none`, { text: `tidx`, open: true, count: 0, at: 0 }, `No results`],
])(`says %s`, (_what, find, said) => {
    expect(field(find).count()).toBe(said);
});

it(`takes the bar to its own tab with the keyboard, where another beside it has that`, async () => {
    const { asked, input } = field({ text: ``, open: true, at: 0 }, false);
    input.focus();
    await realYield();
    expect(asked).toEqual([{ do: `pane`, id: 7 }]);
});
