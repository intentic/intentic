import "@intentic/testing/dom";
import { installI18n } from "@intentic/ui/i18n";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick, ref } from "vue";
import BrowserLibrary from "./BrowserLibrary.vue";
import type { LibraryMode } from "./historyOverlay";

let app: App | undefined;
afterEach(() => {
    app?.unmount();
    document.body.replaceChildren();
});

const open = async (first: LibraryMode) => {
    const mode = ref(first);
    const closed: string[] = [];
    const [before, place] = [document.createElement(`button`), document.createElement(`div`)];
    document.body.append(before, place);
    before.focus();
    app = createApp({ render: () => h(BrowserLibrary, { mode: mode.value, "onUpdate:mode": (next: LibraryMode) => (mode.value = next), onClose: () => closed.push(`closed`) }) });
    app.use(PrimeVue, { unstyled: true });
    await installI18n(app);
    app.mount(place);
    await nextTick();
    return { mode, closed, place };
};

it.each([`history`, `bookmarks`] as const)(`has the keyboard in the search of %s as it opens, so Escape closes it`, async (first) => {
    const { place, closed } = await open(first);
    expect(document.activeElement).toBe(place.querySelector(`input`));
    document.activeElement?.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Escape`, bubbles: true, cancelable: true }));
    expect(closed).toEqual([`closed`]);
});

it(`has it in the other page's as that takes its place`, async () => {
    const { mode, place, closed } = await open(`history`);
    const first = document.activeElement;
    mode.value = `bookmarks`;
    await nextTick();
    expect(document.activeElement).toBe(place.querySelector(`input`));
    expect(document.activeElement).not.toBe(first);
    expect(closed).toEqual([]);
});
