import "@intentic/testing/dom";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { passwordsInRail, passwordsOffered, passwordsPort } from "./passwordsState";

afterEach(() => clearMocks());

// No tile and the offer while the vault is not set up, the tile and no offer once it is, its keyring outdated or not.
it(`gives Passwords a tile once this computer has a vault, and offers its setup until then`, async () => {
    const drawn = async (status: object, settings: object) => {
        mockIPC((command) =>
            JSON.stringify(command === `keyring_status` ? { ok: true, installed: true, running: true, ...status } : command === `machine_report` ? { device: { links: [] }, sync: { hostname: `rog` } } : settings),
        );
        const { kind } = await passwordsPort().status();
        return [kind, passwordsInRail.value, passwordsOffered.value];
    };
    const settings = { ok: true, settings: { rememberAskedAt: 1 } };
    const ready = { setUp: true, state: { version: `1`, locked: false, unlock: [`passphrase`], keys: { seal: `A`, inbox: `B` }, pendingInbox: 0 } };
    expect([passwordsInRail.value, passwordsOffered.value]).toEqual([false, false]);
    expect(await drawn({ setUp: false, support: { canSetUp: true, hello: false, platform: `linux` } }, settings)).toEqual([`not-set-up`, false, true]);
    expect(await drawn(ready, settings)).toEqual([`ready`, true, false]);
    expect(await drawn(ready, { ok: false, code: `bad-grant`, refusal: `Unknown request.` })).toEqual([`unavailable`, true, false]);
});
