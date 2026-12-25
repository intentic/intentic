import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { BroughtIn, FirefoxProfile, ImportResult, PasswordsPort, PasswordStore } from "./port.js";

// The import step against a fake port: Firefox found on this computer is offered beside the file picker; a profile
// locked with a primary password asks for it before anything is read, says so when it was wrong, and imports with the
// right one; a read that fails says the CSV route with Firefox's own steps. A Chromium browser's passwords come in
// through its own export: the page's address copied, the one click said, the file waited for, then deleted, which is
// said, and said loudly where it could not be.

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

type ImportPort = Pick<PasswordsPort, `importRows` | `firefoxProfiles` | `importFirefox` | `stores` | `bringIn`>;

const LOCKED: FirefoxProfile = { id: `/home/ann/snap/firefox/common/.mozilla/firefox/abcd.default-release`, name: `default-release`, default: true, logins: 42, primaryPassword: true };
const IMPORTED: ImportResult = { saved: 40, updated: 1, unchanged: 0, skipped: 1 };
const BRAVE: PasswordStore = { kind: `chromium`, id: `Brave/Default`, browser: `Brave`, profile: `Ada`, default: true, logins: 89, missing: 89, exportPage: `brave://password-manager/settings`, exportSteps: `download-file` };
const EXPORT = `C:\\Users\\ada\\Downloads\\Brave Passwords.csv`;

// What the press writes to the clipboard: the test DOM's own clipboard is stood in for.
const copied: string[] = [];
Object.defineProperty(navigator, `clipboard`, {
    value: {
        writeText: async (text: string) => {
            copied.push(text);
        },
    },
    configurable: true,
});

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
        expect(el.querySelector(`input[type="password"]`)).toBeNull();
    });

    it(`says loudly where an export could not be deleted, refused or not`, async () => {
        const brought: BroughtIn = { file: EXPORT, deleted: false, deleteFailed: `EBUSY: resource busy or locked`, refused: `You said no on this computer.` };
        const imported: ImportResult[] = [];
        const el = mount({ importRows: async () => IMPORTED, firefoxProfiles: async () => [], stores: async () => [BRAVE], bringIn: async () => brought }, imported);
        await waitFor(() => expect(button(el, `Bring in 89 passwords from Brave`).disabled).toBe(false));
        button(el, `Bring in 89 passwords from Brave`).click();
        await waitFor(() => expect(el.querySelector(`[data-testid="delete-failed"]`)).not.toBeNull());
        const loud = el.querySelector(`[data-testid="delete-failed"]`)?.textContent ?? ``;
        expect(loud).toContain(EXPORT);
        expect(loud).toContain(`EBUSY`);
        expect(loud).toContain(`plain text`);
        expect(el.textContent).toContain(`Nothing was brought in: You said no on this computer.`);
        expect(el.textContent).not.toContain(`Deleted `);
        expect(imported).toEqual([]);
    });

    it(`keeps waiting for the export when the view goes, shows the wait again where it comes back, and stops it once cancelled`, async () => {
        let stopped: AbortSignal | undefined;
        const port: ImportPort = {
            importRows: async () => IMPORTED,
            firefoxProfiles: async () => [],
            stores: async () => [BRAVE],
            bringIn: (_store, { signal }) =>
                new Promise<BroughtIn>((_resolve, reject) => {
                    stopped = signal;
                    signal.addEventListener(`abort`, () => reject(new Error(`stopped`)));
                }),
        };
        const first = mount(port);
        await waitFor(() => expect(button(first, `Bring in 89 passwords from Brave`).disabled).toBe(false));
        button(first, `Bring in 89 passwords from Brave`).click();
        await waitFor(() => expect(first.textContent).toContain(`Waiting for the file in Downloads…`));
        unmount?.();
        expect(stopped?.aborted).toBe(false);

        const again = mount(port);
        await waitFor(() => expect(again.textContent).toContain(`Waiting for the file in Downloads…`));
        button(again, `Cancel`).click();
        await waitFor(() => expect(button(again, `Bring in 89 passwords from Brave`).disabled).toBe(false));
        expect(stopped?.aborted).toBe(true);
    });
});
