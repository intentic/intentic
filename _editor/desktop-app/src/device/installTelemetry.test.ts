import type { RunEvent } from "../desktop";
import { failureLine, homeOf, runReason, scrubReason, stopBlock } from "./installTelemetry";

// Why a failed run failed: whole for the person who ran it, and in words fit to send.
const ended = (why: string | undefined, stopped = false): RunEvent => ({ kind: `exit`, run: `setup`, code: 1, ok: false, why, stopped });

it(`reads its stop's headline, else its last word, else nothing`, () => {
    expect(failureLine([ended(`the setup code is invalid or expired.\nfix:     copy a fresh command.`, true)])).toBe(
        `error: the setup code is invalid or expired.`,
    );
    expect(failureLine([ended(`connect.ps1 : Docker Desktop could not be started`)])).toBe(`connect.ps1 : Docker Desktop could not be started`);
    expect(failureLine([ended(undefined)])).toBeUndefined();
    expect(failureLine([])).toBeUndefined();
});

it(`knows the home folder by the run's own transcript`, () => {
    expect(homeOf(`C:\\Users\\Ann Smith\\.intentic\\logs\\desktop-setup-20261008-101500.log`)).toBe(`C:\\Users\\Ann Smith`);
    expect(homeOf(`/home/ann/.intentic/logs/desktop-setup.log`)).toBe(`/home/ann`);
    expect(homeOf(`/tmp/intentic-desktop-setup.log`)).toBeUndefined();
    expect(homeOf(undefined)).toBeUndefined();
});

it(`is sent without the home folder, the account, an address or the code, and short`, () => {
    const home = `C:\\Users\\Ann Smith`;
    expect(scrubReason(`it did not answer. Details: c:\\users\\ann smith\\.intentic\\machine.log`, { home })).toBe(
        `it did not answer. Details: ~\\.intentic\\machine.log`,
    );
    expect(scrubReason(`Ann Smith does not have permission`, { home })).toBe(`<user> does not have permission`);
    expect(scrubReason(`signed in as ann.smith@example.com on code k7Q2xPz9`, { code: `k7Q2xPz9` })).toBe(`signed in as <email> on code <code>`);
    // A home the run's transcript did not name is still taken out, up to its next separator.
    expect(scrubReason(`could not read C:\\Users\\bob\\x.json or /home/eve/.config`, {})).toBe(`could not read ~\\x.json or ~/.config`);
    expect(scrubReason(`one\n  two ${`x`.repeat(400)}`, {})).toMatch(/^one two x+…$/u);
    expect(scrubReason(`x`.repeat(400), {})).toHaveLength(300);
});

/* A recreate that failed inside ic (2026-11-20): its workspace read only "recreate.ps1 exited with status 1". */
it(`shows a stop whole, and tells the funnel its headline without the account its log path names`, () => {
    const why = `Nothing changed: no approved environment could be read.\nproblem: Docker said no.\nfix:     approve the proposal first.`;
    expect(stopBlock([ended(why, true)])).toBe(why);
    expect(stopBlock([ended(undefined)])).toBeUndefined();
    expect(runReason([ended(why, true)])).toBe(`error: Nothing changed: no approved environment could be read.`);
    expect(runReason([ended(`could not write C:\\Users\\Ann\\AppData\\x for Ann`, true)])).toBe(`error: could not write ~\\AppData\\x for <user>`);
});
