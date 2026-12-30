import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import type { KeyringNeedAnswer } from "@intentic/sandbox-contract/schemas/keyring";
import type { PasswordItem, PasswordPatch, PasswordRequest, PasswordsPort, PasswordsSettings, PasswordsSettingsPatch, VaultStatus } from "./port.js";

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
}

const fakePort = (options: FakeOptions) => {
    const calls: Calls = { setUp: [], resets: 0, remember: [], sources: [], answers: [], edits: [], saved: [], unlocks: [], patches: [] };
    let status = options.status;
    let requests = options.requests ?? [];
    let settings: PasswordsSettings = { remember: { browser: true, terminal: true, apps: false, phone: false, sandbox: false }, neverSave: [], autoLockMinutes: 15, lockOnSleep: true, ...options.settings };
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
                      status = { kind: `not-set-up`, hello: true, computer: `rog` };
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
            { source: `browser`, on: false, ready: false, available: true, detail: `Brave`, asks: `Brave will ask once` },
            // Set up on a Linux desktop signed in before it: its terminals have it from the next sign-in.
            { source: `terminal`, on: false, ready: true, available: true, pending: `Sign out and back in for your terminals to use it.` },
            { source: `phone`, on: false, ready: false, available: false, why: `No phone is paired.` },
        ],
        setUpSource: async (source) => {
            calls.sources.push(source);
        },
        importRows: async () => ({ saved: 0, updated: 0, unchanged: 0, skipped: 0 }),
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
    it(`says an update's refusal and lets the person retry, then loads the passwords once it succeeds`, async () => {
        const { port } = fakePort({ status: READY });
        let updated = false;
        let runs = 0;
        const status: PasswordsPort[`status`] = async () =>
            updated
                ? READY
                : {
                      kind: `unavailable`,
                      reason: `Passwords needs an update on this computer.`,
                      fix: {
                          label: `Update Passwords`,
                          run: async () => {
                              runs += 1;
                              if (runs === 1) {
                                  throw new Error(`You declined the keyring update.`);
                              }
                              updated = true;
                          },
                      },
                  };
        const el = mount({ ...port, status });
        await waitFor(() => expect(el.textContent).toContain(`Passwords needs an update on this computer.`));
        button(el, `Update Passwords`).click();
        await waitFor(() => expect(el.querySelector(`[role="alert"]`)?.textContent).toBe(`You declined the keyring update.`));
        button(el, `Try again`).click();
        await waitFor(() => expect(el.textContent).toContain(`No passwords yet.`));
    });

    // A webview download takes the umask, which left the key readable by every account on Linux (2026-12-04).
    it(`saves the recovery key's file through the host, which keeps it to this person, rather than downloading it`, async () => {
        const { port, calls } = fakePort({ status: { kind: `not-set-up`, hello: false, computer: `ana-laptop` }, savesFiles: true });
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
        const { port, calls } = fakePort({ status: { kind: `not-set-up`, hello: true, computer: `rog` } });
        const el = mount(port);
        await waitFor(() => expect(el.textContent).toContain(`Your passwords stay on this computer`));

        await turnOn(el);
        await waitFor(() => expect(el.textContent).toContain(`ABCD-EFGH-IJKL-MNOP`));
        expect(calls.setUp).toEqual([{ hello: true, passphrase: PASSPHRASE }]);
        // Continue waits for the reader to say the key is kept.
        expect(button(el, `Continue`).disabled).toBe(true);
        const kept = el.querySelector<HTMLInputElement>(`input[type="checkbox"]`);
        kept?.click();
        await nextTick();
        await waitFor(() => expect(button(el, `Continue`).disabled).toBe(false));
        button(el, `Continue`).click();

        await waitFor(() => expect(el.textContent).toContain(`Let Intentic remember the passwords you type`));
        expect(el.textContent).not.toContain(`ABCD-EFGH-IJKL-MNOP`);
        button(el, `Turn on`).click();
        await waitFor(() => expect(el.textContent).toContain(`Bring your passwords along`));
        // Every source this computer can have, on together; only the one not yet in place is set up.
        expect(calls.remember).toEqual([{ browser: true, terminal: true }]);
        expect(calls.sources).toEqual([`browser`]);

        button(el, `Done`).click();
        // The app itself: its title, and the list (empty here) where the first run was.
        await waitFor(() => expect(el.textContent).toContain(`No passwords yet.`));
    });

    it(`says Passwords was set up already, rather than showing an empty recovery key`, async () => {
        const { port } = fakePort({ status: { kind: `not-set-up`, hello: false, computer: `rog` }, alreadySetUp: true });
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
        await waitFor(() => expect(el.textContent).toContain(`Saved from Brave`));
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
        button(el, `Update Passwords`).click();
        await waitFor(() => expect(button(el, `Set`).disabled).toBe(false));
        expect(reached).toEqual([`install`]);
    });

    it(`unlocks for the auto-lock's minutes unless Passwords stays unlocked for days`, async () => {
        for (const [keepUnlockedDays, asked] of [[undefined, 15], [0, 15], [30, undefined]] as const) {
            const { port, calls } = fakePort({ status: { ...READY, locked: true }, settings: keepUnlockedDays === undefined ? {} : { keepUnlockedDays } });
            const el = mount(port);
            await waitFor(() => expect(el.textContent).toContain(`Names are shown while locked`));
            button(el, `Unlock`).click();
            await waitFor(() => expect(calls.unlocks).toEqual([asked]));
            unmount?.();
        }
    });

    it(`sets how long an unlock lasts where the keyring keeps it, and offers nothing to a keyring from before it`, async () => {
        const { port, calls } = fakePort({ status: READY, settings: { keepUnlockedDays: 30, askAgainMinutes: 10 } });
        const el = mount(port, { filter: `settings` });
        await waitFor(() => expect(el.querySelector(`[data-setting="keep-unlocked"]`)).not.toBeNull());
        const keep = el.querySelector<HTMLSelectElement>(`[data-setting="keep-unlocked"] select`);
        expect(keep?.value).toBe(`30`);
        if (keep !== null) {
            keep.value = `0`;
            keep.dispatchEvent(new Event(`change`));
        }
        await waitFor(() => expect(calls.patches).toContainEqual({ keepUnlockedDays: 0 }));
        unmount?.();

        const old = mount(fakePort({ status: READY }).port, { filter: `settings` });
        await waitFor(() => expect(old.textContent).toContain(`Lock after`));
        expect(old.querySelector(`[data-setting="keep-unlocked"]`)).toBeNull();
        expect(old.querySelector(`[data-setting="ask-again"]`)).toBeNull();
    });

    it(`never shows a value under another password's name when the yes arrives after the reader moved on`, async () => {
        // The DOM stand-in has none of its own.
        Element.prototype.scrollIntoView = () => undefined;
        const { port } = fakePort({ status: READY, items: [GITHUB, { ...GITHUB, name: `GITLAB_COM`, title: `gitlab.com` }] });
        const yes = Promise.withResolvers<{ value: string }>();
        const el = mount({ ...port, reveal: () => yes.promise }, { item: `GITHUB_COM` });
        await waitFor(() => button(el, `Show`));
        button(el, `Show`).click();
        el.querySelector<HTMLElement>(`[data-name="GITLAB_COM"]`)?.click();
        await waitFor(() => expect(el.querySelector(`[data-name="GITLAB_COM"][aria-selected="true"]`)).not.toBeNull());
        yes.resolve({ value: `hunter2` });
        await waitFor(() => expect(button(el, `Show`).disabled).toBe(false));
        expect(el.textContent).not.toContain(`hunter2`);
    });

    describe(`on Intentic OS`, () => {
        const COMFORT: VaultStatus = { ...READY, unlockedUntil: undefined, unlock: [`passphrase`], platform: `intentic-os`, posture: `comfort`, masterPassword: false };
        const OS_SETTINGS = { posture: `comfort`, keepUnlockedDays: 0, askAgainMinutes: 10 } as const;

        it(`shows nothing of a lock in Comfort, and one switch for whether agents get a password`, async () => {
            const { port, calls } = fakePort({ status: COMFORT, items: [GITHUB], settings: OS_SETTINGS });
            const el = mount(port, { item: `GITHUB_COM` });
            await waitFor(() => expect(el.textContent).toContain(`Agents can use it`));
            expect(el.textContent).not.toMatch(/Unlocked|\bLock\b|While I'm here|Not only password fields/u);
            el.querySelector<HTMLInputElement>(`[data-agents-use] input`)?.click();
            await waitFor(() => expect(calls.edits).toEqual([{ name: `GITHUB_COM`, patch: { ownerOnly: true } }]));
        });

        it(`takes one yes for good in Comfort, for a password that fits and for one typed`, async () => {
            for (const [request, press, options] of [[NEED, `Allow`, { name: `GITHUB_COM` }], [{ ...NEED, matches: [] }, `Save & allow`, { value: `s3cret` }]] as const) {
                const { port, calls } = fakePort({ status: COMFORT, items: [GITHUB], requests: [request] });
                const el = mount(port, { filter: `requests` });
                await waitFor(() => button(el, press));
                expect(el.textContent).not.toContain(`Allow once`);
                const field = el.querySelector<HTMLInputElement>(`input[type="password"]`);
                if (field !== null) {
                    field.value = `s3cret`;
                    field.dispatchEvent(new Event(`input`));
                }
                await waitFor(() => expect(button(el, press).disabled).toBe(false));
                button(el, press).click();
                await waitFor(() => expect(calls.answers).toEqual([{ id: `need-1`, answer: `always`, options }]));
                unmount?.();
            }
        });

        it(`turns Secure on with a passphrase, set before anything asks for it`, async () => {
            const { port, calls } = fakePort({ status: COMFORT, settings: OS_SETTINGS });
            const set: string[] = [];
            const el = mount({ ...port, setMasterPassword: async (passphrase) => void set.push(passphrase) }, { filter: `settings` });
            await waitFor(() => expect(el.querySelector(`[data-setting="posture"]`)?.textContent).toContain(`Never.`));
            expect(el.textContent).not.toMatch(/Unlock & lock|Recovery key/u);
            button(el, `Secure`).click();
            await waitFor(() => expect(el.querySelectorAll(`[data-setting="posture"] input[type="password"]`)).toHaveLength(2));
            expect(calls.patches).toEqual([]);
            for (const field of el.querySelectorAll<HTMLInputElement>(`[data-setting="posture"] input[type="password"]`)) {
                field.value = PASSPHRASE;
                field.dispatchEvent(new Event(`input`));
            }
            await waitFor(() => expect(button(el, `Turn on Secure`).disabled).toBe(false));
            button(el, `Turn on Secure`).click();
            await waitFor(() => expect([set, calls.patches]).toEqual([[PASSPHRASE], [{ posture: `secure` }]]));
        });

        it(`goes straight back to Secure where a passphrase is set, and offers no starting over while locked`, async () => {
            const { port, calls } = fakePort({ status: { ...COMFORT, masterPassword: true }, settings: OS_SETTINGS });
            const el = mount({ ...port, setMasterPassword: async () => undefined }, { filter: `settings` });
            await waitFor(() => button(el, `Secure`));
            button(el, `Secure`).click();
            await waitFor(() => expect(calls.patches).toEqual([{ posture: `secure` }]));
            unmount?.();

            const locked = mount(fakePort({ status: { ...COMFORT, posture: `secure`, masterPassword: true, locked: true }, reset: true }).port);
            await waitFor(() => expect(locked.textContent).toContain(`Names are shown while locked`));
            expect(locked.textContent).not.toContain(`lost your recovery key`);
        });
    });
});
