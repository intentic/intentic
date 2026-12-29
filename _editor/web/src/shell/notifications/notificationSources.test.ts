//
// Needs jsdom: this file's import chain reaches the app's theme, which touches the document as it loads.
import "@intentic/testing/dom";
import { advanceTimersByTimeAsync, stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { effectScope } from "vue";
import { platformHealth } from "../../lib/platform/platformHealth";
import { useNotifications } from "../../workbench/notifications/notifications";
import { holdOutageNotices, type UploadState, uploadHeadline, uploadPhase } from "./notificationSources";

describe(`the card for files dropped into the workspace`, () => {
    const idle: UploadState = {
        count: 0,
        done: 0,
        failed: 0,
        finished: false,
        scanning: false,
        scanned: 0,
        scannedBytes: 0,
        preparing: 0,
        startError: undefined,
        unreadable: 0,
        skipped: undefined,
        unchanged: 0,
    };

    it(`stays up from the first scanned file to the first queued one, naming each step between`, () => {
        // The step between, asking the sandbox what it already has, used to have no card at all: a big drop's import
        // vanished for as long as that took.
        const steps: UploadState[] = [
            { ...idle, scanning: true, scanned: 66_412, scannedBytes: 30 * 1024 ** 3 },
            { ...idle, scanned: 66_412, preparing: 66_412 },
            { ...idle, count: 66_412 },
        ];
        expect(steps.map(uploadPhase)).toEqual([`scanning`, `preparing`, `uploading`]);
        expect(uploadHeadline(`scanning`, steps[0] ?? idle).detail).toContain(`30 GB`);
    });

    it(`says why when the drop never reached the queue, rather than saying nothing`, () => {
        const state = { ...idle, scanned: 66_412, startError: `Maximum call stack size exceeded` };
        expect([uploadPhase(state), uploadHeadline(`notStarted`, state).tone, uploadHeadline(`notStarted`, state).detail]).toEqual([
            `notStarted`,
            `problem`,
            `Maximum call stack size exceeded`,
        ]);
    });

    it(`counts files the scan could not read as failed ones, so the finish does not claim everything landed`, () => {
        const state = { ...idle, count: 10, done: 10, finished: true, unreadable: 2 };
        expect(uploadPhase(state)).toBe(`partial`);
    });
});

describe(`the desktop app's card for Intentic not answering`, () => {
    const scope = effectScope();
    const { notifications } = useNotifications();
    const up = (): boolean => notifications.value.some((card) => card.id === `this-computer`);
    const probe = jest.fn<() => Promise<Response>>();

    beforeAll(() => {
        Object.assign(window, { __INTENTIC_DESKTOP__: { version: `1.0.0`, installId: `i`, update: null, machineFace: true } });
        scope.run(holdOutageNotices);
    });
    beforeEach(() => {
        jest.useFakeTimers();
        stubGlobal(`fetch`, probe);
        platformHealth.noteStatus(200);
    });
    afterEach(() => {
        platformHealth.noteStatus(200);
        jest.useRealTimers();
        unstubAllGlobals();
    });
    afterAll(() => {
        scope.stop();
        Reflect.deleteProperty(window, `__INTENTIC_DESKTOP__`);
    });

    it(`stays away while a release replaces the api, however the reader's calls fail meanwhile`, async () => {
        probe.mockImplementation(async () => new Response(null, { status: 200 }));
        platformHealth.noteStatus(502);
        await advanceTimersByTimeAsync(12_000);
        platformHealth.noteUnreachable();
        expect([platformHealth.down.value, up()]).toEqual([true, false]);
        await advanceTimersByTimeAsync(3_000);
        expect([platformHealth.down.value, up()]).toEqual([false, false]);
    });

    it(`comes up once the outage has lasted, and leaves with the first answer`, async () => {
        probe.mockImplementation(async () => new Response(null, { status: 530 }));
        platformHealth.noteStatus(530);
        await advanceTimersByTimeAsync(44_000);
        expect(up()).toBe(false);
        await advanceTimersByTimeAsync(1_000);
        expect(up()).toBe(true);
        platformHealth.noteStatus(200);
        expect(up()).toBe(false);
    });

    it(`stays put away for the outage it was dismissed in, and only that one`, async () => {
        probe.mockImplementation(async () => new Response(null, { status: 530 }));
        platformHealth.noteStatus(530);
        await advanceTimersByTimeAsync(45_000);
        notifications.value.find((card) => card.id === `this-computer`)?.dismiss?.();
        await advanceTimersByTimeAsync(30_000);
        expect([platformHealth.lasting.value, up()]).toEqual([true, false]);
        platformHealth.noteStatus(200);
        await advanceTimersByTimeAsync(1_000);
        platformHealth.noteStatus(530);
        await advanceTimersByTimeAsync(45_000);
        expect(up()).toBe(true);
    });
});
