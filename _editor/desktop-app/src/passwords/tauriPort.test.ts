import "@intentic/testing/dom";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { KeyringEntry, KeyringStatus } from "./keyringCommands";
import type { PasswordStore } from "@intentic/ext-passwords/app";
import { itemOf, tauriPasswordsPort, vaultOf } from "./tauriPort";

// The Passwords app's port on this computer, against Tauri's own IPC mock standing in for keyring.rs: the machine's
// status read as the app's (no agent, an old one, not set up, ready), an entry's rules read as places and its shares as
// access by sandbox name, and every app verb sent as one command whose input is the call's argument, never its words.

const KEYS = { seal: `A`.repeat(43), inbox: `B`.repeat(43) };
const SHOP = `https://shop-574ea8038415.intentic.app`;
const STATE = { version: `1.436.0`, locked: true, unlock: [`passphrase` as const], keys: KEYS, pendingInbox: 0, masterPassword: true };
const BARE: KeyringStatus = { installed: true, running: true, setUp: false, askpass: { installed: true } };
const READY: KeyringStatus = { ...BARE, setUp: true, state: STATE };
const SETTINGS = { remember: { browser: false, terminal: false, apps: false, phone: false, sandbox: false }, neverSave: [], autoLockMinutes: 15, lockOnSleep: true, rememberAskedAt: 1 };
const SUPPORT = { canSetUp: true, hello: true, platform: `windows` as const };

// "Turn on" only where nothing is set up: a silent helper is started and a silent service repaired, whose own yes cannot
// be asked. An older keyring says nothing of what it lacks, so nothing of it is offered.
it.each([
    [`no agent`, undefined, { kind: `unavailable` }],
    [`an agent too old to set one up`, BARE, { kind: `unavailable`, reason: `desktop.passwords.oldAgent` }],
    [`a computer that cannot keep a vault`, { ...BARE, support: { canSetUp: false, why: `No.`, hello: false, platform: `linux` } }, { kind: `unavailable`, reason: `No.` }],
    [`not set up`, { ...BARE, support: SUPPORT }, { kind: `not-set-up`, hello: true }],
    [`a silent helper`, { ...BARE, running: false, serviceInstalled: true, support: SUPPORT }, { kind: `unavailable`, fix: { label: `desktop.passwords.start` } }],
    [`a silent service`, { ...BARE, serviceDown: true, support: SUPPORT }, { kind: `unavailable`, fix: { steps: [{ id: `download` }, { id: `install` }, { id: `start` }] } }],
    [`ready`, READY, { kind: `ready`, locked: true, helloAddable: false, recentlyDeleted: undefined, keyringUpdate: undefined }],
] satisfies [string, KeyringStatus | undefined, object][])(`reads %s`, (_, status, read) => {
    expect(vaultOf(status, `rog`, true)).toMatchObject(read);
});

// Passwords there is a part of the system: it came with it, remembers from the first day, and moves when the system does.
it(`reads Intentic OS as ready in its posture, with nothing to ask and no update to offer`, () => {
    const status: KeyringStatus = { ...READY, state: { ...STATE, version: `1.436.0`, locked: false, masterPassword: false, posture: `comfort` }, support: { canSetUp: true, hello: false, platform: `linux`, builtIn: true } };
    expect(vaultOf(status, `jurek`, false, `1.438.1`)).toMatchObject({ kind: `ready`, platform: `intentic-os`, posture: `comfort`, rememberAsked: true, keyringUpdate: undefined });
});

// (2026-12-05) rog's keyring stayed on 1.436.0 under a 1.438.1 agent, failing Windows Hello with a bug 1.437.0 fixed,
// and was offered nothing. Nothing to compare with (no agent version, a build from source) offers nothing.
it.each([
    [`1.436.0`, `1.438.1`, true, { version: `1.436.0`, available: `1.438.1` }],
    [`1.436.0`, `1.436.0`, true, undefined],
    [`1.436.0`, undefined, true, undefined],
    [`1.436.0`, `0.0.0`, true, undefined],
    [`0.0.0`, `1.438.1`, true, undefined],
    [`1.436.0`, undefined, undefined, { version: `1.436.0`, available: undefined }],
])(`offers a keyring at %s its update under an agent at %s, which knows a master password: %s`, (version, agent, masterPassword, offered) => {
    const read = vaultOf({ ...READY, state: { ...STATE, version, masterPassword } }, `rog`, true, agent);
    expect(read.kind === `ready` ? read.keyringUpdate : read).toEqual(offered === undefined ? undefined : expect.objectContaining(offered));
});

