import "@intentic/testing/dom";
import { freshImport } from "@intentic/testing/bun";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { idleOptionsOf, validPin } from "./security";

// The screen lock as System settings changes it: what counts as a PIN, the waits offered, and a change that says whether
// it was made, so a PIN ic refused is typed again rather than lost. The app is Tauri's own IPC mock.

afterEach(() => clearMocks());

it(`takes four to twelve digits for a PIN and nothing else`, () => {
    expect([`1234`, `123456789012`].map(validPin)).toEqual([true, true]);
    expect([``, `123`, `1234567890123`, `12a4`, `12 34`].map(validPin)).toEqual([false, false, false, false, false]);
});

it(`offers the usual waits, and the one set now among them in order`, () => {
    const label = (minutes: number): string => `${minutes} min`;
    expect(idleOptionsOf(10, label).map((option) => option.value)).toEqual([`1`, `2`, `5`, `10`, `15`, `30`, `60`]);
    expect(idleOptionsOf(20, label).map((option) => option.label)).toEqual([
        `1 min`,
        `2 min`,
        `5 min`,
        `10 min`,
        `15 min`,
        `20 min`,
        `30 min`,
        `60 min`,
    ]);
});

it(`says whether a change was made, and keeps the lock as it was when it was not`, async () => {
    let refuse = false;
    mockIPC((command) => {
        if (command === `os_lock_set_pin` && refuse) {
            throw new Error(`the PIN store cannot be written`);
        }
        return command === `os_lock_status` ? { enabled: false, idleMinutes: 10 } : { enabled: true, idleMinutes: 10 };
    });
    const security = await freshImport<typeof import("./security")>("./security", import.meta.url);
    await security.loadLock();
    refuse = true;
    expect(await security.setPin(`1234`)).toBe(false);
    expect(security.lockError.value).toContain(`cannot be written`);
    expect(security.lock.value?.enabled).toBe(false);
    refuse = false;
    expect(await security.setPin(`1234`)).toBe(true);
    expect(security.lock.value?.enabled).toBe(true);
    expect(security.lockError.value).toBeUndefined();
});
