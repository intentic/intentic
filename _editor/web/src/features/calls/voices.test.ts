import "@intentic/testing/dom";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { type App, createApp, h, nextTick, ref } from "vue";
import type { CallLink } from "../../models/calls/callLink";
import { receiveDesktopShown } from "../../workbench/window/onScreen";
import { settleVoice, useVoice, voiceShare } from "./voices";

// The ring round a face: read for as long as a face is drawn and somebody can see it, and not a moment longer.

let app: App | undefined;
let asked = 0;
const link = { loudness: () => (asked += 1) && 0.25 } as unknown as CallLink;
const face = async (): Promise<HTMLElement> => {
    const root = document.createElement(`div`);
    document.body.append(root);
    app = createApp({
        setup: () => {
            const element = ref<HTMLElement>();
            useVoice(element, () => link);
            return () => h(`div`, { ref: element, class: `face` });
        },
    });
    app.mount(root);
    await nextTick();
    return root.querySelector<HTMLElement>(`.face`)!;
};
// How often the sound is read in the next while.
const readsIn = async (ms: number): Promise<number> => {
    const before = asked;
    await advanceTimersByTimeAsync(ms);
    return asked - before;
};

beforeEach(() => {
    jest.useFakeTimers();
    asked = 0;
});
afterEach(() => {
    app?.unmount();
    app = undefined;
    receiveDesktopShown(true);
    document.body.innerHTML = ``;
    jest.useRealTimers();
});

test(`a voice is drawn as it is heard`, async () => {
    const element = await face();
    await advanceTimersByTimeAsync(200);
    expect(element.style.getPropertyValue(`--voice`)).toBe(voiceShare(0.25).toFixed(2));
    expect(element.hasAttribute(`data-speaks`)).toBe(true);
});

test(`a window in the tray reads nothing, and goes on where it was once it is back`, async () => {
    await face();
    expect(await readsIn(600)).toBeGreaterThan(5);
    receiveDesktopShown(false);
    await nextTick();
    expect(await readsIn(600)).toBe(0);
    receiveDesktopShown(true);
    await nextTick();
    expect(await readsIn(600)).toBeGreaterThan(5);
});

test(`with the last face gone nothing is read, and the next one begins anew`, async () => {
    await face();
    app?.unmount();
    expect(await readsIn(600)).toBe(0);
    await face();
    expect(await readsIn(600)).toBeGreaterThan(5);
});

test(`it rises with the word and falls slower, down to nothing`, () => {
    expect(settleVoice(0.2, 0.9)).toBe(0.9);
    expect(settleVoice(0.9, 0)).toBeGreaterThan(0.6);
    let drawn = 1;
    for (let step = 0; step < 60; step += 1) {
        drawn = settleVoice(drawn, 0);
    }
    expect(drawn).toBe(0);
});
