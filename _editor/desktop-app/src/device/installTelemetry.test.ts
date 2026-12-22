import type { RunEvent } from "../desktop";
import { failureLine, homeOf, runReason, scrubReason, stopBlock } from "./installTelemetry";

// Why a failed run failed: whole for the person who ran it, and in words fit to send.

const step = (phase: string): RunEvent => ({ kind: `line`, run: `setup`, stream: `stdout`, text: `intentic: [${phase}] going` });
const ended = (why: string | undefined, stopped = false): RunEvent => ({ kind: `exit`, run: `setup`, code: 1, ok: false, why, stopped });

describe(`why a run failed`, () => {
    it(`is what the app read off the run: its stop's headline, else its last word, else nothing`, () => {
        expect(failureLine([step(`claiming-code`), ended(`the setup code is invalid or expired.\nfix:     copy a fresh command.`, true)])).toBe(
            `error: the setup code is invalid or expired.`,
        );
        expect(failureLine([ended(`connect.ps1 : Docker Desktop could not be started`)])).toBe(`connect.ps1 : Docker Desktop could not be started`);
        expect(failureLine([ended(undefined)])).toBeUndefined();
        expect(failureLine([step(`claiming-code`)])).toBeUndefined();
    });

    it(`knows the home folder by the run's own transcript`, () => {
        expect(homeOf(`C:\\Users\\Ann Smith\\.intentic\\logs\\desktop-setup-20261008-101500.log`)).toBe(`C:\\Users\\Ann Smith`);
        expect(homeOf(`/home/ann/.intentic/logs/desktop-setup.log`)).toBe(`/home/ann`);
        expect(homeOf(undefined)).toBeUndefined();
        expect(homeOf(`/tmp/intentic-desktop-setup.log`)).toBeUndefined();
    });

    it(`is sent without the home folder, the account, an address or the code, and short`, () => {
        const home = `C:\\Users\\Ann Smith`;
        expect(
            scrubReason(`intentic-launch.exe did not answer. Details: c:\\users\\ann smith\\.intentic\\machine\\machine.log`, { home }),
        ).toBe(`intentic-launch.exe did not answer. Details: ~\\.intentic\\machine\\machine.log`);
        expect(scrubReason(`Ann Smith does not have permission to use Docker on this PC yet.`, { home })).toBe(
            `<user> does not have permission to use Docker on this PC yet.`,
        );
        expect(scrubReason(`signed in as ann.smith@example.com on code k7Q2xPz9`, { code: `k7Q2xPz9` })).toBe(`signed in as <email> on code <code>`);
        // A home the run's transcript did not name is still taken out, up to its next separator.
        expect(scrubReason(`could not read C:\\Users\\bob\\x.json or /home/eve/.config`, {})).toBe(`could not read ~\\x.json or ~/.config`);
        const long = scrubReason(`error: ${`x`.repeat(400)}\n\n  and more`, {});
        expect(long).toHaveLength(300);
        expect(long.endsWith(`…`)).toBe(true);
        expect(scrubReason(`one\n  two`, {})).toBe(`one two`);
    });
});

/* A RECREATE THAT FAILED INSIDE ic: recreate.ps1 fetched ic, handed over, and ic stopped (2026-11-20, whose workspace
read only "recreate.ps1 exited with status 1" and whose event blamed the download). */
describe(`why a recreate failed`, () => {
    const why = [
        `Nothing changed: no approved environment could be read from the sandbox.`,
        `problem: Docker said: Error response from daemon: Could not find the file /work/.intentic/local/environment.approved.Dockerfile`,
        `fix:     approve the proposal on the Environment card first, or fix what Docker reported.`,
    ].join(`\n`);
    const recreate = [step(`running-ic`), ended(why, true)];

    it(`shows the workspace ic's stop whole, headline and what to do, not the script's exit status`, () => {
        expect(stopBlock(recreate)).toBe(why);
        expect(stopBlock([ended(undefined)])).toBeUndefined();
    });

    it(`tells the funnel the headline, without the account its log path names`, () => {
        expect(runReason(recreate)).toBe(`error: Nothing changed: no approved environment could be read from the sandbox.`);
        expect(runReason([ended(`could not write C:\\Users\\Ann\\AppData\\Local\\Temp\\x for Ann`, true)])).toBe(
            `error: could not write ~\\AppData\\Local\\Temp\\x for <user>`,
        );
        expect(runReason([ended(undefined)])).toBeUndefined();
    });
});
