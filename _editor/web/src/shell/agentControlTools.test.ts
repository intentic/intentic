// What an agent's two control tools read and do, on the kit's real components. The point of them is that a step lands
// exactly as a press would: through the component's own model, so the parent's v-model sees the change. And that a
// name finds one control or says why it can't, rather than working whichever matched first.
import "@intentic/testing/dom";
import { armAgentControls, ConfirmDialog, DisclosureRow, Picker } from "@intentic/ui";
import PrimeVue from "primevue/config";
import { type App, createApp, h, nextTick, ref } from "vue";
import { actOnControls, readControls } from "./agentControlTools";

// Armed before anything mounts, as main.ts does in a dev build.
const registry = armAgentControls();

const mounted: { app: App; host: HTMLElement }[] = [];
afterEach(() => {
    for (const { app, host } of mounted.splice(0)) {
        app.unmount();
        host.remove();
    }
});

// jsdom lays nothing out, so no element has a box; a test gives one to each element it puts on screen.
const show = (element: Element): void => {
    Object.defineProperty(element, `getClientRects`, { value: () => [new DOMRect(0, 0, 10, 10)], configurable: true });
};

const mount = (render: () => ReturnType<typeof h>): HTMLElement => {
    const host = document.createElement(`div`);
    document.body.append(host);
    const app = createApp({ render });
    app.component(`Icon`, { render: () => null });
    app.directive(`tooltip`, {});
    app.use(PrimeVue);
    app.mount(host);
    mounted.push({ app, host });
    return host;
};

const showAll = (host: Element): void => {
    host.querySelectorAll(`*`).forEach(show);
};

const THEMES = [
    { value: `light`, label: `Light` },
    { value: `dark`, label: `Dark` },
    { value: `sanctum`, label: `Sanctum`, disabled: true },
];

const themePicker = async () => {
    const theme = ref<string | undefined>(`light`);
    const host = mount(() =>
        h(Picker, {
            options: THEMES,
            ariaLabel: `Theme`,
            modelValue: theme.value,
            "onUpdate:modelValue": (next: string | undefined) => (theme.value = next),
        }),
    );
    await nextTick();
    showAll(host);
    return theme;
};

it("lists a picker with its name, value and choices, and picks through its model", async () => {
    const theme = await themePicker();

    expect(readControls(registry, {}).controls).toMatchObject([
        { kind: `picker`, label: `Theme`, state: { value: `light` }, actions: { pick: `choice` } },
    ]);

    // By name and by a choice's words, case ignored.
    const result = await actOnControls(registry, { steps: [{ control: `theme`, action: `pick`, value: `dark` }] });
    expect(result.ok).toBe(true);
    expect(theme.value).toBe(`dark`);
    expect(result.steps[0]?.now).toMatchObject({ value: `dark`, chosen: `Dark` });
});

it("refuses a disabled choice, an unknown one and an unknown action in words", async () => {
    const theme = await themePicker();

    const disabled = await actOnControls(registry, { steps: [{ control: `Theme`, action: `pick`, value: `Sanctum` }] });
    expect(disabled).toMatchObject({ ok: false, failed: { step: 0, error: `"Sanctum" can't be chosen here` } });
    const unknown = await actOnControls(registry, { steps: [{ control: `Theme`, action: `pick`, value: `Mauve` }] });
    expect(unknown.failed?.error).toContain(`no choice "Mauve"`);
    const action = await actOnControls(registry, { steps: [{ control: `Theme`, action: `select`, value: `dark` }] });
    expect(action.failed?.error).toBe(`picker "Theme" takes no select now; it takes pick, setOpen`);
    const flag = await actOnControls(registry, { steps: [{ control: `Theme`, action: `setOpen`, value: `yes` }] });
    expect(flag.failed?.error).toContain(`true or false`);
    expect(theme.value).toBe(`light`);
});

it("refuses a name two controls share, naming both, and leaves the off-screen ones out unless asked", async () => {
    const open = ref(false);
    const row = (title: string): ReturnType<typeof h> =>
        h(DisclosureRow, { title, open: open.value, "onUpdate:open": (next: boolean) => (open.value = next) }, { below: () => h(`p`, `details`) });
    const host = mount(() => h(`div`, [row(`Build log`), row(`Deploy log`), h(`div`, { class: `hidden` }, [row(`Old log`)])]));
    await nextTick();
    for (const element of host.querySelectorAll(`*`)) {
        if (element.closest(`.hidden`) === null) {
            show(element);
        }
    }

    expect(readControls(registry, { kind: `disclosure` }).controls.map((control) => control.label)).toEqual([`Build log`, `Deploy log`]);
    expect(readControls(registry, { kind: `disclosure`, offScreen: true }).controls.map((control) => control.label)).toEqual([
        `Build log`,
        `Deploy log`,
        `Old log`,
    ]);

    const ambiguous = await actOnControls(registry, { steps: [{ control: `log`, action: `setOpen`, value: true }] });
    expect(ambiguous.failed?.error).toMatch(
        /^"log" names 2 controls: c\d+ \(disclosure "Build log"\), c\d+ \(disclosure "Deploy log"\); pass a ref$/u,
    );

    const opened = await actOnControls(registry, { steps: [{ control: `Build log`, action: `setOpen`, value: true }] });
    expect(opened.ok).toBe(true);
    expect(open.value).toBe(true);
});

it("offers nothing on a dialog that is closed, so a confirm nobody sees can't be answered", async () => {
    const answers: string[] = [];
    mount(() => h(ConfirmDialog, { open: false, header: `Delete this session?`, confirmLabel: `Delete`, onConfirm: () => answers.push(`confirm`) }));
    await nextTick();

    const [dialog] = readControls(registry, { kind: `dialog`, offScreen: true }).controls;
    expect(dialog).toMatchObject({ state: { open: false }, actions: {} });
    const result = await actOnControls(registry, { steps: [{ control: `Delete this session?`, action: `confirm` }] });
    expect(result.failed?.error).toBe(`dialog "Delete this session?" takes no confirm now; it takes nothing`);
    expect(answers).toEqual([]);
});
