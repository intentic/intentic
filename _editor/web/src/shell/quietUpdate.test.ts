// jsdom: when a page with a newer deploy waiting reloads by itself. Reloading under somebody is the failure, so most of
// this is what holds it: a person at the window, and work on the page a reload would end.
import "@intentic/testing/dom";
import { advanceTimersByTimeAsync } from "@intentic/testing/bun";
import { effectScope, nextTick, ref } from "vue";

const realUpdate = await import("../app/appUpdate");
const waitingQuietly = ref(false);
const takeQuietly = jest.fn(async (still: () => boolean) => still());
const askDeployed = jest.fn(async () => undefined);
let arrived = false;
jest.doMock(`../app/appUpdate`, () => ({ ...realUpdate, waitingQuietly, takeQuietly, askDeployed, updatedQuietly: () => arrived }));

const realDesktop = await import("../app/environments/desktop");
const tellDesktopHolds = jest.fn();
jest.doMock(`../app/environments/desktop`, () => ({ ...realDesktop, tellDesktopHolds }));

const onScreen = ref(true);
jest.doMock(`../workbench/window/onScreen`, () => ({ onScreen }));
const awayFromWindow = ref(false);
const attended = ref(true);
jest.doMock(`../workbench/window/inputAway`, () => ({ awayFromWindow }));
jest.doMock(`../workbench/window/attended`, () => ({ attended }));

const finished = ref(false);
const fileCount = ref(0);
jest.doMock(`../features/workspace/files/upload/useUploadQueue`, () => ({
    useUploadQueue: () => ({ fileCount, finished, scanning: ref(false), preparing: ref(0) }),
}));
const speech = ref(`idle`);
jest.doMock(`../models/voice/speechPlayer`, () => ({ useSpeechPlayer: () => ({ state: speech }) }));
const handsFreeOn = ref(false);
jest.doMock(`../features/chat/composer/voice/useComposerVoice`, () => ({ handsFreeOn }));
const allDirtyPaths = ref(new Set<string>());
jest.doMock(`../models/workspace/files/useEditBuffers`, () => ({ allDirtyPaths }));
const going = ref<readonly string[]>([]);
jest.doMock(`../workbench/operations/operations`, () => ({ operationsGoing: () => going.value }));
const report = jest.fn();
jest.doMock(`../workbench/notifications/notifications`, () => ({ useNotifications: () => ({ report }) }));
const push = jest.fn();
const realRouter = await import("vue-router");
jest.doMock(`vue-router`, () => ({ ...realRouter, useRouter: () => ({ push }) }));

const { inCall } = await import("../models/calls/inCall");
const { setExternalDirty } = await import("../features/workspace/files/externalDirty");
const { updatePace, updatePaceTold } = await import("../app/preferences/updatePace");
const { startQuietUpdates } = await import("./quietUpdate");

const MINUTE = 60_000;
let scope = effectScope();
const start = async (): Promise<void> => {
    scope = effectScope();
    scope.run(startQuietUpdates);
    await nextTick();
};
/** Nobody here, the ordinary way: the window went out of sight and has not been touched since. */
const leave = (): void => {
    onScreen.value = false;
    awayFromWindow.value = true;
};

beforeEach(() => {
    jest.useFakeTimers();
    [waitingQuietly.value, onScreen.value, awayFromWindow.value, attended.value] = [true, true, false, true];
    updatePace.value = `away`;
    updatePaceTold.value = false;
    arrived = false;
});
afterEach(() => {
    scope.stop();
    window.__INTENTIC_DESKTOP__ = undefined;
    document.body.innerHTML = ``;
    jest.useRealTimers();
    jest.clearAllMocks();
});

it(`reloads once the window is out of sight and untouched, and not before`, async () => {
    await start();
    onScreen.value = false;
    await advanceTimersByTimeAsync(5 * MINUTE);
    expect(takeQuietly).not.toHaveBeenCalled();
    awayFromWindow.value = true;
    await advanceTimersByTimeAsync(0);
    expect(takeQuietly).toHaveBeenCalledTimes(1);
});

