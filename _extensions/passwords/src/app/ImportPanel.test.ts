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

    it(`brings a browser's passwords in through its own export, and says the file is deleted`, async () => {
        copied.length = 0;
        const imported: ImportResult[] = [];
        let arrive: (() => void) | undefined;
        const asked: string[] = [];
        const el = mount(
            {
                importRows: async () => IMPORTED,
                firefoxProfiles: async () => [],
                stores: async () => [BRAVE],
                bringIn: async (store, { onOpened, onFound }) => {
                    asked.push(store);
                    onOpened?.({ opened: true, folders: [`C:\\Users\\ada\\Downloads`] });
                    await new Promise<void>((resolve) => {
                        arrive = resolve;
                    });
                    onFound?.(EXPORT);
                    return { file: EXPORT, deleted: true, result: IMPORTED };
                },
            },
            imported,
        );
        await waitFor(() => expect(button(el, `Bring in 89 passwords from Brave`).disabled).toBe(false));
        button(el, `Bring in 89 passwords from Brave`).click();
        await waitFor(() => expect(el.textContent).toContain(`Waiting for the file in Downloads…`));
        // The page's address on the clipboard and on screen, and the one thing to click there.
        expect(copied).toEqual([`brave://password-manager/settings`]);
        expect(el.textContent).toContain(`In Brave, paste the address you just copied into the address bar:`);
        expect(el.querySelector<HTMLInputElement>(`[data-testid="bring-in"] input`)?.value).toBe(`brave://password-manager/settings`);
        expect(el.textContent).toContain(`Click Download file beside Export passwords, then Save.`);
        expect(asked).toEqual([`Brave/Default`]);

        arrive?.();
        await waitFor(() => expect(el.querySelector(`[role="status"]`)?.textContent).toContain(`40 saved, 1 updated, 0 already here.`));
        expect(el.textContent).toContain(`Deleted ${EXPORT}.`);
        expect(el.querySelector(`[data-testid="delete-failed"]`)).toBeNull();
        // The app reads its list again when the run ends, whichever view started it; the panel hands nothing up.
        expect(imported).toEqual([]);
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

    it(`keeps waiting for the export when the view goes, and shows the wait again where it comes back`, async () => {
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
        await waitFor(() => expect(stopped?.aborted).toBe(true));
    });

    it(`stops waiting for the export the moment it is cancelled`, async () => {
        let stopped: AbortSignal | undefined;
        const el = mount({
            importRows: async () => IMPORTED,
            firefoxProfiles: async () => [],
            stores: async () => [{ ...BRAVE, exportPage: `edge://wallet/passwords`, browser: `Edge`, id: `Edge/Default`, exportSteps: `menu`, logins: 12, missing: 3 }],
            bringIn: (_store, { signal }) =>
                new Promise<BroughtIn>((_resolve, reject) => {
                    stopped = signal;
                    signal.addEventListener(`abort`, () => reject(new Error(`stopped`)));
                }),
        });
        await waitFor(() => expect(button(el, `Bring in 3 new passwords from Edge`).disabled).toBe(false));
        button(el, `Bring in 3 new passwords from Edge`).click();
        await waitFor(() => expect(el.textContent).toContain(`Choose ⋯ above your passwords, then Export passwords, then Save.`));
        button(el, `Cancel`).click();
        await waitFor(() => expect(button(el, `Bring in 3 new passwords from Edge`).disabled).toBe(false));
        expect(stopped?.aborted).toBe(true);
        expect(el.querySelector(`[data-testid="bring-in"]`)).toBeNull();
    });
});