it(`names the places an entry works, its kind, and each sandbox that may use it`, () => {
    const entry: KeyringEntry = {
        name: `GIT_GITHUB_COM`,
        kind: `password`,
        programs: [],
        packages: [],
        hosts: [`github.com`],
        anyField: false,
        askpass: [`git:https://github.com`],
        source: `keyring`,
        shares: [{ sandbox: `574ea8038415`, machine: `rog`, mode: `while-here`, sharedAt: 5 }],
        createdAt: 1,
        updatedAt: 2,
        fresh: true,
    };
    const shop = { url: SHOP, label: `shop` };
    expect(itemOf(entry, () => shop)).toMatchObject({
        origins: [{ kind: `git`, url: `https://github.com` }],
        category: `terminal`,
        fresh: true,
        access: [{ sandbox: shop, level: `while-here`, since: 5 }],
    });
});

describe(`tauriPasswordsPort`, () => {
    let calls: { command: string; args: Record<string, unknown> }[] = [];
    beforeEach(() => {
        calls = [];
        mockIPC((command, args) => {
            // SAFETY: every command here is invoked with a plain object of arguments, or none.
            calls.push({ command, args: (args ?? {}) as Record<string, unknown> });
            if (command === `machine_report`) {
                return JSON.stringify({ device: { links: [{ sandboxUrl: SHOP, id: `574ea8038415` }] }, sync: { hostname: `rog` } });
            }
            return JSON.stringify({ ok: true, outcome: `saved`, name: `GITHUB_COM`, saved: 1, updated: 0, unchanged: 0, skipped: 0 });
        });
    });
    afterEach(() => clearMocks());

    it(`detects the separately outdated keyring before loading, and updates only at the person's word`, async () => {
        let outdated = true;
        mockIPC((command, args) => {
            // SAFETY: these commands send a plain argument object, or no arguments, through Tauri IPC.
            calls.push({ command, args: (args ?? {}) as Record<string, unknown> });
            if (command === `keyring_status`) {
                return JSON.stringify({ ok: true, ...READY });
            }
            if (command === `keyring_upgrade`) {
                outdated = false;
                return JSON.stringify({ ok: true, upgraded: true, from: `1.436.0`, to: `1.345.0` });
            }
            if (command === `keyring_app`) {
                return JSON.stringify(outdated
                    ? { ok: false, code: `bad-grant`, refusal: `That is not a request this keyring reads: is the caller a different version?` }
                    : { ok: true, settings: SETTINGS });
            }
            return JSON.stringify({ device: { links: [] }, sync: { hostname: `rog` } });
        });
        const port = tauriPasswordsPort();
        const status = await port.status();
        expect(status.kind).toBe(`unavailable`);
        if (status.kind !== `unavailable`) {
            throw new Error(`An old keyring must offer its update before loading the app.`);
        }
        expect(calls.map((call) => call.command)).toEqual([`machine_report`, `keyring_status`, `keyring_app`]);
        expect(calls[2]?.args).toEqual({ op: `settings`, input: {} });
        await status.fix?.run();
        expect(calls[3]?.command).toBe(`keyring_upgrade`);
        expect(await port.status()).toMatchObject({ kind: `ready`, locked: true, rememberAsked: true });
    });

    it(`keeps an ordinary refusal and an update refusal in the keyring's own words`, async () => {
        mockIPC((command) => {
            if (command === `keyring_status`) {
                return JSON.stringify({ ok: true, ...READY });
            }
            if (command === `machine_report`) {
                return JSON.stringify({ device: { links: [] }, sync: { hostname: `rog` } });
            }
            return JSON.stringify({ ok: false, code: `busy`, refusal: `Another prompt is open on this computer.` });
        });
        const port = tauriPasswordsPort();
        await expect(port.status()).rejects.toMatchObject({ code: `busy`, message: `Another prompt is open on this computer.` });
        mockIPC((command) => {
            if (command === `keyring_status`) {
                return JSON.stringify({ ok: true, ...READY });
            }
            return JSON.stringify(command === `keyring_upgrade`
                ? { ok: false, code: `declined`, refusal: `You declined the keyring update.` }
                : { ok: false, code: `bad-grant`, refusal: `Unknown request.` });
        });
        const status = await port.status();
        if (status.kind !== `unavailable` || status.fix === undefined) {
            throw new Error(`The old keyring must offer an update.`);
        }
        await expect(status.fix.run()).rejects.toMatchObject({ code: `declined`, message: `You declined the keyring update.` });
    });

    it(`sends a manual add, an answer and an import as the input of one command`, async () => {
        const port = tauriPasswordsPort();
        expect(await port.add({ title: `github.com`, value: `hunter2`, kind: `password`, origins: [{ kind: `site`, host: `github.com` }] })).toEqual({ name: `GITHUB_COM` });
        await port.answer(`need-1`, `once`, { value: `typed-once` });
        await port.importRows([{ origin: { kind: `site`, host: `a.example` }, value: `x` }], `Chrome, Edge or Brave`);
        const app = calls.filter((call) => call.command === `keyring_app`);
        expect(app.map((call) => call.args[`op`])).toEqual([`save`, `answer-need`, `import`]);
        expect(app[0]?.args[`input`]).toMatchObject({ title: `github.com`, value: `hunter2` });
        expect(app[1]?.args[`input`]).toEqual({ id: `need-1`, answer: `once`, value: `typed-once` });
    });

    it(`lists Firefox's profiles, asks for a primary password in the app's words, and offers none from an older agent`, async () => {
        const profile = { name: `default-release`, path: `/home/ann/snap/firefox/common/.mozilla/firefox/abcd.default-release`, default: true, install: `snap`, logins: 42, primaryPassword: true };
        mockIPC((command, args) => {
            // SAFETY: keyring_app is invoked with its op and input, as keyringCommands.ts sends them.
            const { op, input } = args as { op: string; input: Record<string, unknown> };
            if (command !== `keyring_app`) {
                return JSON.stringify({ device: { links: [] }, sync: { hostname: `rog` } });
            }
            calls.push({ command: op, args: input });
            if (op === `firefox-profiles`) {
                return JSON.stringify({ ok: true, profiles: [profile] });
            }
            return input[`primaryPassword`] === `right`
                ? JSON.stringify({ ok: true, saved: 40, updated: 1, unchanged: 0, skipped: 1 })
                : JSON.stringify({ ok: false, code: `primary-password`, refusal: `This Firefox profile is locked with a primary password.` });
        });
        const port = tauriPasswordsPort();
        expect(await port.firefoxProfiles?.()).toEqual([{ id: profile.path, name: `default-release`, default: true, logins: 42, primaryPassword: true }]);
        expect(await port.importFirefox?.(profile.path)).toEqual({ primaryPassword: `needed` });
        expect(await port.importFirefox?.(profile.path, `wrong`)).toEqual({ primaryPassword: `wrong` });
        expect(await port.importFirefox?.(profile.path, `right`)).toMatchObject({ saved: 40, updated: 1, skipped: 1 });
        expect(calls.map((call) => [call.command, call.args])).toEqual([
            [`firefox-profiles`, {}],
            [`import-firefox`, { profile: profile.path }],
            [`import-firefox`, { profile: profile.path, primaryPassword: `wrong` }],
            [`import-firefox`, { profile: profile.path, primaryPassword: `right` }],
        ]);
        mockIPC(() => `error: no such command`);
        expect(await port.firefoxProfiles?.()).toEqual([]);
    });

    it(`brings a browser's export in: opens its profile, looks in Downloads until the file is there, and says what became of it`, async () => {
        const brave: PasswordStore = { kind: `chromium`, id: `Brave/Default`, browser: `Brave`, profile: `Ada`, default: true, logins: 89, missing: 89, exportPage: `brave://password-manager/settings`, exportSteps: `download-file` };
        let looks = 0;
        mockIPC((command, args) => {
            // SAFETY: keyring_app is invoked with its op and input, as keyringCommands.ts sends them.
            const { op, input } = args as { op: string; input: Record<string, unknown> };
            calls.push({ command: op, args: input });
            switch (op) {
                case `stores`:
                    return JSON.stringify({ ok: true, stores: [brave] });
                case `open-export`:
                    return JSON.stringify({ ok: true, since: 1_000, opened: true, page: brave.exportPage, folders: [`C:\\Users\\ada\\Downloads`] });
                case `find-export`:
                    looks += 1;
                    return JSON.stringify(looks < 3 ? { ok: true } : { ok: true, file: `C:\\Users\\ada\\Downloads\\Brave Passwords.csv` });
                default:
                    return JSON.stringify({ ok: true, file: `C:\\Users\\ada\\Downloads\\Brave Passwords.csv`, deleted: true, saved: 80, updated: 2, unchanged: 0, skipped: 7 });
            }
        });
        const port = tauriPasswordsPort();
        expect(await port.stores?.()).toEqual([brave]);
        const heard: string[] = [];
        const brought = await port.bringIn?.(`Brave/Default`, {
            signal: new AbortController().signal,
            onOpened: (opened) => heard.push(`opened ${String(opened.opened)} ${opened.folders.join(`,`)}`),
            onFound: (file) => heard.push(`found ${file}`),
        });
        expect(brought).toEqual({ file: `C:\\Users\\ada\\Downloads\\Brave Passwords.csv`, deleted: true, deleteFailed: undefined, refused: undefined, result: { saved: 80, updated: 2, unchanged: 0, skipped: 7 } });
        expect(heard).toEqual([`opened true C:\\Users\\ada\\Downloads`, `found C:\\Users\\ada\\Downloads\\Brave Passwords.csv`]);
        // Every look and the import are asked by the store and the moment the browser was opened, never by a path.
        expect(calls.map((call) => [call.command, call.args])).toEqual([
            [`stores`, {}],
            [`open-export`, { store: `Brave/Default` }],
            [`find-export`, { store: `Brave/Default`, since: 1_000, waitSeconds: 10 }],
            [`find-export`, { store: `Brave/Default`, since: 1_000, waitSeconds: 10 }],
            [`find-export`, { store: `Brave/Default`, since: 1_000, waitSeconds: 10 }],
            [`import-export`, { store: `Brave/Default`, since: 1_000 }],
        ]);
    });

    it(`stops looking the moment it is cancelled, and imports nothing`, async () => {
        const ops: unknown[] = [];
        const cancel = new AbortController();
        const look = Promise.withResolvers<string>();
        mockIPC((_, args) => {
            const { op } = { op: undefined, ...args };
            ops.push(op);
            if (op !== `find-export`) {
                return JSON.stringify({ ok: true, since: 1, opened: false, page: `chrome://password-manager/settings`, folders: [] });
            }
            cancel.abort(new Error(`cancelled`));
            return look.promise;
        });
        await expect(tauriPasswordsPort().bringIn?.(`Chrome/Default`, { signal: cancel.signal })).rejects.toThrow(`cancelled`);
        // The look under way ends on its own and finds the file, which is left where it is.
        look.resolve(JSON.stringify({ ok: true, file: `Chrome Passwords.csv` }));
        await new Promise((resolve) => setTimeout(resolve));
        expect(ops).toEqual([`open-export`, `find-export`]);
        // An agent from before browsers were counted offers none.
        mockIPC(() => `error: no such command`);
        expect(await tauriPasswordsPort().stores?.()).toEqual([]);
    });

    it(`gives access by sharing, and takes it away by unsharing`, async () => {
        const port = tauriPasswordsPort();
        await port.setAccess(`GITHUB_COM`, SHOP, `always`);
        await port.setAccess(`GITHUB_COM`, SHOP, `off`);
        expect(calls.map((call) => [call.command, call.args[`mode`]])).toEqual([
            [`keyring_share`, `copy`],
            [`keyring_unshare`, undefined],
        ]);
    });
});
