import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { KeyringNeedAnswer } from "@intentic/sandbox-contract/schemas/keyring";
import type { PasswordItem, PasswordPatch, PasswordRequest, PasswordsPort, PasswordsSettings, PasswordsSettingsPatch, PasswordStore, SourceStatus, VaultStatus } from "./port.js";

// The Passwords app against a fake port: a computer with no vault is taken through turning it on, its recovery key,
// the one yes to remembering and the import; a request is answered with the password that fits, or a value typed once
// when none does; and the sandbox's view offers nothing that manages the vault.

// The kit's device readout asks media queries at import; nothing here is about the screen.
Object.defineProperty(window, `matchMedia`, {
    value: (query: string) => ({ matches: false, media: query, addEventListener: () => undefined, removeEventListener: () => undefined }),
    configurable: true,
});

// Vue's DOM renderer takes the document it will draw into when it is first evaluated, so it is loaded once the DOM is.
await import("@intentic/testing/bun-vue");
const { createApp, h, nextTick } = await import("vue");
const { default: PrimeVue } = await import("primevue/config");
const { Icon } = await import("@intentic/extension-ui");
const { registerExtensionMessages } = await import("@intentic/extension-ui/i18n");
const { messages, PASSWORDS_EXTENSION_ID } = await import("../i18n.js");
await registerExtensionMessages(PASSWORDS_EXTENSION_ID, messages);
const { default: PasswordsApp } = await import("./PasswordsApp.vue");

const READY: VaultStatus = {
    kind: `ready`,
    locked: false,
    unlockedUntil: Date.now() + 600_000,
    unlock: [`hello`],
    pendingCaptures: 0,
    remember: { browser: true, terminal: true, apps: false, phone: false, sandbox: false },
    rememberAsked: true,
    computer: `rog`,
};
const SANDBOX = { url: `https://intentic-dev.intentic.app`, label: `intentic-dev` };
const GITHUB: PasswordItem = {
    name: `GITHUB_COM`,
    title: `github.com`,
    kind: `password`,
    category: `site`,
    username: `radarsu`,
    origins: [{ kind: `site`, host: `github.com` }],
    captured: { source: `browser`, via: `Brave`, at: Date.now() - 3_600_000 },
    fresh: false,
    unverified: false,
    createdAt: 1,
    updatedAt: 1,
    versions: 0,
    anyField: false,
    access: [{ sandbox: SANDBOX, level: `ask`, since: 1 }],
};
const NEED: PasswordRequest = {
    id: `need-1`,
    sandbox: SANDBOX,
    origin: { kind: `site`, host: `github.com` },
    username: `radarsu`,
    detail: `push the release branch`,
    at: Date.now() - 120_000,
    matches: [`GITHUB_COM`],
};

interface Calls {
    setUp: { hello: boolean; passphrase?: string | undefined }[];
    resets: number;
    remember: unknown[];
    sources: string[];
    answers: { id: string; answer: KeyringNeedAnswer; options?: { name?: string; value?: string } }[];
    edits: { name: string; patch: PasswordPatch }[];
    saved: { fileName: string; text: string }[];
    unlocks: (number | undefined)[];
    patches: PasswordsSettingsPatch[];
}

interface FakeOptions {
    status: VaultStatus;
    items?: PasswordItem[];
    requests?: PasswordRequest[];
    alreadySetUp?: boolean;
    reset?: boolean;
    savesFiles?: boolean;
    /** The keyring's settings over the defaults: a newer one's `keepUnlockedDays` and `askAgainMinutes`. */
    settings?: Partial<PasswordsSettings>;
    /** Browsers here holding passwords; absent, the port has no `stores` (an agent from before them). */
    stores?: PasswordStore[];
    browserSource?: Partial<SourceStatus>;
}

