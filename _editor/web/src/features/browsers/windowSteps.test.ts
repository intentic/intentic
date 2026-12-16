// A browser window the person took over, or is pointing at, stays so beyond the view drawing it: a Browsers popped into
// a window of its own asks the others and is told, a view drawn again in the same window finds its picks, and a
// take-over ends with the turn it was taken from, whether or not anything draws it.
import "@intentic/testing/dom";
import { waitFor } from "@intentic/testing/bun";
import { effectScope, ref } from "vue";
import { provideAgentTurns } from "./agentTurns";
import { usePointing } from "./pointing/usePointing";
import { forgetWindowSteps, handBackWindow, pointStoreOf, startWindowSteps, takeOverWindow, windowTakenOver } from "./windowSteps";

const CHANNEL = `browser-steps-test`;
const stops: (() => void)[] = [];
const start = (): void => void stops.push(startWindowSteps(new BroadcastChannel(CHANNEL)));
// The other editor window, as this one hears it: what it says, and what it is told.
const peer = () => {
    const channel = new BroadcastChannel(CHANNEL);
    const heard: unknown[] = [];
    channel.addEventListener(`message`, (event) => heard.push(event.data));
    stops.push(() => channel.close());
    const say = (note: unknown): void => {
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel has no targetOrigin.
        channel.postMessage(note);
    };
    return { say, heard };
};

afterEach(() => {
    for (const stop of stops.splice(0)) {
        stop();
    }
    forgetWindowSteps();
    provideAgentTurns({ running: () => false, title: () => undefined });
});

it(`tells a window that opens (Browsers popped out) which windows the person took over`, async () => {
    takeOverWindow(`box`, `agent-1`, `chat-1`);
    start();
    const popped = peer();
    popped.say({ kind: `hello`, from: `popped` });
    await waitFor(() =>
        expect(popped.heard).toContainEqual({
            kind: `steps`,
            from: expect.any(String),
            to: `popped`,
            entries: [[`box/agent-1`, { tookOver: `chat-1`, pointing: false, note: ``, picks: [] }]],
        }),
    );
});

it(`takes a take-over made in another window (Browsers docked back), and tells the others its own hand-back`, async () => {
    start();
    const other = peer();
    other.say({
        kind: `steps`,
        from: `other`,
        to: undefined,
        entries: [[`box/agent-1`, { tookOver: `chat-1`, pointing: false, note: ``, picks: [] }]],
    });
    await waitFor(() => expect(windowTakenOver(`box`, `agent-1`)).toBe(true));
    // A window of the same name in another sandbox is another window.
    expect(windowTakenOver(`other`, `agent-1`)).toBe(false);

    handBackWindow(`box`, `agent-1`);
    await waitFor(() =>
        expect(other.heard).toContainEqual(expect.objectContaining({ kind: `steps`, entries: [[`box/agent-1`, expect.objectContaining({ tookOver: undefined })]] })),
    );
});

it(`gives the window back once the turn it was taken from ends, with no view drawing it`, async () => {
    const running = ref(true);
    provideAgentTurns({ running: (conversation) => conversation === `chat-1` && running.value, title: () => undefined });
    start();
    takeOverWindow(`box`, `agent-1`, `chat-1`);
    await Promise.resolve();
    expect(windowTakenOver(`box`, `agent-1`)).toBe(true);
    running.value = false;
    await waitFor(() => expect(windowTakenOver(`box`, `agent-1`)).toBe(false));
});

it(`keeps a window's Point session for the view drawn after it, picks and notes included`, async () => {
    const view = {
        inspect: async () => undefined,
        capture: async () => new Blob([`still`]),
        size: () => ({ width: 100, height: 100 }),
    };
    const first = effectScope();
    const pointing = first.run(() => usePointing({ view, picture: () => undefined, store: pointStoreOf({ sandbox: () => `box`, window: () => `agent-1` }) }));
    pointing?.start();
    if (pointing !== undefined) {
        pointing.note.value = `the header`;
    }
    first.stop();

    const again = effectScope();
    const drawnAgain = again.run(() => usePointing({ view, picture: () => undefined, store: pointStoreOf({ sandbox: () => `box`, window: () => `agent-1` }) }));
    expect({ on: drawnAgain?.on.value, note: drawnAgain?.note.value }).toEqual({ on: true, note: `the header` });
    // Another window's session is its own.
    const other = again.run(() => usePointing({ view, picture: () => undefined, store: pointStoreOf({ sandbox: () => `box`, window: () => `agent-2` }) }));
    expect(other?.on.value).toBe(false);
    again.stop();
});
