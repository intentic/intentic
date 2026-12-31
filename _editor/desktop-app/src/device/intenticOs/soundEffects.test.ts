import "@intentic/testing/dom";
import { freshImport, waitFor } from "@intentic/testing/bun";
import type { IntenticOsSoundEffects } from "@intentic/sandbox-contract/schemas/intentic-os";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { example, GOLDEN } from "./golden.testing";

// A switch turns at once and tells ic only what changed, the last of two says what is true, and what ic refused goes back.
// The app is Tauri's own IPC mock.

const before = example(GOLDEN.soundEffects, 1);

let sent: unknown[] = [];
let answers: ((value: IntenticOsSoundEffects) => void)[] = [];
let refuse = false;

beforeEach(() => {
    sent = [];
    answers = [];
    refuse = false;
    mockIPC((command, args) => {
        if (command === `os_sound_effects`) {
            return before;
        }
        sent.push(args);
        if (refuse) {
            throw new Error(`the settings could not be kept`);
        }
        return new Promise<IntenticOsSoundEffects>((resolve) => answers.push(resolve));
    });
});
afterEach(() => clearMocks());

const load = async () => {
    const effects = await freshImport<typeof import("./soundEffects")>("./soundEffects", import.meta.url);
    await effects.loadSoundEffects();
    return effects;
};

it(`turns a switch at once, tells ic only that one, and keeps the last of two`, async () => {
    const { soundEffects, setSoundEffects } = await load();
    const first = setSoundEffects({ even: true });
    const second = setSoundEffects({ surround: true });
    expect(soundEffects.value).toEqual({ fuller: false, even: true, surround: true });
    await waitFor(() =>
        expect(sent).toEqual([
            { fuller: null, even: true, surround: null },
            { fuller: null, even: null, surround: true },
        ]),
    );
    answers[0]?.({ ...before, even: true });
    await first;
    // The first answer is from before the second change.
    expect(soundEffects.value?.surround).toBe(true);
    answers[1]?.({ ...before, even: true, surround: true });
    await second;
    expect(soundEffects.value).toEqual({ fuller: false, even: true, surround: true });
});

it(`puts back what was refused, and says why`, async () => {
    const { soundEffects, soundEffectsError, setSoundEffects } = await load();
    refuse = true;
    await setSoundEffects({ fuller: true });
    expect(soundEffectsError.value).toContain(`the settings could not be kept`);
    expect(soundEffects.value).toEqual(before);
});
