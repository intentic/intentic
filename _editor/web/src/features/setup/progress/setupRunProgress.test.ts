import { advance, startProgress } from "@intentic/sandbox-run/setup-progress";
import { setupRunView } from "../../../components/progress/phasedRunView";
import { machinePlan } from "./setupRunProgress";

// The English catalog is loaded for tests, so the words are asserted as a reader sees them.

/* What a Windows PC on the Intentic engine printed for "Set it up on rog" (2026-10-21), drawn at the time as a raw log:
the credential helper's complaint and the at-rest key's path included, which the page now keeps behind "Show log". */
const RUN = [
    `intentic: [preflight] checking this device…`,
    `intentic: [claiming-code] redeeming the setup code…`,
    `intentic: [pulling-image] pulling sandbox image ghcr.io/intentic/sandbox:stable (first run can take a minute)…`,
    `error getting credentials - err: exec: "docker-credential-desktop.exe": executable file not found in $PATH, out: \`\``,
    `intentic: pull failed but the image exists locally — using the local copy.`,
    `intentic: [starting-sandbox] starting sandbox…`,
    `intentic: The credentials sandbox-bedc615644c3 stores are encrypted at rest from now on, with a key made for it.`,
    `intentic: [waiting-health] waiting for the sandbox daemon to come up…`,
];
const read = (lines: readonly string[]) => lines.reduce((state, text, at) => advance(state, { kind: `line`, text }, at * 1_000), startProgress(machinePlan(), 0));

describe(`a sandbox being set up on a connected computer`, () => {
    it(`stands on the step ic last named, saying what ic says it is doing, and ignores the rest of the output`, () => {
        const view = setupRunView(read(RUN), 8_000);
        expect(view).toMatchObject({ status: `running`, stage: `waiting-health`, detail: `waiting for the sandbox daemon to come up…` });
        expect(view.measured).toBeGreaterThan(0);
        expect(view.measured).toBeLessThan(1);
        expect(view.remaining).toMatch(/left$/);
    });

    it(`keeps the step it stopped on, and where the bar stood, once it ends short`, () => {
        const running = read(RUN);
        const view = setupRunView(advance(running, { kind: `exit`, ok: false }, 9_000), 9_000);
        expect(view).toMatchObject({ status: `stopped`, stage: `waiting-health`, detail: undefined, remaining: undefined });
        expect(view.measured).toBe(running.percent / 100);
    });
});
