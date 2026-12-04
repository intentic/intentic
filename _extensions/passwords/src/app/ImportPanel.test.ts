import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { FirefoxProfile, ImportResult, PasswordsPort } from "./port.js";

// The import step against a fake port: Firefox found on this computer is offered beside the file picker; a profile
// locked with a primary password asks for it before anything is read, says so when it was wrong, and imports with the
// right one; a read that fails says the CSV route with Firefox's own steps.

Object.defineProperty(window, `matchMedia`, {
    value: (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }),
    configurable: true,
});

await import("@intentic/testing/bun-vue");
const { createApp, h } = await import("vue");
const { default: PrimeVue } = await import("primevue/config");
const { Icon } = await import("@intentic/extension-ui");
const { registerExtensionMessages } = await import("@intentic/extension-ui/i18n");
const { messages, PASSWORDS_EXTENSION_ID } = await import("../i18n.js");
await registerExtensionMessages(PASSWORDS_EXTENSION_ID, messages);
const { default: ImportPanel } = await import("./ImportPanel.vue");

type ImportPort = Pick<PasswordsPort, `importRows` | `firefoxProfiles` | `importFirefox`>;

const LOCKED: FirefoxProfile = { id: `/home/ann/snap/firefox/common/.mozilla/firefox/abcd.default-release`, name: `default-release`, default: true, logins: 42, primaryPassword: true };
const IMPORTED: ImportResult = { saved: 40, updated: 1, unchanged: 0, skipped: 1 };

let unmount: (() => void) | undefined;
afterEach(() => unmount?.());

const mount = (port: ImportPort, imported: ImportResult[] = []): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({ render: () => h(ImportPanel, { port, onImported: (result: ImportResult) => imported.push(result) }) });
    app.use(PrimeVue);
    app.component(`Icon`, Icon);
    app.directive(`tooltip`, {});
    app.mount(el);
    unmount = () => {
        app.unmount();
        el.remove();
    };
    return el;
};

const button = (el: HTMLElement, text: string): HTMLButtonElement => {
    const found = [...el.querySelectorAll(`button`)].find((candidate) => candidate.textContent?.trim().includes(text) === true);
    if (found === undefined) {
        throw new Error(`no button "${text}" in: ${el.textContent ?? ``}`);
    }
    return found;
};

const type = (el: HTMLElement, value: string): void => {
    const field = el.querySelector<HTMLInputElement>(`input[type="password"]`);
    if (field === null) {
        throw new Error(`no password field in: ${el.textContent ?? ``}`);
    }
    field.value = value;
    field.dispatchEvent(new Event(`input`));
};

describe(`ImportPanel`, () => {
    it(`asks a locked Firefox profile's primary password first, says when it is wrong, and imports with the right one`, async () => {
        const asked: (string | undefined)[] = [];
        const imported: ImportResult[] = [];
        const el = mount(
            {
                importRows: async () => IMPORTED,
                firefoxProfiles: async () => [LOCKED],
                importFirefox: async (profile, primaryPassword) => {
                    expect(profile).toBe(LOCKED.id);
                    asked.push(primaryPassword);
                    return primaryPassword === `right` ? IMPORTED : { primaryPassword: `wrong` };
                },
            },
            imported,
        );
        await waitFor(() => expect(el.textContent).toContain(`Firefox on this computer: 42 saved passwords`));
        button(el, `Import from Firefox`).click();
        await waitFor(() => expect(el.textContent).toContain(`Firefox keeps these behind its primary password`));
        expect(asked).toEqual([]);
        expect(el.textContent).toContain(`about:logins`);

        type(el, `nope`);
        await waitFor(() => expect(button(el, `Import from Firefox`).disabled).toBe(false));
        button(el, `Import from Firefox`).click();
        await waitFor(() => expect(el.textContent).toContain(`That is not this profile's primary password.`));
        expect(asked).toEqual([`nope`]);

        type(el, `right`);
        await waitFor(() => expect(button(el, `Import from Firefox`).disabled).toBe(false));
        button(el, `Import from Firefox`).click();
        await waitFor(() => expect(el.querySelector(`[role="status"]`)?.textContent).toContain(`40 saved, 1 updated, 0 already here.`));
        expect(asked).toEqual([`nope`, `right`]);
        expect(imported).toEqual([IMPORTED]);
        // Nothing was written to a file, so there is no file to delete.
        expect(el.textContent).not.toContain(`Delete it once you are done`);
        expect(el.querySelector(`input[type="password"]`)).toBeNull();
    });

    it(`imports an unlocked profile at once, and points to Firefox's own export when the read fails`, async () => {
        const asked: (string | undefined)[] = [];
        let fail = true;
        const el = mount({
            importRows: async () => IMPORTED,
            firefoxProfiles: async () => [{ ...LOCKED, primaryPassword: false }],
            importFirefox: async (_profile, primaryPassword) => {
                asked.push(primaryPassword);
                if (fail) {
                    throw new Error(`Firefox's key store is not in a shape this version can read (PBE algorithm).`);
                }
                return IMPORTED;
            },
        });
        await waitFor(() => expect(button(el, `Import from Firefox`).disabled).toBe(false));
        button(el, `Import from Firefox`).click();
        await waitFor(() => expect(el.textContent).toContain(`not in a shape this version can read`));
        expect(el.textContent).toContain(`Or export them from Firefox: open about:logins`);
        fail = false;
        button(el, `Import from Firefox`).click();
        await waitFor(() => expect(el.querySelector(`[role="status"]`)?.textContent).toContain(`40 saved`));
        expect(asked).toEqual([undefined, undefined]);
    });

    it(`offers the file alone where no Firefox is found, with how each browser and manager exports`, async () => {
        const el = mount({ importRows: async () => IMPORTED, firefoxProfiles: async () => [] });
        await waitFor(() => expect(button(el, `Choose a file`).disabled).toBe(false));
        expect(el.querySelector(`[data-testid="firefox-profile"]`)).toBeNull();
        expect(el.textContent).toContain(`Firefox: open about:logins, then ⋯ → Export Passwords…`);
        expect(el.textContent).toContain(`Chrome, Edge, Brave`);
    });
});
