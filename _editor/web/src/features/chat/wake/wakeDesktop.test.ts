import { computed, ref } from "vue";
import * as desktopOriginal from "../../../app/environments/desktop";
import type { WakePhase } from "../../../models/voice/useWakeListener";
import type { DesktopWakeListener } from "./wakeDesktop";

const openDesktopLink = jest.fn();
jest.doMock(`../../../app/environments/desktop`, () => ({
    ...desktopOriginal,
    desktopApp: () => ({ version: `1.0.0`, installId: `x`, update: null, wake: true }),
    openDesktopLink,
}));
const { DESKTOP_WAKE_EVENT, desktopWakeLink, desktopWakeState, startWakeDesktop } = await import(`./wakeDesktop`);

// What the page tells the desktop app about listening, and the tray's asks, which the app says again until the page
// agrees, so the second time they change nothing.
const listener = (phase: WakePhase = `listening`, enabled = true, pausedUntil?: number): DesktopWakeListener => {
    const held: DesktopWakeListener = {
        enabled: ref(enabled),
        phase: ref(phase),
        pausedUntil: ref(pausedUntil),
        word: computed(() => `Teni`),
        setEnabled: jest.fn((on: boolean) => {
            held.enabled.value = on;
            held.pausedUntil.value = undefined;
        }),
        pause: jest.fn((minutes: number) => {
            held.pausedUntil.value = Date.now() + minutes * 6e4;
        }),
        resume: jest.fn(() => {
            held.pausedUntil.value = undefined;
        }),
    };
    return held;
};

// A microphone still opening while the window is off screen needs the window shown before it can.
test.each([
    [`listening`, listener(), true],
    [`listening`, listener(`starting`), true],
    [`blocked`, listener(`starting`), false],
    [`blocked`, listener(`blocked`), true],
    [`error`, listener(`failed`), true],
    [`paused`, listener(`failed`, true, 2_000), true],
    [`off`, listener(`failed`, false, 2_000), true],
] as const)(`reads as %s in the tray %#`, (state, held, onScreen) => {
    expect(desktopWakeState(held, 1_000, onScreen)).toBe(state);
});

test(`the link names the state and the word, bounded, and the end of a pause only with a pause`, () => {
    const read = (link: string) => Object.fromEntries(new URL(link).searchParams);
    expect(read(desktopWakeLink(`paused`, `Teni`, 1_800_000_000_000.4))).toEqual({ state: `paused`, word: `Teni`, until: `1800000000000` });
    expect(read(desktopWakeLink(`listening`, `Teni`, 1_800_000_000_000))).toEqual({ state: `listening`, word: `Teni` });
    expect(read(desktopWakeLink(`off`, `a\nb${`c`.repeat(60)}`, undefined))[`word`]).toMatch(/^.{40}$/u);
});

test(`the tray's asks are taken once, and none that means nothing or comes after it stopped`, () => {
    const held = listener();
    const stop = startWakeDesktop(held);
    expect(openDesktopLink).toHaveBeenCalledWith(expect.stringMatching(/^intentic:\/\/wake\?state=listening/u));
    const ask = (detail: unknown): boolean => window.dispatchEvent(new CustomEvent(DESKTOP_WAKE_EVENT, { detail }));
    for (const detail of [{ do: `pause`, minutes: 60 }, { do: `resume` }, { do: `off` }, { do: `on` }, { do: `explode` }, `on`]) {
        ask(detail);
        ask(detail);
    }
    stop();
    ask({ do: `off` });
    const calls = [held.pause, held.resume, held.setEnabled].map((did): readonly unknown[] => jest.mocked(did).mock.calls);
    expect(calls).toEqual([[[60]], [[]], [[false], [true]]]);
});
