import "@intentic/testing/dom";
import type { PasswordsEvent } from "@intentic/ext-passwords/app";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { AWAY_MS, POLL_MS, pollPasswordEvents, type Presence, readEvery } from "./tauriEvents";

// What the Passwords page hears without asking: how often it reads by whether anybody looks at the window, and a capture
// read as a toast. Against Tauri's IPC mock standing in for keyring.rs.

const settle = (ms = 30): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A window whose presence the test moves, telling the poll as the page's events would. */
const presenceOf = (start: { shown: boolean; focused: boolean }) => {
    const state = { ...start };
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
    const move = (next: Partial<typeof state>): void => {
        Object.assign(state, next);
        changed?.();
    };
    return { presence, move };
};

describe(`readEvery`, () => {
    it(`reads often while the reader is in the window, now and then while it is behind another, never out of sight`, () => {
        expect(readEvery(true, true)).toBe(POLL_MS);
        expect(readEvery(true, false)).toBe(AWAY_MS);
        expect(readEvery(false, true)).toBeUndefined();
        expect(readEvery(false, false)).toBeUndefined();
    });
});

describe(`pollPasswordEvents`, () => {
    let reads: string[] = [];
    let lines: object[] = [];
    beforeEach(() => {
        reads = [];
        lines = [];
        mockIPC((command, args) => {
            // SAFETY: keyring_app is invoked with `{ op, input }` (keyringCommands.ts).
            const op = (args as { op: string }).op;
            reads.push(`${command}:${op}`);
            return JSON.stringify(op === `activity` ? { ok: true, lines } : { ok: true, pending: [] });
        });
    });
    afterEach(() => clearMocks());

    it(`reads nothing while the window is out of sight, and at once when it is back`, async () => {
        const { presence, move } = presenceOf({ shown: false, focused: false });
        const stop = pollPasswordEvents(() => undefined, { requests: async () => [], titleOf: () => undefined }, presence);
        await settle();
        expect(reads).toEqual([]);
        move({ shown: true, focused: true });
        await settle();
        expect(reads).toEqual([`keyring_app:activity`]);
        // Hidden again before the next read is due: none goes.
        move({ shown: false });
        await settle();
        expect(reads).toHaveLength(1);
        stop();
    });

    it(`hears a capture made since the last read as a toast`, async () => {
        const { presence } = presenceOf({ shown: true, focused: false });
        lines = [{ at: Date.now() + 1000, op: `capture`, outcome: `saved`, secret: `GITHUB_COM`, program: `firefox` }];
        const heard: PasswordsEvent[] = [];
        const stop = pollPasswordEvents((event) => heard.push(event), { requests: async () => [], titleOf: () => `GitHub` }, presence);
        await settle();
        stop();
        expect(reads).toEqual([`keyring_app:activity`]);
        expect(heard).toEqual([{ kind: `captured`, outcome: `saved`, name: `GITHUB_COM`, title: `GitHub`, via: `firefox`, at: expect.any(Number) }]);
    });
});
