import "@intentic/testing/dom";
import { advanceTimersByTimeAsync, freshImport, waitFor } from "@intentic/testing/bun";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { example, GOLDEN } from "./golden.testing";
import { POINTER_SETTLE_MS } from "./pointer";

// The touchpad and the mouse as System settings changes them: shown at once, a speed sent once its slider rests, each
// device's own, and what ic refused said and put back. The app is Tauri's own IPC mock.

const both = example(GOLDEN.pointerStatus, 0);

let calls: Record<string, unknown>[] = [];
let refuse = false;

beforeEach(() => {
    calls = [];
    refuse = false;
    mockIPC((command, args) => {
        if (command === `os_pointer_status`) {
            return both;
        }
        if (command === `os_pointer_set` || command === `os_pointer_visibility`) {
            // SAFETY: the command sends the device and its change by name.
            calls.push(args as Record<string, unknown>);
            if (refuse) {
                throw new Error(`sway did not take it`);
            }
            if (command === `os_pointer_visibility`) {
                return { ...both, highVisibility: true };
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
    pointer.setAcceleration(false);
    expect(pointer.pointer.value?.mouse?.acceleration).toBe(false);
    expect(calls.at(-1)).toMatchObject({ device: `mouse`, naturalScroll: null, speed: null, acceleration: false });
});

it(`says a change ic refused, and shows what is still true`, async () => {
    const pointer = await load();
    refuse = true;
    pointer.setTapToClick(false);
    expect(pointer.pointer.value?.touchpad?.tap).toBe(false);
    await waitFor(() => expect(pointer.pointerError.value).toContain(`sway did not take it`));
    await waitFor(() => expect(pointer.pointer.value?.touchpad?.tap).toBe(true));
});

it(`changes visibility once for the whole seat and restores the previous value on failure`, async () => {
    const pointer = await load();
    expect(pointer.pointer.value?.highVisibility).toBe(false);
    refuse = true;
    pointer.setHighVisibility(true);
    await waitFor(() => expect(pointer.pointer.value?.highVisibility).toBe(false));
    expect(pointer.pointerError.value).toContain(`sway did not take it`);
    refuse = false;
    pointer.setHighVisibility(true);
    expect(calls.at(-1)).toEqual({ on: true });
    await waitFor(() => expect(pointer.pointer.value).toEqual({ ...both, highVisibility: true }));
    expect(pointer.pointerError.value).toBeUndefined();
});
