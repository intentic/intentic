// Intentic OS's dock: what stands in it of each resource, and what a press there asks for.
import "@intentic/testing/dom";
import { installI18n } from "@intentic/ui/i18n";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick } from "vue";
import type { DockOver, DockPress, DockShown, DockState } from "../../app/environments/localHost";
import Dock from "./Dock.vue";

let app: App | undefined;
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.replaceChildren();
});

const shown = (id: string, more: Partial<DockShown> = {}): DockShown => ({
    id,
    name: id,
    resource: { kind: `sandbox`, id },
    open: false,
    front: false,
    views: [],
    apps: [],
    ...more,
});

const mount = async (resources: readonly DockShown[]) => {
    const pressed: DockPress[] = [];
    const asked: string[] = [];
    let tell: (state: DockState) => void = () => undefined;
    let over: (carried: DockOver | undefined) => void = () => undefined;
    let pointer: (x: number | undefined) => void = () => undefined;
    const place = document.createElement(`div`);
    document.body.append(place);
    app = createApp({
        render: () =>
            h(Dock, {
                host: {
                    state: async () => ({ strip: 84, resources }),
                    onState: (listener) => {
                        tell = listener;
                        return () => undefined;
                    },
                    onOver: (listener) => {
                        over = listener;
                        return () => undefined;
                    },
                    onPointer: (listener) => {
                        pointer = listener;
                        return () => undefined;
                    },
                    drawn: async () => void asked.push(`drawn with ${place.querySelectorAll(`button`).length}`),
                    reach: async (height, holds) => void asked.push(`reach ${height} ${holds}`),
                    press: async (press) => void pressed.push(press),
                },
            }),
    });
    app.use(PrimeVue, { unstyled: true });
    app.component(`Icon`, IconStub);
    await installI18n(app);
    app.mount(place);
    for (let turn = 0; turn < 6; turn += 1) {
        await nextTick();
    }
    // One on its way out is drawn until it has faded.
    const labels = (): (string | null)[] =>
        [...place.querySelectorAll(`.dock-group:not(.dock-group-leave-active) button`)].map((button) => button.getAttribute(`aria-label`));
    return {
        pressed,
        asked,
        place,
        labels,
        press: (label: string) => place.querySelector<HTMLElement>(`button[aria-label="${label}"]`)?.click(),
        tell: async (next: readonly DockShown[]) => {
            tell({ strip: 84, resources: next });
            await nextTick();
        },
        pointer: async (x: number | undefined) => {
            pointer(x);
            await nextTick();
        },
        carry: async (carried: DockOver | undefined) => {
            over(carried);
            await nextTick();
        },
    };
};

const shop = shown(`shop`, {
    views: [{ page: `ext/mail`, label: `Mail` }],
    apps: [{ key: `code`, name: `VS Code`, color: `#2b7ec1`, opens: `screen` }],
});

it(`has a sandbox, its views and its apps, each of which is gone to by a press`, async () => {
    const dock = await mount([shop]);
    expect(dock.labels()).toEqual([`shop`, `Mail`, `VS Code`]);
    [`shop`, `Mail`, `VS Code`].forEach(dock.press);
    const resource = { kind: `sandbox`, id: `shop` } as const;
    expect(dock.pressed).toEqual([
        { do: `open`, resource },
        { do: `view`, resource, page: `ext/mail` },
        { do: `app`, resource, key: `code` },
    ]);
});

it(`says it is drawn once what is in it is on screen, with the pointer its own over the strip alone`, async () => {
    const { asked } = await mount([shop]);
    expect(asked).toEqual([`reach 84 false`, `drawn with 3`]);
});

it(`has the two pages every sandbox has for one whose page has not said yet`, async () => {
    expect((await mount([shown(`docs`)])).labels()).toEqual([`docs`, `Agents`, `Files`]);
});

it(`follows what the app says is in it`, async () => {
    const dock = await mount([shop]);
    await dock.tell([shop, shown(`docs`)]);
    expect(dock.labels()).toHaveLength(6);
});

it(`makes room for a sandbox carried over it, and says which place that is`, async () => {
    const dock = await mount([shop]);
    await dock.carry({ id: `docs`, name: `docs`, x: 0 });
    expect(dock.labels()[0]).toBe(`docs`);
    expect(dock.pressed).toEqual([{ do: `slot`, to: 0 }]);
    await dock.carry({ id: `docs`, name: `docs`, x: 5000 });
    expect(dock.pressed.at(-1)).toEqual({ do: `slot`, to: 1 });
    await dock.carry(undefined);
    expect(dock.labels()).toHaveLength(3);
});

it(`names what is under the pointer until the app says that is gone, whatever move the page still hears of`, async () => {
    const dock = await mount([shop]);
    const middle = window.innerWidth / 2;
    const named = (): number => dock.place.querySelectorAll(`.dock-name`).length;
    const move = async (): Promise<void> => {
        const init = { clientX: middle, clientY: window.innerHeight - 40, bubbles: true };
        dock.place.querySelector(`main`)?.dispatchEvent(new PointerEvent(`pointermove`, init));
        await nextTick();
    };
    await move();
    expect(named()).toBe(1);
    await dock.pointer(undefined);
    await move();
    expect(named()).toBe(0);
    await dock.pointer(middle);
    expect(named()).toBe(1);
});
