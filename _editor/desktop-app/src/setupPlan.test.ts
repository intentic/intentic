import { setupSteps } from "@intentic/sandbox-run/setup-progress";
import type { SetupBar } from "./desktop";
import { progressView, setupWords } from "./setupPlan";

// The app reads the run and moves the bar (src-tauri/src/setup_bar.rs, with its own tests); this names what it says. No
// catalog is registered here, so a sentence reads back as its key.
const MIB = 1024 * 1024;
const bar = (over: Partial<SetupBar> = {}): SetupBar => ({
    steps: [
        { phase: `claiming-code`, state: `done`, share: 0.1 },
        { phase: `pulling-image`, state: `running`, share: 0.8 },
        { phase: `starting-sandbox`, state: `waiting`, share: 0.1 },
    ],
    percent: 42,
    detail: `using the image`,
    ...over,
});
const running = (over?: Partial<SetupBar>) => progressView(bar(over), false).steps[1]?.detail;

it(`names every step of the shared plan, on every system`, () => {
    for (const os of [`windows`, `linux`]) {
        const phases = setupSteps({ dockerReady: false, syncing: true, os }).map((step) => step.phase);
        const view = progressView(bar({ steps: phases.map((phase) => ({ phase, state: `waiting`, share: 0 })) }), os === `windows`);
        expect(view.steps.map((step) => step.phase)).toEqual(phases);
        expect(view.steps.every((step) => step.label.startsWith(`desktop.setupPlan.`))).toBe(true);
    }
});

it(`says on the running row alone what the script says, or how much of the image is in`, () => {
    expect(progressView(bar(), false).steps.map((step) => step.detail)).toEqual([undefined, `using the image`, undefined]);
    expect(running({ download: { done: 800 * MIB, total: 2200 * MIB, loading: false } })).toBe(`desktop.setupPlan.downloadedOf`);
    expect(running({ download: { done: 2200 * MIB, total: 2200 * MIB, loading: true } })).toBe(`desktop.setupPlan.loadingImage`);
});

it(`says what is left in minutes, and nothing while there is nothing honest to say`, () => {
    const left = (remainingSeconds?: number) => progressView(bar(remainingSeconds === undefined ? {} : { remainingSeconds }), false).remaining;
    expect([left(), left(59), left(60)]).toEqual([undefined, `desktop.setupPlan.lessThanMinute`, `desktop.setupPlan.aboutMinutes`]);
});

it(`gives the app every count of minutes it may say to another page`, () => {
    expect(setupWords().minutes).toHaveLength(180);
});
