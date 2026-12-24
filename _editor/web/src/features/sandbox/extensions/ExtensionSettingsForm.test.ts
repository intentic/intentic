import "@intentic/testing/dom";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { SettingContribution } from "@intentic/extension-manifest";
import { IconStub } from "@intentic/ui/testing";
import PrimeVue from "primevue/config";
import { type App, createApp, h } from "vue";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { EXTENSION_SETTINGS, openExtensionSettings } from "../../extensions/useExtensionSettings";
import ExtensionSettingsForm from "./ExtensionSettingsForm.vue";

/* One extension's settings: a change saves that setting alone, and one the sandbox refused stays typed beside its reason. */

const stored: Record<string, string | number | boolean> = {};
const sent: unknown[] = [];
let refusal: string | undefined;
const { extensions } = fakeSandboxRpc({
    extensions: {
        settings: async () => ({ settings: { ...stored }, secretsSet: [] }),
        setSettings: async (input: { settings: Record<string, string | number | boolean>; changed?: readonly string[] }) => {
            sent.push(input);
            if (refusal !== undefined) {
                throw new Error(refusal);
            }
            for (const key of input.changed ?? []) {
                stored[key] = input.settings[key]!;
            }
            return { ok: true };
        },
    },
});

const SETTINGS: SettingContribution[] = [
    { key: `keep`, type: `number`, title: `Keep for`, default: 30 },
    { key: `relays`, type: `string`, title: `Relays`, default: `wss://a`, multiline: true },
];

let app: App | undefined;
const mount = (extensionId: string): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({ render: () => h(ExtensionSettingsForm, { extensionId, settings: SETTINGS }) });
    const store = openExtensionSettings(extensionId, extensions);
    app.provide(EXTENSION_SETTINGS, () => store);
    app.use(PrimeVue);
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(el);
    return el;
};
const boxOf = (el: HTMLElement, tag: `input` | `textarea`): HTMLInputElement | HTMLTextAreaElement => el.querySelector<HTMLInputElement | HTMLTextAreaElement>(tag)!;
const give = (box: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
    box.value = value;
    box.dispatchEvent(new Event(`change`));
};

afterEach(() => {
    app?.unmount();
    document.body.innerHTML = ``;
});

beforeEach(() => {
    for (const key of Object.keys(stored)) {
        delete stored[key];
    }
    sent.length = 0;
    refusal = undefined;
});

test(`a change names the setting it changes, and shows what another window stored meanwhile`, async () => {
    stored[`keep`] = 30;
    const form = mount(`a.two-windows`);
    await waitFor(() => expect(boxOf(form, `input`).value).toBe(`30`), SETTLES);
    stored[`keep`] = 90;
    expect(boxOf(form, `textarea`).value).toBe(`wss://a`);
    give(boxOf(form, `textarea`), `wss://b\nwss://c`);
    await waitFor(() => expect(boxOf(form, `input`).value).toBe(`90`), SETTLES);
    expect(sent).toMatchObject([{ settings: { relays: `wss://b\nwss://c` }, changed: [`relays`] }]);
    expect(stored).toEqual({ keep: 90, relays: `wss://b\nwss://c` });
});

test(`a refused save keeps what was typed and says why, until the next one is taken`, async () => {
    stored[`keep`] = 30;
    refusal = `only a maintainer may change this`;
    const form = mount(`a.refused`);
    give(boxOf(form, `input`), `7`);
    await waitFor(() => expect(form.textContent).toContain(`only a maintainer may change this`), SETTLES);
    expect(boxOf(form, `input`).value).toBe(`7`);
    refusal = undefined;
    give(boxOf(form, `input`), `8`);
    await waitFor(() => expect(form.textContent).not.toContain(`only a maintainer may change this`), SETTLES);
    expect(stored[`keep`]).toBe(8);
});
