// ONE STOP PER SESSION, WHICHEVER SURFACE PRESSED IT. The sandbox's listening panel, the computer's Sound section and the
// session's transcript each offer Stop. Each used to keep its own "stopping" set and refusal, so with two open, a press
// in one left the other still offering Stop (and a second press sent a second stop). The stop is now one ledger run per
// session (`audio/stop/<id>`, `camera/stop/<id>`), which every surface reads.
import type { ListeningSession } from "@intentic/sandbox-contract/schemas/audio";
import * as actualSandboxRpc from "../../../client/sandbox/sandboxRpc";
import { inSetup } from "../../../testing/inSetup";
import { fakeSandboxRpc } from "../../../testing/sandboxRpcFake";
import { forgetOperations } from "../../../workbench/operations/operations";
import { useNotifications } from "../../../workbench/notifications/notifications";

// The daemon's stop, answered when the test says so.
let answer: ((outcome: Error | undefined) => void) | undefined;
const held = <T>(): Promise<T> =>
    new Promise<T>((resolve, reject) => {
        // SAFETY: the surfaces never read what the stop answers; the session leaving the list is the watch's to show.
        answer = (outcome) => (outcome === undefined ? resolve({} as T) : reject(outcome));
    });
const audioStop = jest.fn(() => held<ListeningSession>());
const cameraStop = jest.fn(() => held<Awaited<ReturnType<ReturnType<typeof fakeSandboxRpc>[`camera`][`stop`]>>>());
const realSandboxRpc = { ...actualSandboxRpc };
// allow(editor-module-mock): a stop goes to the sandbox on screen through its plain client; only the daemon stands in.
jest.doMock("../../../client/sandbox/sandboxRpc", () => ({
    ...realSandboxRpc,
    sandboxRpc: fakeSandboxRpc({ audio: { stop: () => audioStop() }, camera: { stop: () => cameraStop() } }),
}));
const { useWatchingStop } = await import("../camera/watchingStop");
const { useSessionStop } = await import("./sessionStop");

const stops: (() => void)[] = [];
const surface = <T>(use: () => T): T => {
    const { result, stop } = inSetup(use);
    stops.push(stop);
    return result;
};

afterEach(() => {
    for (const stop of stops.splice(0)) {
        stop();
    }
    forgetOperations();
    useNotifications().dismissReceipt();
    audioStop.mockClear();
    cameraStop.mockClear();
    answer = undefined;
});

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

it(`holds Stop on every surface showing the session once one of them pressed it, and sends one stop`, async () => {
    const panel = surface(useSessionStop);
    const transcript = surface(useSessionStop);

    panel.stop(`s1`);
    expect(transcript.stopping.value.has(`s1`)).toBe(true);
    transcript.stop(`s1`);
    expect(audioStop).toHaveBeenCalledTimes(1);

    answer?.(undefined);
    await settle();
    expect(panel.stopping.value.has(`s1`)).toBe(false);
    expect(transcript.stopping.value.has(`s1`)).toBe(false);
});

it(`says the daemon's refusal on the other surface too, and on a surface opened after it`, async () => {
    const panel = surface(useWatchingStop);
    panel.stop(`w1`);
    answer?.(new Error(`only the owner can stop this session`));
    await settle();

    const session = surface(useWatchingStop);
    expect(panel.failure.value).toBe(`only the owner can stop this session`);
    expect(session.failure.value).toBe(`only the owner can stop this session`);
    expect(cameraStop).toHaveBeenCalledTimes(1);
});

it(`keeps a stop going after the surface that pressed it closed`, async () => {
    const { result: page, stop } = inSetup(useSessionStop);
    page.stop(`s2`);
    stop();

    const later = surface(useSessionStop);
    expect(later.stopping.value.has(`s2`)).toBe(true);
    answer?.(undefined);
    await settle();
    expect(later.stopping.value.has(`s2`)).toBe(false);
});
