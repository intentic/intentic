import "@intentic/testing/dom";
import { Button, installUi } from "@intentic/ui";
import PrimeDialog from "primevue/dialog";
import PrimeButton from "../../../ui/src/components/primitives/PrimeButton.vue";
import { type App, createApp, h, nextTick, ref } from "vue";

let app: App | undefined;

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

/* PrimeVue's ripple directive reloads its core styles whenever a button of its own updates. */
it(`does not rewrite an unchanged PrimeVue stylesheet when a button updates`, async () => {
    const label = ref(`Before request`);
    const root = document.createElement(`div`);
    document.body.append(root);
    app = createApp({ render: () => h(PrimeButton, { label: label.value }) });
    installUi(app);
    app.mount(root);
    await nextTick();
    await new Promise<void>((resolve) => queueMicrotask(resolve));

    const base = document.head.querySelector<HTMLStyleElement>(`style[data-primevue-style-id="base"]`);
    expect(base).not.toBeNull();
    const mutations: MutationRecord[] = [];
    const observer = new MutationObserver((records) => mutations.push(...records));
    observer.observe(base!, { childList: true });

    label.value = `After request`;
    await nextTick();
    observer.disconnect();

    expect(root.textContent).toContain(`After request`);
    expect(mutations).toEqual([]);
});

it(`loads every lazily reached PrimeVue component stylesheet during app install`, async () => {
    const root = document.createElement(`div`);
    document.body.append(root);
    app = createApp({ render: () => h(`div`) });
    installUi(app);
    app.mount(root);
    await nextTick();

    const loaded = new Set(
        [...document.head.querySelectorAll<HTMLStyleElement>(`style[data-primevue-style-id]`)].map((style) => style.dataset[`primevueStyleId`]),
    );
    for (const component of [`button`, `checkbox`, `contextmenu`, `dialog`, `drawer`, `popover`, `toggleswitch`]) {
        expect(loaded).toContain(`${component}-variables`);
        expect(loaded).toContain(`${component}-style`);
    }
});

// A sheet that arrives after the page is drawn has the browser restyle all of it, in the task of whatever mounted it.
it(`adds no stylesheet when the first button and the first dialog are drawn`, async () => {
    const drawn = ref(false);
    const root = document.createElement(`div`);
    document.body.append(root);
    app = createApp({
        render: () =>
            drawn.value
                ? [h(Button, { label: `Unbind` }), h(PrimeButton, { label: `Mail` }), h(PrimeDialog, { visible: true, header: `Sure?` })]
                : h(`div`),
    });
    installUi(app);
    app.mount(root);
    await nextTick();
    const sheets = (): (string | undefined)[] =>
        [...document.head.querySelectorAll<HTMLStyleElement>(`style`)].map((style) => style.dataset[`primevueStyleId`]);
    const before = sheets();

    drawn.value = true;
    await nextTick();

    expect(root.querySelectorAll(`button.p-button`)).toHaveLength(2);
    expect(document.querySelector(`.p-dialog`)).not.toBeNull();
    expect(sheets()).toEqual(before);
});
