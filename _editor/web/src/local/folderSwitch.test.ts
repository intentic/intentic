import "@intentic/testing/dom";
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { ref } from "vue";
import type { LocalFace } from "../app/environments/local";

/* Another folder in a desktop window's place, moved to without a reload: the app's offer is taken, the editor switches
   to the folder's "sandbox" and lands on its files, and the old page is held until the new one has drawn them. */

const LEFT: LocalFace = { daemonUrl: `http://127.0.0.1:4100`, token: `left`, id: `a`, name: `horus`, path: `/home/me/horus`, home: true };
const PICKED: LocalFace = { ...LEFT, token: `picked`, id: `b`, name: `auto-translate`, path: `/home/me/auto-translate` };

const activeSandboxId = ref<string | undefined>(`local-a`);
// The platform answers with the face the window wears (desktop-app local/platform.ts), and the list selects it.
const lands = async (): Promise<void> => {
    activeSandboxId.value = `local-${window.__INTENTIC_LOCAL__?.id ?? ``}`;
};
const refresh = jest.fn(lands);
const landOnAfterSwitch = jest.fn();
jest.doMock("../client/sandbox/useSandbox", () => ({ useSandbox: () => ({ activeSandboxId, refresh }) }));
jest.doMock("../models/sandbox/sandboxScreen", () => ({ landOnAfterSwitch }));

const { folderDrawn, moveTo, switchTo, takeFolderSwitches } = await import("./folderSwitch");

const turns = async (): Promise<void> => {
    for (let turn = 0; turn < 10; turn++) {
        await Promise.resolve();
    }
};

beforeEach(() => {
    jest.useFakeTimers();
    window.__INTENTIC_LOCAL__ = LEFT;
    activeSandboxId.value = `local-a`;
    refresh.mockImplementation(lands);
    landOnAfterSwitch.mockClear();
});

afterEach(() => {
    jest.useRealTimers();
});

it(`takes the app's offer of a folder while the shell is up, and leaves it to the app's reload otherwise`, async () => {
    // As the app's local.rs `face_pointed` offers it: cancelable, the face as its detail.
    const taken = (detail: unknown): boolean => !window.dispatchEvent(new CustomEvent(`intentic:repoint`, { cancelable: true, detail }));
    const stop = takeFolderSwitches();
    expect(taken({ name: `half a face` })).toBe(false);
    expect(taken(PICKED)).toBe(true);
    folderDrawn(`local-b`);
    await turns();
    expect(activeSandboxId.value).toBe(`local-b`);
    stop();
    expect(taken(PICKED)).toBe(false);
});

it.each([
    [`its files are drawn`, () => folderDrawn(`local-b`)],
    [`the wait runs out, for a folder slow to draw`, () => void jest.advanceTimersByTime(600)],
])(`moves the editor onto the folder's files, holding the old page until %s`, async (_until, ends) => {
    let moved = false;
    const moving = moveTo(PICKED).then(() => (moved = true));
    expect(window.__INTENTIC_LOCAL__).toEqual(PICKED);
    expect(landOnAfterSwitch).toHaveBeenCalledWith(`local-b`, insidePath(`local-b`, page.workspace()));
    folderDrawn(`local-a`);
    await turns();
    expect([activeSandboxId.value, moved]).toEqual([`local-b`, false]);
    ends();
    await moving;
});

it(`reloads onto the folder, on its files, when the editor did not end up on it`, async () => {
    refresh.mockImplementation(async () => undefined);
    const reload = jest.fn();
    const replaceState = jest.spyOn(window.history, `replaceState`);
    const location = window.location;
    Object.defineProperty(window, `location`, { configurable: true, value: { pathname: `/files/local`, reload } });
    const quiet = jest.spyOn(console, `error`).mockImplementation(() => undefined);
    try {
        await switchTo(PICKED);
        expect(replaceState).toHaveBeenCalledWith(null, ``, `/files/local#/workspace`);
        expect(reload).toHaveBeenCalledTimes(1);
    } finally {
        Object.defineProperty(window, `location`, { configurable: true, value: location });
        replaceState.mockRestore();
        quiet.mockRestore();
    }
});
