import { setupSteps } from "@intentic/sandbox-run/setup-progress";
import { progressView } from "./setupPlan";

// The app reads the run and moves the bar (src-tauri/src/setup_bar.rs, with its own tests); this names what it says. No
// catalog is registered here, so a sentence reads back as its key.
const MIB = 1024 * 1024;

it.each([`windows`, `linux`])(`names every step of the shared plan, and what the running one is at, on %s`, (os) => {
    const phases = setupSteps({ dockerReady: false, syncing: true, os }).map((step) => step.phase);
    const at = (download?: { done: number; total: number; loading: boolean }) =>
        progressView(
            {
                steps: phases.map((phase) => ({ phase, state: phase === `pulling-image` ? (`running` as const) : (`waiting` as const), share: 0 })),
                percent: 42,
                detail: `using the image`,
                ...(download === undefined ? {} : { download }),
            },
            os === `windows`,
        ).steps;
    expect(at().map((step) => step.phase)).toEqual(phases);
    expect(at().filter((step) => !step.label.startsWith(`desktop.setupPlan.`))).toEqual([]);
    const said = [at(), at({ done: 800 * MIB, total: 2200 * MIB, loading: false }), at({ done: 2200 * MIB, total: 2200 * MIB, loading: true })];
    expect(said.map((steps) => steps.flatMap(({ detail }) => (detail === undefined ? [] : [detail])))).toEqual([
        [`using the image`],
        [`desktop.setupPlan.downloadedOf`],
        [`desktop.setupPlan.loadingImage`],
    ]);
});
