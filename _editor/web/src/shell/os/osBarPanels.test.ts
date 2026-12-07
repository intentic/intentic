import "@intentic/testing/dom";
import { vTooltip } from "@intentic/ui";
import { createApp, defineComponent, h, nextTick, ref, withDirectives } from "vue";
import { arrivalOf, joinOsBar, type OsBarPanels, type PanelState, provideOsBarPanels, supersededOf } from "./osBarPanels";

const state = (id: string, parts: Partial<PanelState> = {}): PanelState => ({ id, up: false, pressed: false, appDrawn: false, ...parts });

describe(`arrivalOf`, () => {
    it(`moves nothing while no panel is up, or the one up was raised by resting`, () => {
        expect(arrivalOf([state(`launcher`), state(`sound`, { appDrawn: true })], `sound`)).toBeUndefined();
        expect(arrivalOf([state(`account`, { up: true }), state(`sound`, { appDrawn: true })], `sound`)).toBeUndefined();
    });

    it(`moves nothing on the mark of the panel already up`, () => {
        expect(arrivalOf([state(`launcher`, { up: true, pressed: true })], `launcher`)).toBeUndefined();
    });

    it(`puts the pressed one away and opens the one pointed at`, () => {
        const panels = [state(`launcher`, { up: true, pressed: true }), state(`account`), state(`sound`, { appDrawn: true })];
        expect(arrivalOf(panels, `account`)).toEqual({ hide: `launcher`, show: `account` });
        expect(arrivalOf(panels, `sound`)).toEqual({ hide: `launcher`, show: `sound` });
    });

    it(`leaves one sign's panel to the app to swap for another's`, () => {
        const panels = [state(`sound`, { up: true, pressed: true, appDrawn: true }), state(`network`, { appDrawn: true }), state(`launcher`)];
        expect(arrivalOf(panels, `network`)).toEqual({ hide: undefined, show: `network` });
        expect(arrivalOf(panels, `launcher`)).toEqual({ hide: `sound`, show: `launcher` });
    });
});

describe(`supersededOf`, () => {
    it(`puts away every older panel once a new one comes, and nothing otherwise`, () => {
        expect(supersededOf([], [`launcher`])).toEqual([]);
        expect(supersededOf([`launcher`], [`launcher`, `account`])).toEqual([`launcher`]);
        expect(supersededOf([`launcher`, `account`], [`account`])).toEqual([]);
        expect(supersededOf([`sound`], [`sound`])).toEqual([]);
    });
});

// The bar and two page-drawn panels, each a mark with a hint and a surface, as OsBar.vue holds the launcher and the account.
const mountBar = () => {
    const open = { launcher: ref(false), account: ref(false) };
    const pressed = { launcher: ref(true), account: ref(false) };
    let bar: OsBarPanels | undefined;
    const panelOf = (id: `launcher` | `account`) =>
        defineComponent({
            setup() {
                const surface = ref<HTMLElement | null>(null);
                const arrive = joinOsBar(id, {
                    up: () => open[id].value,
                    pressed: () => open[id].value && pressed[id].value,
                    show: () => {
                        open[id].value = true;
                        pressed[id].value = true;
                    },
                    hide: () => (open[id].value = false),
                    surface: () => surface.value,
                });
                return () => [
                    withDirectives(h(`button`, { class: `mark-${id}`, onPointerenter: arrive }, id), [[vTooltip, id]]),
                    open[id].value
                        ? h(`div`, { ref: surface, class: `surface-${id}` }, [withDirectives(h(`button`, { class: `inside-${id}` }, `x`), [[vTooltip, `Inside`]])])
                        : null,
                ];
            },
        });
    const Launcher = panelOf(`launcher`);
    const Account = panelOf(`account`);
    const host = document.createElement(`div`);
    document.body.append(host);
    const app = createApp({
        setup() {
            bar = provideOsBarPanels();
            return () => [h(Launcher), h(Account)];
        },
    });
    app.mount(host);
    const el = (selector: string): HTMLElement => host.querySelector<HTMLElement>(selector)!;
    const done = (): void => {
        app.unmount();
        host.remove();
    };
    return { open, pressed, bar: bar!, el, done };
};

const point = (el: HTMLElement, pointerType = `mouse`): void => {
    el.dispatchEvent(new PointerEvent(`pointerenter`, { pointerType }));
    el.dispatchEvent(new MouseEvent(`mouseenter`));
};
const tip = (): string | null => document.body.querySelector(`.ui-tooltip`)?.textContent ?? null;

describe(`provideOsBarPanels`, () => {
    it(`moves a pressed panel to the mark the mouse arrives on, and never on a finger`, async () => {
        const { open, el, done } = mountBar();
        open.launcher.value = true;
        await nextTick();
        point(el(`.mark-account`), `touch`);
        expect(open.account.value).toBe(false);

        point(el(`.mark-account`));
        await nextTick();
        expect(open.account.value).toBe(true);
        expect(open.launcher.value).toBe(false);
        done();
    });

    it(`puts away the panel up when another comes by any other way`, async () => {
        const { open, done } = mountBar();
        open.launcher.value = true;
        await nextTick();
        open.account.value = true;
        await nextTick();
        expect(open.launcher.value).toBe(false);
        expect(open.account.value).toBe(true);
        done();
    });

    it(`quiets every hint but the open panel's own while one is up`, async () => {
        const { open, bar, el, done } = mountBar();
        point(el(`.mark-account`));
        expect(tip()).toBe(`account`);
        el(`.mark-account`).dispatchEvent(new MouseEvent(`mouseleave`));

        open.launcher.value = true;
        await nextTick();
        expect(bar.up.value).toBe(`launcher`);
        // The account's mark, pointed at while a panel raised by resting is up, opens nothing and says nothing.
        open.launcher.value = false;
        open.account.value = true;
        await nextTick();
        point(el(`.mark-launcher`));
        expect(open.launcher.value).toBe(false);
        expect(tip()).toBeNull();
        point(el(`.inside-account`));
        expect(tip()).toBe(`Inside`);
        el(`.inside-account`).dispatchEvent(new MouseEvent(`mouseleave`));

        open.account.value = false;
        await nextTick();
        point(el(`.mark-launcher`));
        expect(tip()).toBe(`launcher`);
        done();
    });
});