const fakePort = (options: FakeOptions) => {
    const calls: Calls = { setUp: [], resets: 0, remember: [], sources: [], answers: [], edits: [], saved: [], unlocks: [], patches: [] };
    let status = options.status;
    let requests = options.requests ?? [];
    let settings: PasswordsSettings = { remember: { browser: true, terminal: true, apps: false, phone: false, sandbox: false }, neverSave: [], autoLockMinutes: 15, lockOnSleep: true, ...options.settings };
    const stores = options.stores;
    const port: PasswordsPort = {
        status: async () => status,
        list: async () => options.items ?? [],
        sandboxes: async () => [SANDBOX],
        setUp: async (asked) => {
            calls.setUp.push(asked);
            status = READY;
            // A vault that was there already answers no key.
            return options.alreadySetUp === true ? {} : { recoveryKey: `ABCD-EFGH-IJKL-MNOP` };
        },
        unlock: async (minutes) => {
            calls.unlocks.push(minutes);
        },
        lock: async () => undefined,
        reset:
            options.reset === true
                ? async () => {
                      calls.resets += 1;
                      status = { kind: `not-set-up`, canSetUp: true, hello: true, computer: `rog` };
                  }
                : undefined,
        // A file of that name is in Downloads already, so the host saves beside it.
        saveRecoveryFile:
            options.savesFiles === true
                ? async (fileName, text) => {
                      calls.saved.push({ fileName, text });
                      return fileName.replace(/\.txt$/u, ` (2).txt`);
                  }
                : undefined,
        reveal: async () => ({ value: `hunter2` }),
        copy: async () => ({ clearsAt: Date.now() + 30_000 }),
        add: async () => ({ name: `NEW` }),
        edit: async (name, patch) => {
            calls.edits.push({ name, patch });
        },
        remove: async () => undefined,
        setAccess: async () => undefined,
        history: async () => [],
        restore: async () => undefined,
        undo: async () => undefined,
        seen: async () => undefined,
        requests: async () => requests,
        answer: async (id, answer, given) => {
            calls.answers.push(given === undefined ? { id, answer } : { id, answer, options: given });
            requests = requests.filter((request) => request.id !== id);
        },
        activity: async () => [],
        settings: async () => settings,
        updateSettings: async (patch) => {
            calls.remember.push(patch.remember);
            calls.patches.push(patch);
            const { remember, ...rest } = patch;
            settings = { ...settings, ...rest, remember: { ...settings.remember, ...remember } };
            return settings;
        },
        sources: async () => [
            { source: `browser`, on: false, ready: false, available: true, detail: `Brave`, asks: `Brave will ask once`, ...options.browserSource },
            // Set up on a Linux desktop signed in before it: its terminals have it from the next sign-in.
            { source: `terminal`, on: false, ready: true, available: true, pending: `Sign out and back in for your terminals to use it.` },
            { source: `phone`, on: false, ready: false, available: false, why: `No phone is paired.` },
        ],
        setUpSource: async (source) => {
            calls.sources.push(source);
        },
        importRows: async () => ({ saved: 0, updated: 0, unchanged: 0, skipped: 0 }),
        stores: stores === undefined ? undefined : async () => stores,
        bringIn: stores === undefined ? undefined : async () => ({ file: `C:\\Users\\ada\\Downloads\\Brave Passwords.csv`, deleted: true, result: { saved: 89, updated: 0, unchanged: 0, skipped: 0 } }),
    };
    return { port, calls };
};

let unmount: (() => void) | undefined;
afterEach(() => unmount?.());

const mount = (port: PasswordsPort, selection: { filter?: string; item?: string } = {}): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({ render: () => h(PasswordsApp, { port, selection }) });
    app.use(PrimeVue);
    // What the editor installs app-wide and the kit's PrimeVue controls draw with: its icons, and a tooltip that is no
    // business of these tests.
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


// Turning on asks for a passphrase typed twice; the button waits until both fields agree.
const PASSPHRASE = `correct horse battery`;
const turnOn = async (el: HTMLElement): Promise<void> => {
    for (const field of el.querySelectorAll<HTMLInputElement>(`input[type="password"]`)) {
        field.value = PASSPHRASE;
        field.dispatchEvent(new Event(`input`));
    }
    await waitFor(() => expect(button(el, `Turn on Passwords`).disabled).toBe(false));
    button(el, `Turn on Passwords`).click();
};

