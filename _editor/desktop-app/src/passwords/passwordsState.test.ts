import "@intentic/testing/dom";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import type { KeyringStatus } from "./keyringCommands";
import type { Presence } from "./tauriEvents";

// Whether Passwords has a tile on this computer's rail, and whether This device offers its setup: no tile and the offer
// while the vault is not set up, the tile and no offer once it is. And how often the tile's counts are read: not at all
// while nobody can see the window.

const { registerDesktopCatalog } = await import("../i18n");
await registerDesktopCatalog();
const { badgeEvery, followPasswords, passwordsInRail, passwordsOffered, passwordsPort } = await import("./passwordsState");

const KEYS = { seal: `A`.repeat(43), inbox: `B`.repeat(43) };
const NOT_SET_UP: KeyringStatus = {
    installed: true,
    running: true,
    setUp: false,
    askpass: { installed: false },
    support: { canSetUp: true, hello: false, platform: `linux` },
};
const READY: KeyringStatus = {
    installed: true,
    running: true,
    setUp: true,
    askpass: { installed: true },
    state: { version: `1`, locked: false, unlock: [`passphrase`], keys: KEYS, pendingInbox: 0, pendingCaptures: 0 },
};

const answering = (status: KeyringStatus): void => {
    mockIPC((command) => {
        if (command === `keyring_status`) {
            return JSON.stringify({ ok: true, ...status });
        }
        if (command === `machine_report`) {
            return JSON.stringify({ device: { links: [] }, sync: { hostname: `rog` } });
        }
        return JSON.stringify({ ok: true, settings: { rememberAskedAt: 1 } });
    });
};

describe(`the Passwords tile`, () => {
    afterEach(() => clearMocks());

    it(`is off the rail before anything is read, and nothing is offered yet`, () => {
        expect(passwordsInRail.value).toBe(false);
        expect(passwordsOffered.value).toBe(false);
    });

    it(`stays off the rail on a computer without a vault, which This device offers to set up`, async () => {
        answering(NOT_SET_UP);
        expect((await passwordsPort().status()).kind).toBe(`not-set-up`);
        expect(passwordsInRail.value).toBe(false);
        expect(passwordsOffered.value).toBe(true);
    });

    it(`comes onto the rail once the vault is set up, and the offer goes`, async () => {
        answering(READY);
        expect((await passwordsPort().status()).kind).toBe(`ready`);
        expect(passwordsInRail.value).toBe(true);
        expect(passwordsOffered.value).toBe(false);
    });

    it(`keeps the vault's tile while its keyring needs a separate update`, async () => {
        mockIPC((command) => JSON.stringify(command === `keyring_status`
            ? { ok: true, ...READY }
            : { ok: false, code: `bad-grant`, refusal: `Unknown request.` }));
        expect((await passwordsPort().status()).kind).toBe(`unavailable`);
        expect(passwordsInRail.value).toBe(true);
        expect(passwordsOffered.value).toBe(false);
    });
});

describe(`the tile's counts`, () => {
    afterEach(() => {
        clearMocks();
        jest.setSystemTime();
    });

    it(`are read once a minute while the reader is in the window, every five behind another, never out of sight`, () => {
        expect(badgeEvery(true, true)).toBe(60_000);
        expect(badgeEvery(true, false)).toBe(5 * 60_000);
        expect(badgeEvery(false, true)).toBeUndefined();
    });

    it(`are not read while the window is out of sight, and at once when it is back`, async () => {
        let statusReads = 0;
        mockIPC((command) => {
            if (command === `keyring_status`) {
                statusReads += 1;
                return JSON.stringify({ ok: true, ...READY });
            }
            if (command === `machine_report`) {
                return JSON.stringify({ device: { links: [] }, sync: { hostname: `rog` } });
            }
            return JSON.stringify({ ok: true, settings: { rememberAskedAt: 1 }, entries: [], pending: [] });
        });
        // Long past the reads above, which a read just made would wait out.
        jest.setSystemTime(Date.now() + 10 * 60_000);
        const state = { shown: false, focused: false };
        let changed: (() => void) | undefined;
        const presence: Presence = {
            onScreen: () => state.shown,
            focused: () => state.focused,
            follow: (heard) => {
                changed = heard;
                return () => {
                    changed = undefined;
                };
            },
        };
        const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 30));
        const stop = followPasswords(presence);
        await settle();
        expect(statusReads).toBe(0);
        Object.assign(state, { shown: true, focused: true });
        changed?.();
        await settle();
        expect(statusReads).toBe(1);
        // Behind another window, just read: nothing more for minutes.
        state.focused = false;
        changed?.();
        await settle();
        expect(statusReads).toBe(1);
        stop();
    });
});
