import "@intentic/testing/dom";
import { PageHeader, providePageBack, providePageBar, useOwnPageBar } from "@intentic/ui";
import { type App, computed, createApp, defineComponent, h, nextTick, ref } from "vue";

// A page's head under a bar the host draws over it (the Android app's): the name and the way back are on that bar, so
// the head says neither, keeps its own controls, and is gone where it had nothing else.

let app: App | undefined;
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

/** One head under a host's bar, its way back published as the phone's shell does. */
const stage = (slots: Record<string, () => unknown> = {}) => {
    const barred = ref(false);
    const went: string[] = [];
    const Host = defineComponent(() => {
        providePageBack(computed(() => ({ label: `Back`, go: () => void went.push(`back`) })));
        providePageBar({
            up: computed(() => barred.value),
            offer: () => ({ held: computed(() => true), withdraw: () => undefined }),
            own: () => () => undefined,
        });
        return () => h(PageHeader, { title: `Usage` }, slots);
    });
    app = createApp(Host);
    app.component(`Icon`, () => h(`i`));
    app.mount(document.body.appendChild(document.createElement(`div`)));
    return { barred, went };
};

it(`says the name and the way back where no bar does`, () => {
    const { went } = stage();
    expect(document.querySelector(`h1`)?.textContent).toBe(`Usage`);
    document.querySelector<HTMLButtonElement>(`button[aria-label="Back"]`)?.click();
    expect(went).toEqual([`back`]);
});

it(`leaves both to the bar, and draws nothing where it had nothing else`, async () => {
    const { barred } = stage();
    barred.value = true;
    await nextTick();
    expect(document.querySelector(`header`)).toBeNull();
    barred.value = false;
    await nextTick();
    expect(document.querySelector(`h1`)?.textContent).toBe(`Usage`);
});

it(`keeps its controls under the bar`, async () => {
    const { barred } = stage({ actions: () => h(`button`, { "data-filter": `` }, `Filter`) });
    barred.value = true;
    await nextTick();
    expect(document.querySelector(`h1`)).toBeNull();
    expect(document.querySelector(`button[aria-label="Back"]`)).toBeNull();
    expect(document.querySelector(`[data-filter]`)?.textContent).toBe(`Filter`);
});

it(`goes for as long as a screen on the page is a bar of its own`, async () => {
    let own = 0;
    const editing = ref(true);
    const opened = ref(true);
    // A screen inside the page, as an extension's editor is: it reaches the bar through the page it stands on.
    const Editor = defineComponent(() => {
        useOwnPageBar(() => editing.value);
        return () => h(`header`, `Release flow`);
    });
    app = createApp(
        defineComponent(() => {
            providePageBar({
                up: computed(() => true),
                offer: () => ({ held: computed(() => true), withdraw: () => undefined }),
                own: () => {
                    own += 1;
                    return () => void (own -= 1);
                },
            });
            return () => (opened.value ? h(Editor) : undefined);
        }),
    );
    app.mount(document.body.appendChild(document.createElement(`div`)));
    expect(own).toBe(1);
    editing.value = false;
    expect(own).toBe(0);
    editing.value = true;
    expect(own).toBe(1);
    opened.value = false;
    await nextTick();
    expect(own).toBe(0);
});
