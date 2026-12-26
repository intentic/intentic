// DOM: the app's reports arrive as a window event.
import "@intentic/testing/dom";
import { freshImport } from "@intentic/testing/bun";

jest.doMock("../../app/analytics", () => ({ track: jest.fn(), replaySessionId: () => undefined, noteTurnCompleted: jest.fn() }));

const load = async () => {
    const setup = await freshImport<typeof import("./desktopSetup")>("./desktopSetup", import.meta.url);
    return setup.useDesktopSetup();
};
const say = (detail: unknown): void => {
    window.dispatchEvent(new CustomEvent(`intentic-desktop-setup`, { detail }));
};

describe(`the app's setup, as this page hears it`, () => {
    // How long the image download has run is dated by its step's first report, not by the reports after it.
    it(`dates a step from its first report, and again when the step changes`, async () => {
        jest.useFakeTimers();
        try {
            jest.setSystemTime(new Date(`2026-10-12T13:38:52Z`));
            const { stepSince } = await load();
            say({ state: `running`, percent: 30, step: `pulling-image` });
            const started = stepSince.value;
            jest.setSystemTime(new Date(`2026-10-12T13:45:00Z`));
            say({ state: `running`, percent: 53, step: `pulling-image` });
            say({ state: `closed`, percent: 0 });
            say({ state: `running`, percent: 53, step: `pulling-image` });
            expect(stepSince.value).toBe(started);
            say({ state: `running`, percent: 90, step: `starting-sandbox` });
            expect(stepSince.value).toBe(Date.parse(`2026-10-12T13:45:00Z`));
        } finally {
            jest.useRealTimers();
        }
    });
});