// Ten minutes without a touch is a person reading; half an hour at no window of the app is an empty chair.
it(`leaves a page on screen alone while somebody may be reading it`, async () => {
    awayFromWindow.value = true;
    await start();
    await advanceTimersByTimeAsync(5 * MINUTE);
    expect(takeQuietly).not.toHaveBeenCalled();
    attended.value = false;
    await advanceTimersByTimeAsync(0);
    expect(takeQuietly).toHaveBeenCalledTimes(1);
});

const typed = document.createElement(`textarea`);
it.each<[string, () => void, () => void]>([
    [`a call`, () => (inCall.value = true), () => (inCall.value = false)],
    [`an unsaved file`, () => (allDirtyPaths.value = new Set([`a.ts`])), () => (allDirtyPaths.value = new Set())],
    [`an unsaved document in an editor of its own`, () => setExternalDirty(`a.docx`, true), () => setExternalDirty(`a.docx`, false)],
    [`an upload`, () => (fileCount.value = 3), () => (finished.value = true)],
    [`a run of this page's`, () => (going.value = [`push`]), () => (going.value = [])],
    [`a hands-free microphone`, () => (handsFreeOn.value = true), () => (handsFreeOn.value = false)],
    [`a reply being read out`, () => (speech.value = `speaking`), () => (speech.value = `idle`)],
    [
        `a half-typed field`,
        () => {
            document.body.append(typed);
            typed.value = `half a`;
            typed.dispatchEvent(new Event(`input`, { bubbles: true }));
        },
        () => typed.remove(),
    ],
])(`waits for %s, and goes within a minute of its end`, async (_what, begin, end) => {
    begin();
    leave();
    await start();
    await advanceTimersByTimeAsync(10 * MINUTE);
    expect(takeQuietly).not.toHaveBeenCalled();
    end();
    await advanceTimersByTimeAsync(MINUTE);
    expect(takeQuietly).toHaveBeenCalledTimes(1);
});

it(`asks what is deployed on its own while nobody is here, and never for somebody who is asked at once`, async () => {
    waitingQuietly.value = false;
    leave();
    await start();
    await advanceTimersByTimeAsync(120 * MINUTE);
    expect(askDeployed).toHaveBeenCalledTimes(3);
    updatePace.value = `asap`;
    await advanceTimersByTimeAsync(120 * MINUTE);
    expect(askDeployed).toHaveBeenCalledTimes(3);
});

it(`tells an app that restarts itself when a page in the tray holds work, and when it no longer does`, async () => {
    window.__INTENTIC_DESKTOP__ = { version: `1.0.0`, installId: `id`, update: null, quietUpdates: true };
    inCall.value = true;
    await start();
    expect(tellDesktopHolds).not.toHaveBeenCalled();
    onScreen.value = false;
    await advanceTimersByTimeAsync(MINUTE);
    inCall.value = false;
    await advanceTimersByTimeAsync(5 * MINUTE);
    expect(tellDesktopHolds.mock.calls).toEqual([[true], [false]]);
});

it(`says it updated to the first hand on the page after, once for the account, with the way to change it`, async () => {
    arrived = true;
    await start();
    await advanceTimersByTimeAsync(60 * MINUTE);
    expect(report).not.toHaveBeenCalled();
    window.dispatchEvent(new Event(`pointermove`));
    window.dispatchEvent(new Event(`keydown`));
    expect(report).toHaveBeenCalledTimes(1);
    report.mock.calls[0]?.[0].actions[0].run();
    expect(push).toHaveBeenCalledWith(expect.stringMatching(/account\/notifications#setting-updates$/u));
    scope.stop();
    await start();
    window.dispatchEvent(new Event(`pointermove`));
    expect(report).toHaveBeenCalledTimes(1);
});
