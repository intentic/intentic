// A sandbox carried from a new tab to the dock of Intentic OS's screen, or to where that will stand.
import "@intentic/testing/dom";
import { installI18n } from "@intentic/ui/i18n";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick } from "vue";
import type { LocalBrowserAct } from "../../app/environments/localHost";
import NewTab from "../browser/newTab/NewTab.vue";
import { SYSTEM_DOCK } from "../browser/newTab/systemDock";
import DockCarrier from "./DockCarrier.vue";

let app: App | undefined;
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.replaceChildren();
});

const mount = async (dock?: number) => {
    const asked: LocalBrowserAct[] = [];
    const place = document.createElement(`div`);
    document.body.append(place);
    const roster = { signedIn: true, account: { email: `ada@example.com` }, sandboxes: [{ id: `shop`, name: `Shop` }] };
    app = createApp({
        render: () =>
            h(NewTab, { roster: { ...roster, ...(dock === undefined ? {} : { dock }) }, onDock: (act: LocalBrowserAct) => void asked.push(act) }),
    });
    app.use(PrimeVue, { unstyled: true });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.provide(SYSTEM_DOCK, DockCarrier);
    await installI18n(app);
    app.mount(place);
    await nextTick();
    return { asked, landing: () => place.querySelector(`.dock-landing`), tile: () => place.querySelector<HTMLElement>(`button`) };
};
const at = (type: string, x: number, y: number): PointerEvent =>
    new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        button: 0,
        buttons: type === `pointerup` ? 0 : 1,
        pointerType: `mouse`,
    });
const carry = async (tile: HTMLElement | null, to: readonly [number, number]): Promise<void> => {
    tile?.dispatchEvent(at(`pointerdown`, 100, 100));
    window.dispatchEvent(at(`pointermove`, 120, 140));
    window.dispatchEvent(at(`pointermove`, ...to));
    await nextTick();
};

it(`is where a sandbox let go of along the bottom goes, and its place there is drawn while there is none`, async () => {
    const { asked, landing, tile } = await mount(0);
    expect(landing()).toBeNull();
    await carry(tile(), [400, window.innerHeight - 20]);
    expect(landing()?.textContent).toContain(`Keep in Dock`);
    window.dispatchEvent(at(`pointerup`, 400, window.innerHeight - 20));
    await nextTick();
    expect(asked).toEqual([{ do: `dock`, sandbox: `shop`, on: true }]);
    expect(landing()).toBeNull();
});

it(`hears where one is over it, past this page's lower edge, and once that it no longer is`, async () => {
    const { asked, landing, tile } = await mount(84);
    await carry(tile(), [400, window.innerHeight + 30]);
    expect(landing()).toBeNull();
    window.dispatchEvent(at(`pointermove`, 420, 200));
    window.dispatchEvent(at(`pointermove`, 430, 210));
    window.dispatchEvent(at(`pointerup`, 430, 210));
    expect(asked).toEqual([
        { do: `overDock`, sandbox: `shop`, x: 400 },
        { do: `overDock`, x: 420 },
    ]);
});

it(`is nothing a sandbox can be carried to on any other screen`, async () => {
    const { asked, tile } = await mount();
    await carry(tile(), [400, window.innerHeight + 30]);
    window.dispatchEvent(at(`pointerup`, 400, window.innerHeight + 30));
    expect(asked).toEqual([]);
});
