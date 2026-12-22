// What Enable sends the sandbox when it mints a sync pairing: the folder and takeover ride with the mint, and the
// sandbox refuses a folder that is empty.
const pair = jest.fn<SandboxRpc[`desktopSync`][`pair`]>(async () => ({ token: `pair`, mode: `sync`, code: `ABCD1234`, expiresIn: 600 }));
// allow(editor-module-mock): a pairing is minted through the plain client of the sandbox on screen; only the daemon stands in.
jest.doMock(`../../../client/sandbox/sandboxRpc`, () => ({ sandboxRpc: fakeSandboxRpc({ desktopSync: { pair } }) }));

import type { SandboxRpc } from "../../../client/sandbox/sandboxRpc";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { mintSyncPairing } from "./useDesktopSync";

const sent = () => pair.mock.calls.at(-1)?.[0];

beforeEach(() => pair.mockClear());

it(`sends the folder the person chose`, async () => {
    await mintSyncPairing(`sync`, { syncDir: `~/intentic/web`, takeover: true });
    expect(sent()).toEqual({ query: {}, body: { syncDir: `~/intentic/web`, takeover: true } });
});

// Clearing the Local folder field means the device's default folder, as it did before the folder was sent at all.
it(`leaves a blank folder out instead of sending one the sandbox refuses`, async () => {
    await mintSyncPairing(`sync`, { syncDir: ``, takeover: false });
    expect(sent()).toEqual({ query: {}, body: { takeover: false } });
    await mintSyncPairing(`sync`, { syncDir: `   ` });
    expect(sent()).toEqual({ query: {}, body: {} });
});

it(`sends no folder for a ports-only pairing`, async () => {
    await mintSyncPairing(`mirror`, { syncDir: `~/intentic/web` });
    expect(sent()).toEqual({ query: { mode: `mirror` }, body: {} });
});
