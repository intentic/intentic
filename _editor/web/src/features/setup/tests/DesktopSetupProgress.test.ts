// The app's install as /setup draws it: a way out of a download too slow to wait for, and the app's questions answered here.
import "@intentic/testing/dom";
import { type App, createApp, h, nextTick, reactive } from "vue";
import { IconStub } from "@intentic/ui/testing";
import type { DesktopSetupReport } from "../../../app/environments/desktopSetupReport";

const track = jest.fn();
jest.doMock(`../../../app/analytics`, () => ({ track, replaySessionId: () => undefined }));
// What the app says it takes from this page, and the links handed to it.
let takesProcesses = false;
const opened = jest.fn((_link: string) => undefined);
jest.doMock(`../../../app/environments/desktop`, () => ({
    DESKTOP_LAUNCHER_LINK: `intentic://launcher`,
    desktopTakesProcesses: () => takesProcesses,
    openDesktopLink: opened,
}));

const { default: DesktopSetupProgress } = await import(`../DesktopSetupProgress.vue`);

interface Shown {
    report: DesktopSetupReport;
    heardAt: number | undefined;
    stepSince?: number | undefined;
    hostedOffered?: boolean;
    sandboxId?: string;
}

let app: App | undefined;
let el: HTMLElement | undefined;
const hosted = jest.fn();
const mount = async (shown: Shown): Promise<{ props: Shown; text: () => string; button: (label: string) => HTMLButtonElement | undefined }> => {
    el = document.createElement(`div`);
    document.body.append(el);
    const props = reactive(shown);
    app = createApp({ render: () => h(DesktopSetupProgress, { ...props, onHosted: hosted }) });
    app.component(`Icon`, IconStub);
    app.mount(el);
    await nextTick();
    const root = el;
    return {
        props,
        text: () => root.textContent ?? ``,
        button: (label) => [...root.querySelectorAll(`button`)].find((entry) => entry.textContent?.includes(label)),
    };
};

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(`2026-10-12T13:38:52Z`));
    track.mockClear();
    hosted.mockClear();
});

afterEach(() => {
    app?.unmount();
    el?.remove();
    app = undefined;
    jest.useRealTimers();
});

const pulling: DesktopSetupReport = { name: `work`, state: `running`, percent: 53, step: `pulling-image`, position: `Step 4 of 10` };

describe(`a download too slow to wait for`, () => {
    it(`offers a machine of ours, told once, and starts it on the press`, async () => {
        const { button } = await mount({ report: { ...pulling, at: Date.now(), remainingSeconds: 1500 }, heardAt: Date.now(), stepSince: Date.now(), hostedOffered: true });
        expect(track.mock.calls.filter(([event]) => event === `setup_slow_download_offered`)).toHaveLength(1);
        button(`Start on our servers`)?.click();
        expect(hosted).toHaveBeenCalledTimes(1);
    });
});

// An app that takes answers from the page it is drawn on (2026-10-26): the reader answers the run here, never sent to This
// computer for it; an older app keeps the press that opens its card.
describe(`a run that asks the reader, answered in place`, () => {
    const asking: DesktopSetupReport = { name: `work`, state: `waiting`, percent: 20, waitingFor: `consent` };

    beforeEach(() => {
        takesProcesses = true;
        opened.mockClear();
    });

    afterEach(() => {
        takesProcesses = false;
    });

    it(`sends the go-ahead to the run for this sandbox`, async () => {
        const { button } = await mount({ report: asking, heardAt: Date.now(), sandboxId: `sbx_7` });
        button(`Go ahead`)?.click();
        expect(opened.mock.calls.map(([link]) => link)).toEqual([`intentic://process-act?id=sandbox-setup%3Asbx_7&act=consent`]);
    });
});
