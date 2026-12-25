import "@intentic/testing/dom";
import { installI18n } from "@intentic/ui/i18n";
import { IconStub } from "@intentic/ui/testing";
import { type App, createApp, h, nextTick } from "vue";
import type { LocalBrowserBarItem } from "../../app/environments/localHost";
import PageBar from "./PageBar.vue";

let app: App | undefined;
afterEach(() => {
    app?.unmount();
    document.body.replaceChildren();
});

const mount = async (items: readonly LocalBrowserBarItem[]) => {
    const pressed: string[] = [];
    const place = document.createElement(`div`);
    document.body.append(place);
    app = createApp({ render: () => h(PageBar, { items, of: `Shop`, onPress: (item: string) => void pressed.push(item) }) });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    await installI18n(app);
    app.mount(place);
    await nextTick();
    return { pressed, place, buttons: () => [...place.querySelectorAll<HTMLElement>(`button`)] };
};

it(`draws what a page has there with this browser's glyphs, and says which was pressed`, async () => {
    const bar = await mount([
        { id: `search`, icon: `search`, label: `Search` },
        { id: `settings`, icon: `sliders-h`, label: `Settings`, on: true },
    ]);
    expect(bar.place.querySelector(`[role="toolbar"]`)?.getAttribute(`aria-label`)).toContain(`Shop`);
    expect(bar.buttons().map((button) => [button.getAttribute(`aria-label`), button.getAttribute(`aria-pressed`)])).toEqual([
        [`Search`, null],
        [`Settings`, `true`],
    ]);
    bar.buttons()[1]?.click();
    expect(bar.pressed).toEqual([`settings`]);
});

it(`draws one with no glyph this browser knows as its name`, async () => {
    const bar = await mount([
        { id: `shortcut-0`, label: `New post` },
        { id: `odd`, icon: `no-such-glyph`, label: `Odd` },
    ]);
    expect(bar.buttons().map((button) => button.textContent?.trim())).toEqual([`New post`, `Odd`]);
});

it(`says how many wait, and takes no room with nothing in it`, async () => {
    expect((await mount([{ id: `inbox`, icon: `inbox`, label: `Inbox`, count: 3 }])).place.textContent).toContain(`3`);
    app?.unmount();
    expect((await mount([])).place.querySelector(`[role="toolbar"]`)).toBeNull();
});