describe(`PasswordsApp`, () => {
    it(`waits for an update, then loads the passwords once it succeeds`, async () => {
        const { port } = fakePort({ status: READY });
        let updated = false;
        let finish: (() => void) | undefined;
        const status: PasswordsPort[`status`] = async () => updated ? READY : {
            kind: `unavailable`,
            reason: `Passwords needs an update on this computer.`,
            fix: {
                label: `Update Passwords`,
                run: async () => {
                    await new Promise<void>((resolve) => { finish = resolve; });
                    updated = true;
                },
            },
        };
        const el = mount({ ...port, status });
        await waitFor(() => expect(el.textContent).toContain(`Passwords needs an update on this computer.`));
        button(el, `Update Passwords`).click();
        await waitFor(() => expect(button(el, `Update Passwords`).disabled).toBe(true));
        finish?.();
        await waitFor(() => expect(el.textContent).toContain(`No passwords yet.`));
    });

    it(`shows an update's refusal and lets the person retry`, async () => {
        const { port } = fakePort({ status: {
            kind: `unavailable`,
            reason: `Passwords needs an update on this computer.`,
            fix: { label: `Update Passwords`, run: async () => { throw new Error(`You declined the keyring update.`); } },
        } });
        const el = mount(port);
        await waitFor(() => expect(el.textContent).toContain(`Passwords needs an update on this computer.`));
        button(el, `Update Passwords`).click();
        await waitFor(() => expect(el.querySelector(`[role="alert"]`)?.textContent).toBe(`You declined the keyring update.`));
        expect(button(el, `Try again`).disabled).toBe(false);
    });

    // Start Passwords finished, the status read again, and it still does not answer: said, rather than the button simply
    // coming back as if nothing had been pressed (2026-11-18).
    it(`says so when a fix ran and Passwords still is not available`, async () => {
        let reads = 0;
        let finishRead: (() => void) | undefined;
        const { port } = fakePort({ status: READY });
        const status: PasswordsPort[`status`] = async () => {
            reads += 1;
            if (reads > 1) {
                await new Promise<void>((resolve) => { finishRead = resolve; });
            }
            return {
                kind: `unavailable`,
                reason: `Passwords isn't answering right now.`,
                fix: { label: `Start Passwords`, doing: `Starting Passwords`, run: async () => undefined },
            };
        };
        const el = mount({ ...port, status });
        await waitFor(() => expect(el.textContent).toContain(`Passwords isn't answering right now.`));
        button(el, `Start Passwords`).click();
        await waitFor(() => expect(el.textContent).toContain(`Checking Passwords…`));
        finishRead?.();
        await waitFor(() => expect(el.querySelector(`[role="status"]`)?.textContent).toContain(`still isn't answering`));
        expect(button(el, `Try again`).disabled).toBe(false);
    });

    it(`draws a long fix's stages as the port reaches them, with what the person does now`, async () => {
        const { port } = fakePort({ status: READY });
        let reach: ((id: string, progress?: { received: number; total: number }) => void) | undefined;
        let finish: ((failure?: Error) => void) | undefined;
        const status: PasswordsPort[`status`] = async () => ({
            kind: `unavailable`,
            reason: `Passwords needs an update on this computer.`,
            fix: {
                label: `Update Passwords`,
                doing: `Updating Passwords`,
                steps: [
                    { id: `download`, label: `Download and check it` },
                    { id: `install`, label: `Install it`, hint: `Windows asks for an administrator's yes.` },
                    { id: `start`, label: `Start Passwords` },
                ],
                run: async (onStep) => {
                    reach = onStep;
                    await new Promise<void>((resolve, reject) => {
                        finish = (failure) => (failure === undefined ? resolve() : reject(failure));
                    });
                },
            },
        });
        const el = mount({ ...port, status });
        await waitFor(() => expect(el.textContent).toContain(`Passwords needs an update on this computer.`));
        button(el, `Update Passwords`).click();
        await waitFor(() => expect(el.textContent).toContain(`Updating Passwords`));
        reach?.(`download`);
        // A stage the fix does not draw moves nothing.
        reach?.(`consent`);
        await waitFor(() => expect(el.querySelector(`[aria-current="step"]`)?.textContent).toContain(`Download and check it`));
        // The download counts as it goes, under its own stage, with a bar.
        reach?.(`download`, { received: 19_000_000, total: 45_000_000 });
        await waitFor(() => expect(el.querySelector(`[aria-current="step"]`)?.textContent).toContain(`42% of 45 MB`));
        expect(el.querySelector(`[aria-current="step"] [role="progressbar"]`)?.getAttribute(`aria-valuenow`)).toBe(`42`);
        reach?.(`install`);
        await waitFor(() => expect(el.querySelector(`[aria-current="step"]`)?.textContent).toContain(`Windows asks for an administrator's yes.`));
        finish?.(new Error(`You declined the administrator's prompt.`));
        await waitFor(() => expect(el.querySelector(`[role="alert"]`)?.textContent).toBe(`You declined the administrator's prompt.`));
        // Stopped where it failed, the list stays up, and the way out is to try again.
        expect(el.querySelector(`[aria-current="step"]`)).toBeNull();
        expect(el.textContent).toContain(`Install it`);
        expect(button(el, `Try again`).disabled).toBe(false);
    });

    // A webview download takes the umask, which left the key readable by every account on Linux (2026-12-04).
    it(`saves the recovery key's file through the host, which keeps it to this person, rather than downloading it`, async () => {
        const { port, calls } = fakePort({ status: { kind: `not-set-up`, canSetUp: true, hello: false, computer: `ana-laptop` }, savesFiles: true });
        const el = mount(port);
        await waitFor(() => expect(el.textContent).toContain(`Your passwords stay on this computer`));
        await turnOn(el);
        await waitFor(() => expect(el.textContent).toContain(`ABCD-EFGH-IJKL-MNOP`));
        const createObjectURL = URL.createObjectURL;
        const downloads: unknown[] = [];
        URL.createObjectURL = (blob: Blob) => {
            downloads.push(blob);
            return `blob:recovery-key`;
        };
        try {
            button(el, `Save as file`).click();
            await waitFor(() => expect(el.querySelector(`[role="status"]`)?.textContent).toBe(`Saved to your Downloads folder as intentic-passwords-recovery-key (2).txt.`));
        } finally {
            URL.createObjectURL = createObjectURL;
        }
        expect(downloads).toHaveLength(0);
        expect(calls.saved).toHaveLength(1);
        expect(calls.saved[0]?.fileName).toBe(`intentic-passwords-recovery-key.txt`);
        expect(calls.saved[0]?.text).toContain(`ABCD-EFGH-IJKL-MNOP`);
        expect(calls.saved[0]?.text).toContain(`ana-laptop`);
    });

    it(`turns Passwords on, shows the recovery key once, and asks once to remember`, async () => {
        const { port, calls } = fakePort({ status: { kind: `not-set-up`, canSetUp: true, hello: true, computer: `rog` } });
        const el = mount(port);
        await waitFor(() => expect(el.textContent).toContain(`Your passwords stay on this computer`));
        expect(el.textContent).not.toMatch(/hardened|keyring|askpass|inbox/iu);

        await turnOn(el);
        await waitFor(() => expect(el.textContent).toContain(`ABCD-EFGH-IJKL-MNOP`));
        expect(calls.setUp).toEqual([{ hello: true, passphrase: PASSPHRASE }]);
        // Saving it says where it went: a download alone shows nothing in the desktop app. The test DOM's Blob is not the
        // runtime's, so the object URL is a stand-in.
        const made: unknown[] = [];
        const createObjectURL = URL.createObjectURL;
        URL.createObjectURL = (blob: Blob) => {
            made.push(blob);
            return `blob:recovery-key`;
        };
        try {
            button(el, `Save as file`).click();
            await waitFor(() => expect(el.querySelector(`[role="status"]`)?.textContent).toBe(`Saved to your Downloads folder as intentic-passwords-recovery-key.txt.`));
            expect(made).toHaveLength(1);
        } finally {
            URL.createObjectURL = createObjectURL;
        }
        // Continue waits for the reader to say the key is kept.
        expect(button(el, `Continue`).disabled).toBe(true);
        const kept = el.querySelector<HTMLInputElement>(`input[type="checkbox"]`);
        kept?.click();
        await nextTick();
        await waitFor(() => expect(button(el, `Continue`).disabled).toBe(false));
        button(el, `Continue`).click();

        await waitFor(() => expect(el.textContent).toContain(`Let Intentic remember the passwords you type`));
        expect(el.textContent).not.toContain(`ABCD-EFGH-IJKL-MNOP`);
        // Each source says in a word what Turn on does for it; one this computer cannot have says why.
        expect(el.textContent).toContain(`Will set up`);
        expect(el.textContent).toContain(`No phone is paired.`);
        button(el, `Turn on`).click();
        await waitFor(() => expect(el.textContent).toContain(`Bring your passwords along`));
        // Every source this computer can have, on together; only the one not yet in place is set up.
        expect(calls.remember).toEqual([{ browser: true, terminal: true }]);
        expect(calls.sources).toEqual([`browser`]);
        // What one still waits on is said where the person lands next.
        expect(el.textContent).toContain(`Terminal: Sign out and back in for your terminals to use it.`);

        button(el, `Done`).click();
        // The app itself: its title, and the list (empty here) where the first run was.
        await waitFor(() => expect(el.textContent).toContain(`No passwords yet.`));
    });

    it(`says Passwords was set up already, rather than showing an empty recovery key`, async () => {
        const { port } = fakePort({ status: { kind: `not-set-up`, canSetUp: true, hello: false, computer: `rog` }, alreadySetUp: true });
        const el = mount(port);
        await waitFor(() => expect(el.textContent).toContain(`Your passwords stay on this computer`));
        await turnOn(el);
        await waitFor(() => expect(el.textContent).toContain(`Passwords is already on this computer`));
        expect(el.textContent).not.toContain(`Your recovery key`);
        expect(el.querySelector(`code`)).toBeNull();
        button(el, `Continue`).click();
        await waitFor(() => expect(el.textContent).toContain(`No passwords yet.`));
    });

    it(`starts over for a lost recovery key, saying what is set aside, then turns on again`, async () => {
        const { port, calls } = fakePort({ status: { ...READY, locked: true }, items: [GITHUB], reset: true });
        // The confirm dialog measures itself; the test DOM has no ResizeObserver to do it with.
        const view = document.defaultView;
        if (view !== null && !(`ResizeObserver` in view)) {
            Object.defineProperty(view, `ResizeObserver`, {
                configurable: true,
                value: class {
                    observe(): void {}
                    unobserve(): void {}
                    disconnect(): void {}
                },
            });
        }
        const el = mount(port);
        await waitFor(() => expect(el.textContent).toContain(`Forgot your passphrase and lost your recovery key?`));
        button(el, `Forgot your passphrase and lost your recovery key?`).click();
        await waitFor(() => expect(document.body.textContent).toContain(`Start Passwords over on this computer?`));
        expect(document.body.textContent).toContain(`The 1 password in it is set aside on this computer, not deleted`);
        expect(calls.resets).toBe(0);
        button(document.body, `Start over`).click();
        await waitFor(() => expect(el.textContent).toContain(`Turn on Passwords`));
        expect(calls.resets).toBe(1);
    });

    // The passphrase typed, the keyring answering, then the status read again: Unlocking… is said until that read lands,
    // never Locked beside an idle Unlock in between (2026-12-10).
    it(`says it is unlocking until the unlocked vault has been read`, async () => {
        const { port } = fakePort({ status: { ...READY, locked: true } });
        let unlocked = false;
        let finishRead: (() => void) | undefined;
        let reading = false;
        const status: PasswordsPort[`status`] = async () => {
            if (!unlocked) {
                return { ...READY, locked: true };
            }
            reading = true;
            await new Promise<void>((resolve) => { finishRead = resolve; });
            return READY;
        };
        const el = mount({ ...port, status, unlock: async () => { unlocked = true; } });
        await waitFor(() => expect(el.textContent).toContain(`Names are shown while locked`));
        button(el, `Unlock`).click();
        await waitFor(() => expect(reading).toBe(true));
        expect(el.textContent).toContain(`Unlocking…`);
        expect(button(el, `Unlock`).disabled).toBe(true);
        finishRead?.();
        await waitFor(() => expect(el.textContent).toContain(`Unlocked`));
        expect(el.textContent).not.toContain(`Unlocking…`);
    });

    it(`offers no start-over where the port cannot, or while unlocked`, async () => {
        const locked = mount(fakePort({ status: { ...READY, locked: true } }).port);
        await waitFor(() => expect(locked.textContent).toContain(`Names are shown while locked`));
        expect(locked.textContent).not.toContain(`Forgot your passphrase and lost your recovery key?`);
        const open = mount(fakePort({ status: { ...READY, locked: false }, reset: true }).port);
        await waitFor(() => expect(open.textContent).toContain(`Lock`));
        expect(open.textContent).not.toContain(`Forgot your passphrase and lost your recovery key?`);
    });

    it(`says why it cannot be turned on where it cannot`, async () => {
        const { port } = fakePort({ status: { kind: `not-set-up`, canSetUp: false, why: `Passwords needs administrator approval once.`, hello: false, computer: `rog` } });
        const el = mount(port);
        await waitFor(() => expect(el.textContent).toContain(`Passwords needs administrator approval once.`));
        expect(button(el, `Turn on Passwords`).disabled).toBe(true);
    });

    it(`answers a request with the password that fits`, async () => {
        const { port, calls } = fakePort({ status: READY, items: [GITHUB], requests: [NEED] });
        const el = mount(port, { filter: `requests` });
        await waitFor(() => expect(el.textContent).toContain(`intentic-dev's agent wants to sign in to github.com as radarsu`));
        expect(el.textContent).toContain(`to push the release branch`);
        button(el, `While I'm here`).click();
        await waitFor(() => expect(calls.answers).toEqual([{ id: `need-1`, answer: `while-here`, options: { name: `GITHUB_COM` } }]));
        await waitFor(() => expect(el.textContent).toContain(`No agent is waiting for a password.`));
    });

    it(`offers to type it once when nothing fits, and sends the value with the yes`, async () => {
        const { port, calls } = fakePort({ status: READY, items: [], requests: [{ ...NEED, matches: [] }] });
        const el = mount(port, { filter: `requests` });
        await waitFor(() => expect(el.textContent).toContain(`No saved password fits`));
        expect(button(el, `Save & allow`).disabled).toBe(true);
        const field = el.querySelector<HTMLInputElement>(`input[type="password"]`);
        if (field === null) {
            throw new Error(`no field`);
        }
        field.value = `s3cret`;
        field.dispatchEvent(new Event(`input`));
        await waitFor(() => expect(button(el, `Save & allow`).disabled).toBe(false));
        button(el, `Save & allow`).click();
        await waitFor(() => expect(calls.answers).toEqual([{ id: `need-1`, answer: `once`, options: { value: `s3cret` } }]));
    });

    // No Edit to press first: each value is changed where the detail reads it, and only that value is written.
    it(`changes a password's values where they are read, one at a time`, async () => {
        const { port, calls } = fakePort({ status: READY, items: [GITHUB] });
        const el = mount(port, { item: `GITHUB_COM` });
        await waitFor(() => expect(el.textContent).toContain(`saved from Brave`));
        expect(el.textContent).not.toContain(`Edit`);
        const username = el.querySelector<HTMLInputElement>(`input[placeholder="No username"]`);
        if (username === null) {
            throw new Error(`no username field`);
        }
        expect(username.value).toBe(`radarsu`);
        username.value = `radar`;
        username.dispatchEvent(new Event(`input`));
        username.dispatchEvent(new FocusEvent(`blur`));
        await waitFor(() => expect(calls.edits).toEqual([{ name: `GITHUB_COM`, patch: { username: `radar` } }]));
        const remove = el.querySelector<HTMLButtonElement>(`[aria-label="Remove github.com"]`);
        if (remove === null) {
            throw new Error(`no remove on the place`);
        }
        remove.click();
        await waitFor(() => expect(calls.edits.at(-1)).toEqual({ name: `GITHUB_COM`, patch: { origins: [] } }));
    });

    it(`offers a keyring from before passphrases its update where the passphrase would be, then the passphrase`, async () => {
        const reached: string[] = [];
        const { port } = fakePort({ status: READY });
        let status: VaultStatus = {
            ...READY,
            unlock: [`passphrase`],
            keyringUpdate: {
                version: `1.368.0`,
                fix: {
                    label: `Update Passwords`,
                    steps: [{ id: `install`, label: `Install the protected service`, hint: `Windows is asking for an administrator's approval.` }],
                    run: async (onStep) => {
                        onStep?.(`install`);
                        reached.push(`install`);
                        status = { ...READY, unlock: [`passphrase`], masterPassword: false };
                    },
                },
            },
        };
        const el = mount({ ...port, status: async () => status, setMasterPassword: async () => undefined }, { filter: `settings` });
        await waitFor(() => expect(el.textContent).toContain(`version 1.368.0, from before passphrases`));
        expect(el.textContent).toContain(`A passphrase needs Passwords on this computer updated first.`);
        expect(el.textContent).not.toContain(`Set one so the recovery key stays a backup.`);
        button(el, `Update Passwords`).click();
        await waitFor(() => expect(button(el, `Set`).disabled).toBe(false));
        expect(reached).toEqual([`install`]);
        expect(el.textContent).not.toContain(`from before passphrases`);
        expect(el.textContent).toContain(`Set one so the recovery key stays a backup.`);
    });

    // (2026-12-05) A keyring behind the agent kept failing Windows Hello with a bug its next release fixed, and nothing
    // offered that release: the update sits above Hello, and Hello's refusal points at it.
    it(`offers a keyring behind the agent its update above Windows Hello, and points Hello's refusal at it`, async () => {
        const reached: string[] = [];
        const { port } = fakePort({ status: READY });
        let status: VaultStatus = {
            ...READY,
            unlock: [`passphrase`],
            masterPassword: true,
            helloAddable: true,
            keyringUpdate: {
                version: `1.436.0`,
                available: `1.438.1`,
                fix: {
                    label: `Update Passwords`,
                    run: async () => {
                        reached.push(`update`);
                        status = { ...READY, unlock: [`passphrase`], masterPassword: true, helloAddable: true };
                    },
                },
            },
        };
        const addHello = async (): Promise<void> => {
            throw new Error(`Windows Hello could not be turned on: Cannot find an overload for "ToArray" and the argument count: "1".`);
        };
        const el = mount({ ...port, status: async () => status, addHello });
        // The strip on the main page: its refusal points at the update, and at Settings, where it is.
        await waitFor(() => expect(el.textContent).toContain(`Windows Hello isn't turned on for Passwords`));
        button(el, `Turn on Windows Hello`).click();
        await waitFor(() => expect(el.textContent).toContain(`Update Passwords to 1.438.1 in Settings, then turn Windows Hello on again.`));
        button(el, `Open Settings`).click();
        await waitFor(() => expect(el.textContent).toContain(`Passwords 1.438.1 is ready`));
        expect(el.textContent).toContain(`This computer runs Passwords 1.436.0.`);
        // A passphrase is set: the pre-passphrase row stays away.
        expect(el.textContent).not.toContain(`from before passphrases`);
        // Settings' own Hello row, below the update: its refusal points just above.
        const settings = el.querySelector<HTMLElement>(`section[aria-label="Settings"]`);
        if (settings === null) {
            throw new Error(`no Settings section`);
        }
        button(settings, `Turn on Windows Hello`).click();
        await waitFor(() => expect(settings.textContent).toContain(`Update Passwords to 1.438.1 above, then turn Windows Hello on again.`));
        button(settings, `Update Passwords`).click();
        await waitFor(() => expect(el.querySelector(`[data-keyring-update]`)).toBeNull());
        expect(reached).toEqual([`update`]);
    });

    // Linux has no Windows Hello: polkit's check and the passphrase open it. Its words stay Linux's after the vault is on
    // and the status reads ready, where the recovery step once fell back to "Windows Hello is reset" (2026-12-04).
    it(`words a Linux computer's Passwords for Linux, through the first run and in Settings`, async () => {
        const linuxReady: VaultStatus = { ...READY, unlock: [`passphrase`], masterPassword: true, platform: `linux` };
        const { port } = fakePort({ status: { kind: `not-set-up`, canSetUp: true, hello: false, computer: `build-01`, platform: `linux` } });
        let reads = 0;
        const el = mount({
            ...port,
            status: async () => {
                reads += 1;
                return await port.status();
            },
            setUp: async (asked) => ({ ...(await port.setUp(asked)), hello: false }),
        });
        await waitFor(() => expect(el.textContent).toContain(`Your computer will ask once for permission`));
        expect(el.textContent).not.toContain(`Windows`);
        await turnOn(el);
        await waitFor(() => expect(el.textContent).toContain(`ABCD-EFGH-IJKL-MNOP`));
        // The vault is on: the next read says ready, and the first run carries on with its own words.
        const before = reads;
        window.dispatchEvent(new Event(`focus`));
        await waitFor(() => expect(reads).toBeGreaterThan(before));
        await nextTick();
        expect(el.textContent).toContain(`If you forget your passphrase or this computer is replaced, this key opens your passwords.`);
        expect(el.textContent).not.toContain(`Windows`);
        unmount?.();

        const settings = mount({ ...fakePort({ status: linuxReady }).port, setMasterPassword: async () => undefined }, { filter: `settings` });
        await waitFor(() => expect(settings.textContent).toContain(`Unlocking asks for your computer's password.`));
        expect(settings.textContent).toContain(`Typed to unlock when your computer's own check can't answer.`);
        expect(settings.textContent).toContain(`it opens your passwords if you forget your passphrase or this computer is replaced.`);
        expect(settings.textContent).not.toContain(`Windows`);
        button(settings, `New password`).click();
        await waitFor(() => expect(document.body.textContent).toContain(`github.com · remmina · ssh radar@build-01 · sudo`));
        expect(document.body.textContent).not.toContain(`.exe`);
    });

    it(`keeps Windows' words on Windows: Windows Hello and a program's .exe`, async () => {
        const el = mount(fakePort({ status: { ...READY, platform: `windows` } }).port, { filter: `settings` });
        await waitFor(() => expect(el.textContent).toContain(`Unlocking asks Windows Hello`));
        expect(el.textContent).toContain(`if you forget your passphrase, Windows Hello is reset, or this computer is replaced.`);
        button(el, `New password`).click();
        await waitFor(() => expect(document.body.textContent).toContain(`github.com · FortiClient.exe · ssh radar@build-01 · sudo`));
    });

    it(`lists a password with where it came from, and opens it`, async () => {
        const { port } = fakePort({ status: READY, items: [GITHUB] });
        const el = mount(port, { item: `GITHUB_COM` });
        await waitFor(() => expect(el.textContent).toContain(`radarsu · saved from Brave`));
        expect(el.textContent).toContain(`{{secret:GITHUB_COM}}`);
        expect(el.querySelector(`[role="option"][aria-selected="true"]`)?.textContent).toContain(`github.com`);
        button(el, `Show`).click();
        await waitFor(() => expect(el.textContent).toContain(`hunter2`));
    });

    // (2026-12-21) The browsers here, counted without reading a password: Attention offers what one holds that Passwords
    // lacks, until hidden, and again once it holds more; the first run leads its import with what it found.
    const BRAVE_STORE: PasswordStore = { kind: `chromium`, id: `Brave/Default`, browser: `Brave`, profile: `Ada`, default: true, logins: 89, missing: 89, exportPage: `brave://password-manager/settings`, exportSteps: `download-file` };
    const HIDDEN_KEY = `intentic.passwords.bringInHidden`;

    it(`offers a browser's passwords from Attention, and once hidden only when it holds more`, async () => {
        localStorage.removeItem(HIDDEN_KEY);
        const el = mount(fakePort({ status: READY, items: [GITHUB], stores: [BRAVE_STORE] }).port);
        await waitFor(() => expect(button(el, `Bring in your passwords`).disabled).toBe(false));
        button(el, `Bring in your passwords`).click();
        await waitFor(() => expect(el.textContent).toContain(`Found 89 passwords in Brave`));
        expect(button(el, `Bring in 89 passwords from Brave`).disabled).toBe(false);
        button(el, `Hide`).click();
        await waitFor(() => expect(el.textContent).not.toContain(`Bring in your passwords`));
        expect(JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? `{}`)).toEqual({ "Brave/Default": 89 });
        unmount?.();

        const again = mount(fakePort({ status: READY, items: [GITHUB], stores: [BRAVE_STORE] }).port);
        await waitFor(() => expect(again.textContent).toContain(`github.com`));
        expect(again.textContent).not.toContain(`Bring in your passwords`);
        unmount?.();

        // Six more saved in Brave since: the offer is back.
        const more = mount(fakePort({ status: READY, items: [GITHUB], stores: [{ ...BRAVE_STORE, logins: 95, missing: 95 }] }).port);
        await waitFor(() => expect(more.textContent).toContain(`Bring in your passwords`));
        localStorage.removeItem(HIDDEN_KEY);
    });

    it(`leads the first run's import with what it found, and says each browser's extension on the way`, async () => {
        const { port } = fakePort({ status: { kind: `not-set-up`, canSetUp: true, hello: false, computer: `rog` }, stores: [BRAVE_STORE] });
        const el = mount(port);
        await waitFor(() => expect(el.textContent).toContain(`Your passwords stay on this computer`));
        await turnOn(el);
        await waitFor(() => expect(el.textContent).toContain(`ABCD-EFGH-IJKL-MNOP`));
        el.querySelector<HTMLInputElement>(`input[type="checkbox"]`)?.click();
        await waitFor(() => expect(button(el, `Continue`).disabled).toBe(false));
        button(el, `Continue`).click();
        await waitFor(() => expect(el.textContent).toContain(`Let Intentic remember the passwords you type`));
        expect(el.textContent).toContain(`Brave: the Intentic extension hasn't connected yet`);
        button(el, `Turn on`).click();
        await waitFor(() => expect(el.textContent).toContain(`Found 89 passwords in Brave`));
        expect(el.textContent).not.toContain(`Bring your passwords along`);
        expect(button(el, `Bring in 89 passwords from Brave`).disabled).toBe(false);
    });

    it(`says in Settings what the extension does in each browser found`, async () => {
        const browserSource: Partial<SourceStatus> = {
            on: true,
            ready: true,
            detail: `Brave, Chrome, Edge`,
            browsers: [
                { name: `Brave`, extension: `capturing`, version: `1.380.0`, seenAt: 1 },
                { name: `Edge`, extension: `needs-permission`, seenAt: 1 },
            ],
        };
        const el = mount(fakePort({ status: READY, browserSource }).port, { filter: `settings` });
        await waitFor(() => expect(el.textContent).toContain(`Saving sign-ins in Brave`));
        expect(el.textContent).toContain(`Chrome: the Intentic extension hasn't connected yet`);
        expect(el.textContent).toContain(`Edge: open the Intentic extension and press Turn on saving`);
        expect(el.textContent).not.toContain(`Brave, Chrome, Edge`);
    });

    it(`unlocks for the auto-lock's minutes unless Passwords stays unlocked for days, and says what Lock costs`, async () => {
        for (const [keepUnlockedDays, asked] of [[undefined, 15], [0, 15], [30, undefined]] as const) {
            const { port, calls } = fakePort({ status: { ...READY, locked: true }, settings: keepUnlockedDays === undefined ? {} : { keepUnlockedDays } });
            const el = mount(port);
            await waitFor(() => expect(el.textContent).toContain(`Names are shown while locked`));
            button(el, `Unlock`).click();
            await waitFor(() => expect(calls.unlocks).toEqual([asked]));
            unmount?.();
        }
        const open = mount(fakePort({ status: READY }).port);
        await waitFor(() => expect(button(open, `Lock`).title).toBe(`The next unlock asks for Windows Hello.`));
    });

    it(`offers how long an unlock lasts and when to ask again where the keyring keeps them, and no sleep switch`, async () => {
        const { port, calls } = fakePort({ status: READY, settings: { keepUnlockedDays: 30, askAgainMinutes: 10 } });
        const el = mount(port, { filter: `settings` });
        await waitFor(() => expect(el.querySelector(`[data-setting="keep-unlocked"]`)).not.toBeNull());
        const keep = el.querySelector<HTMLSelectElement>(`[data-setting="keep-unlocked"] select`);
        expect([...(keep?.options ?? [])].map((option) => option.textContent)).toEqual([`1 day`, `7 days`, `30 days`, `Until I lock it`, `Lock after…`]);
        expect(keep?.value).toBe(`30`);
        const ask = el.querySelector<HTMLSelectElement>(`[data-setting="ask-again"] select`);
        expect([...(ask?.options ?? [])].map((option) => option.textContent)).toEqual([`Every time`, `After 5 minutes`, `After 10 minutes`, `After 30 minutes`]);
        expect(ask?.value).toBe(`10`);
        // Staying unlocked for days, the auto-lock's minutes have nothing to do.
        expect(el.textContent).not.toContain(`Lock after15`);
        expect(el.textContent).not.toMatch(/sleep/iu);

        if (keep !== null) {
            keep.value = `0`;
            keep.dispatchEvent(new Event(`change`));
        }
        await waitFor(() => expect(calls.patches).toContainEqual({ keepUnlockedDays: 0 }));
        await waitFor(() => expect(el.querySelectorAll(`select`).length).toBe(3));
        unmount?.();

        // A keyring from before them offers neither.
        const old = mount(fakePort({ status: READY }).port, { filter: `settings` });
        await waitFor(() => expect(old.textContent).toContain(`Lock after`));
        expect(old.querySelector(`[data-setting="keep-unlocked"]`)).toBeNull();
        expect(old.querySelector(`[data-setting="ask-again"]`)).toBeNull();
    });
});
