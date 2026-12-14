import { type BackupPosition, decideSend, retryDelay, type SendSituation, settingsKey } from "./backup-schedule.js";

// When a repository is sent: every rule of the scheduler, without git.

const AHEAD: BackupPosition = { branch: "main", detached: false, unborn: false, remote: "origin", upstream: "origin/main", ahead: 2, behind: 0, head: "c2" };
const KEY = "settings-1";

const situation = (over: Partial<SendSituation> = {}): SendSituation => ({ handsOff: true, trigger: "quiet", position: AHEAD, settings: KEY, now: 1_000, ...over });

test("hands-off sends a branch ahead of its upstream on every trigger, and publishes one that tracks nothing", () => {
    for (const trigger of ["quiet", "boot", "follow", "retry", "settings", "landed", "press"] as const) {
        expect(decideSend(situation({ trigger }))).toEqual({ send: true, publish: false });
    }
    const unpublished = { ...AHEAD, upstream: undefined, ahead: 0 };
    expect(decideSend(situation({ position: unpublished }))).toEqual({ send: true, publish: true });
});

test("hands-on sends only at the rule's moment and on a press, and never publishes by itself", () => {
    for (const trigger of ["quiet", "boot", "follow", "retry", "settings"] as const) {
        expect(decideSend(situation({ handsOff: false, trigger }))).toEqual({ send: false, why: "manual" });
    }
    expect(decideSend(situation({ handsOff: false, trigger: "landed" }))).toEqual({ send: true, publish: false });
    const unpublished = { ...AHEAD, upstream: undefined };
    expect(decideSend(situation({ handsOff: false, trigger: "landed", position: unpublished }))).toEqual({ send: false, why: "not-published" });
    expect(decideSend(situation({ handsOff: false, trigger: "press", position: unpublished }))).toEqual({ send: true, publish: true });
});

test("nothing to send, nowhere to send it, or no branch to send skips whoever asks", () => {
    expect(decideSend(situation({ trigger: "press", position: { ...AHEAD, ahead: 0 } }))).toEqual({ send: false, why: "nothing-to-send" });
    expect(decideSend(situation({ trigger: "press", position: { ...AHEAD, remote: undefined, upstream: undefined } }))).toEqual({ send: false, why: "no-remote" });
    expect(decideSend(situation({ position: { ...AHEAD, branch: undefined, detached: true } }))).toEqual({ send: false, why: "detached" });
    expect(decideSend(situation({ position: { ...AHEAD, branch: undefined, unborn: true, head: undefined } }))).toEqual({ send: false, why: "unborn" });
});

test("a problem that waits for a change holds until a new commit, a settings change or a press", () => {
    for (const kind of ["hook", "auth", "protected", "too-large", "secret", "remote-clash"] as const) {
        const standing = { kind, head: "c2", settings: KEY };
        expect(decideSend(situation({ standing }))).toEqual({ send: false, why: "held" });
        // Its own backoff never applies: a retry trigger is no change either.
        expect(decideSend(situation({ standing, trigger: "retry" }))).toEqual({ send: false, why: "held" });
        expect(decideSend(situation({ standing, position: { ...AHEAD, head: "c3" } }))).toEqual({ send: true, publish: false });
        expect(decideSend(situation({ standing, settings: "settings-2", trigger: "settings" }))).toEqual({ send: true, publish: false });
        expect(decideSend(situation({ standing, trigger: "press" }))).toEqual({ send: true, publish: false });
    }
});

test("a retryable problem waits out its backoff, unless the remote moved, the wait ran out, or someone pressed", () => {
    for (const kind of ["remote-ahead", "unreachable", "other"] as const) {
        const standing = { kind, head: "c2", settings: KEY };
        expect(decideSend(situation({ standing, retryAt: 5_000 }))).toEqual({ send: false, why: "backoff" });
        // A new commit is no reason to think the network or the remote changed.
        expect(decideSend(situation({ standing, retryAt: 5_000, position: { ...AHEAD, head: "c3" } }))).toEqual({ send: false, why: "backoff" });
        expect(decideSend(situation({ standing, retryAt: 5_000, now: 5_000 }))).toEqual({ send: true, publish: false });
        for (const trigger of ["retry", "follow", "press", "landed"] as const) {
            expect(decideSend(situation({ standing, retryAt: 5_000, trigger }))).toEqual({ send: true, publish: false });
        }
    }
});

test("the backoff doubles from two minutes to an hour", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 50].map((failures) => retryDelay(failures) / 60_000)).toEqual([2, 4, 8, 16, 32, 60, 60, 60]);
});

test("only the settings that decide backing up change the key", () => {
    const base = { mode: "hands-off", backupDestination: "branch", followOrigin: true };
    expect(settingsKey(base, true)).toBe(settingsKey({ ...base }, true));
    expect(settingsKey(base, true)).not.toBe(settingsKey({ ...base, backupDestination: "pull-request" }, true));
    expect(settingsKey(base, true)).not.toBe(settingsKey({ ...base, mode: "hands-on" }, true));
    expect(settingsKey(base, true)).not.toBe(settingsKey(base, false));
});
