import "@intentic/testing/dom";
import { freshImport, waitFor } from "@intentic/testing/bun";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";

// The slider's screen follows it: one change at a time and always the last, never dark, and what ic refused put back. The
// app is Tauri's own IPC mock.

let sent: number[] = [];
let answers: ((value: null) => void)[] = [];
let refuse = false;

beforeEach(() => {
    sent = [];
    answers = [];
    refuse = false;
    mockIPC((command, args) => {
        if (command === `os_brightness_status`) {
            return { panel: `eDP-1`, percent: 59 };
        }
        // SAFETY: the one other command, which sends its level by name.
        sent.push((args as { percent: number }).percent);
        if (refuse) {
            throw new Error(`the base did not answer`);
        }
        return new Promise<null>((resolve) => answers.push(resolve));
    });
});
afterEach(() => clearMocks());

const load = async () => {
    const brightness = await freshImport<typeof import("./brightness")>("./brightness", import.meta.url);
    await brightness.loadBrightness();
    return brightness;
};

it(`sends the first move at once and then only the last, and never goes dark`, async () => {
    const { brightness, setBrightness, hearBrightness } = await load();
    for (const level of [50, 40, 20, 0]) {
        setBrightness(level);
    }
    await waitFor(() => expect(sent).toEqual([50]));
    expect(brightness.value).toEqual({ panel: `eDP-1`, percent: 1 });
    // The bar's word of the first is old by now.
    hearBrightness(50);
    expect(brightness.value?.percent).toBe(1);
    answers.shift()?.(null);
    await waitFor(() => expect(sent).toEqual([50, 1]));
});

it(`shows what the keyboard's keys did, and what is still true after a change that was refused`, async () => {
    const { brightness, brightnessError, setBrightness, hearBrightness } = await load();
    hearBrightness(64);
    expect(brightness.value).toEqual({ panel: `eDP-1`, percent: 64 });
    refuse = true;
    setBrightness(10);
    await waitFor(() => expect(brightnessError.value).toContain(`the base did not answer`));
    await waitFor(() => expect(brightness.value?.percent).toBe(59));
});
