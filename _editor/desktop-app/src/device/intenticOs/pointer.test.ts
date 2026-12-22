import "@intentic/testing/dom";
import type { IntenticOsPointerStatus } from "@intentic/sandbox-contract/schemas/intentic-os-pointer";
import { advanceTimersByTimeAsync, freshImport, waitFor } from "@intentic/testing/bun";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { example, GOLDEN } from "./golden.testing";
import { POINTER_SETTLE_MS, pointerAfter } from "./pointer";

// The touchpad and the mouse as System settings changes them: shown at once, a speed sent once its slider rests, each
// device's own, and what ic refused said and put back. The app is Tauri's own IPC mock.

const both = example(GOLDEN.pointerStatus, 0);
const mouseOnly = example(GOLDEN.pointerStatus, 1);

let calls: Record<string, unknown>[] = [];
let status: IntenticOsPointerStatus = both;
let refuse = false;

beforeEach(() => {
    calls = [];
    status = both;
    refuse = false;
    mockIPC((command, args) => {
        if (command === `os_pointer_status`) {
            return status;
        }
        if (command === `os_pointer_set`) {
            // SAFETY: the command sends the device and its change by name.
            calls.push(args as Record<string, unknown>);
            if (refuse) {
                throw new Error(`sway did not take it`);
            }
        }
        return null;
    });
});
afterEach(() => {
    clearMocks();
    jest.useRealTimers();
});

const load = async () => {
    const pointer = await freshImport<typeof import("./pointer")>("./pointer", import.meta.url);
    await pointer.loadPointer();
    return pointer;
};

it(`draws a change on the device it is for, and none on one that is not there`, () => {
    expect(pointerAfter(both, `touchpad`, { tap: false })).toEqual({ ...both, touchpad: { ...both.touchpad!, tap: false } });
    expect(pointerAfter(mouseOnly, `touchpad`, { tap: false })).toBe(mouseOnly);
});

it(`sends a switch at once, and a speed once its slider rests, a device's apart from the other's`, async () => {
    jest.useFakeTimers();
    const pointer = await load();
    pointer.setPointerSpeed(`mouse`, 10);
    pointer.setPointerSpeed(`mouse`, 35);
    pointer.setPointerSpeed(`touchpad`, -20);
    expect([pointer.pointer.value?.mouse?.speed, pointer.pointer.value?.touchpad?.speed]).toEqual([35, -20]);
    expect(calls).toHaveLength(0);
    // A read while they rest would put the old speeds back.
    await pointer.loadPointer();
    expect(pointer.pointer.value?.mouse?.speed).toBe(35);

    await advanceTimersByTimeAsync(POINTER_SETTLE_MS);
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls).toEqual([expect.objectContaining({ device: `mouse`, speed: 35 }), expect.objectContaining({ device: `touchpad`, speed: -20 })]);

    pointer.setNaturalScroll(`mouse`, true);
    expect(calls.at(-1)).toMatchObject({ device: `mouse`, naturalScroll: true });
});

it(`says a change ic refused, and shows what is still true`, async () => {
    const pointer = await load();
    refuse = true;
    pointer.setTapToClick(false);
    expect(pointer.pointer.value?.touchpad?.tap).toBe(false);
    await waitFor(() => expect(pointer.pointerError.value).toContain(`sway did not take it`));
    await waitFor(() => expect(pointer.pointer.value?.touchpad?.tap).toBe(true));
});
