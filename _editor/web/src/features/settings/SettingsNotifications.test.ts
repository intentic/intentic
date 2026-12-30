// The push switch has to come to rest where the device actually is. PrimeVue's ToggleSwitch keeps its own copy of a press
// and lets go of it only when its model changes, so an enable refused without `state` ever passing through `on` (a
// blocked permission, which the desktop app's WebView2 answers without asking anyone) held the switch on, disabled
// there for good. jsdom: mounts the page and presses the real switch.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { t } from "@intentic/ui/i18n";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, computed, createApp, nextTick, ref } from "vue";
import type { PushReach } from "@intentic/sandbox-contract/schemas/push";
import type { PushState } from "../../workbench/push/usePushNotifications";

const state = ref<PushState>(`off`);
const busy = ref(false);
// The composable's own gate, as far as this page reads it.
const canToggle = computed(() => (state.value === `off` || state.value === `on`) && !busy.value);

// Holds the chain open until a test answers it, the way a permission prompt does, then lands where the answer says.
let answer: (next: PushState) => void = () => undefined;
const chain = (): Promise<void> => {
    busy.value = true;
    return new Promise<void>((resolve) => {
        answer = (next) => {
            state.value = next;
            busy.value = false;
            resolve();
        };
    });
};
const enable = jest.fn(chain);
const disable = jest.fn(chain);

jest.doMock(`../../workbench/push/usePushNotifications`, () => ({
    usePushNotifications: () => ({
        state,
        busy,
        error: ref(undefined),
        delivered: ref(undefined),
        canToggle,
        enable,
        disable,
        sendTest: jest.fn(),
    }),
}));
const reach = ref<PushReach | undefined>(`smart`);
const choose = jest.fn();
jest.doMock(`../../workbench/push/usePushReach`, () => ({ usePushReach: () => ({ reach, choose, error: ref(undefined) }) }));
// Reaches the agents fleet at import, which this page never reads; only its test notice is pressed from here.
jest.doMock(`../../shell/browser-tab/desktopSignal`, () => ({ sendTestNotice: jest.fn() }));
// The phone app around the page, for the tests that put it there.
let inPhoneApp = false;
let setsNotifications = false;
const tellNative = jest.fn(() => true);
const realNativeApp = await import(`../../app/environments/nativeApp`);
jest.doMock(`../../app/environments/nativeApp`, () => ({
    ...realNativeApp,
    embedded: () => inPhoneApp,
    nativeSetsNotifications: () => setsNotifications,
    tellNative,
}));

const { default: SettingsNotifications } = await import(`./SettingsNotifications.vue`);

let app: App | undefined;
const mount = (): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp(SettingsNotifications);
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
    return el;
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    state.value = `off`;
    busy.value = false;
    setsNotifications = false;
    inPhoneApp = false;
    reach.value = `smart`;
    jest.clearAllMocks();
});

// The switch on the row that carries `title`: the innermost block holding both is the row's own line.
const switchBeside = (el: HTMLElement, title: string): HTMLInputElement => {
    const holders = [...el.querySelectorAll<HTMLElement>(`div`)].filter(
        (node) => (node.textContent ?? ``).includes(title) && node.querySelector(`input[role="switch"]`) !== null,
    );
    return holders.at(-1)!.querySelector<HTMLInputElement>(`input[role="switch"]`)!;
};

const NOTIFY = `Notify this device`;

test(`a refused enable lets the switch go, rather than holding it on over a device that never registered`, async () => {
    const el = mount();
    const toggle = switchBeside(el, NOTIFY);
    expect(toggle.checked).toBe(false);

    toggle.click();
    await waitFor(() => expect(enable).toHaveBeenCalledTimes(1));
    await nextTick();
    // While the chain runs, the switch says where the press is taking it, and cannot be pressed again.
    expect(toggle.getAttribute(`aria-checked`)).toBe(`true`);
    expect(toggle.disabled).toBe(true);

    answer(`denied`);
    await waitFor(() => expect(toggle.getAttribute(`aria-checked`)).toBe(`false`));
    expect(toggle.checked).toBe(false);
});

test(`a turn-off that does not go through puts the switch back on`, async () => {
    state.value = `on`;
    const el = mount();
    const toggle = switchBeside(el, NOTIFY);
    expect(toggle.checked).toBe(true);

    toggle.click();
    await waitFor(() => expect(disable).toHaveBeenCalledTimes(1));
    // The daemon kept the registration: still on, whatever the press said.
    answer(`on`);

    await waitFor(() => expect(toggle.getAttribute(`aria-checked`)).toBe(`true`));
    expect(toggle.checked).toBe(true);
});

test(`an app that opens the phone's own switch offers it as a press, in place of the words for where it is`, () => {
    inPhoneApp = true;
    setsNotifications = true;
    const el = mount();

    const press = [...el.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Notifications`));
    press?.click();
    expect(tellNative).toHaveBeenCalledWith({ kind: `notifications` });
});

// The reader's choice for all their devices, so it stands where this window takes no push of its own too: a phone app's page.
test(`how much rings is chosen from any window, opens its explanation on the name instead of raising the row, and is not offered by a sandbox without it`, async () => {
    state.value = `unsupported`;
    inPhoneApp = true;
    setsNotifications = true;
    const el = mount();
    const reachRow = el.querySelector<HTMLElement>(`[data-setting="push-reach"]`)!;
    expect(reachRow.textContent).not.toContain(t(`settings.settingsNotifications.reachSmartLine`));
    expect(reachRow.classList.contains(`min-h-12`)).toBe(true);
    expect(reachRow.classList.contains(`min-h-16`)).toBe(false);

    const hintTrigger = reachRow.querySelector<HTMLElement>(`[data-row-title] [tabindex="0"]`)!;
    hintTrigger.dispatchEvent(new FocusEvent(`focusin`, { bubbles: true }));
    await nextTick();
    expect(document.body.querySelector(`[role="tooltip"]`)?.textContent).toContain(t(`settings.settingsNotifications.reachSmartLine`));
    hintTrigger.dispatchEvent(new FocusEvent(`focusout`, { bubbles: true }));
    await nextTick();

    const asks = [...el.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === t(`settings.settingsNotifications.reachAsks`));
    asks?.click();
    expect(choose.mock.calls).toEqual([[`asks`]]);
    reach.value = undefined;
    await nextTick();
    expect(el.textContent).not.toContain(t(`settings.settingsNotifications.reach`));
});

test(`notify this device and while I'm away share the bare row height with the rest of the page when push is supported`, () => {
    const el = mount();
    const rows = [...el.querySelectorAll<HTMLElement>(`[data-row]`)];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
        expect(row.classList.contains(`min-h-12`)).toBe(true);
        expect(row.classList.contains(`min-h-16`)).toBe(false);
    }
});
