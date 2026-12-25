import { type BackupPosition, decideSend, retryDelay, type SendSituation, type SendTrigger, settingsKey } from "./backup-schedule.js";

// When a repository is sent: every rule of the scheduler, without git.

const AHEAD: BackupPosition = { branch: "main", detached: false, unborn: false, remote: "origin", upstream: "origin/main", ahead: 2, behind: 0, head: "c2" };
const UNPUBLISHED: BackupPosition = { ...AHEAD, upstream: undefined };
const NEW_COMMIT: BackupPosition = { ...AHEAD, head: "c3" };

// "send", "publish", or why not.
const decide = (over: Partial<SendSituation> = {}): string => {
    const decision = decideSend({ handsOff: true, trigger: "quiet", position: AHEAD, settings: "s1", now: 1_000, ...over });
    return decision.send ? (decision.publish ? "publish" : "send") : decision.why;
};

test.each([
    ["quiet", "manual"],
    ["boot", "manual"],
    ["follow", "manual"],
    ["retry", "manual"],
    ["settings", "manual"],
    ["landed", "send"],
    ["press", "send"],
] as const)("hands-off sends on %s; hands-on answers %s", (trigger, handsOn) => {
    expect([decide({ trigger }), decide({ handsOff: false, trigger })]).toEqual(["send", handsOn]);
});

test("a branch that tracks nothing is published hands-off or by a press, never by a hands-on sandbox itself", () => {
    expect(decide({ position: UNPUBLISHED })).toBe("publish");
    expect(decide({ handsOff: false, position: UNPUBLISHED, trigger: "landed" })).toBe("not-published");
    expect(decide({ handsOff: false, position: UNPUBLISHED, trigger: "press" })).toBe("publish");
});

test.each([
    ["nothing-to-send", { ...AHEAD, ahead: 0 }],
    ["no-remote", { ...UNPUBLISHED, remote: undefined }],
    ["detached", { ...AHEAD, branch: undefined, detached: true }],
    ["unborn", { ...AHEAD, branch: undefined, unborn: true, head: undefined }],
] as const)("%s skips even a press", (why, position) => {
    expect(decide({ trigger: "press", position })).toBe(why);
});

test.each(["hook", "auth", "protected", "too-large", "secret", "remote-clash"] as const)("%s holds until a new commit, a settings change or a press", (kind) => {
    const standing = { kind, head: "c2", settings: "s1" };
    expect([decide({ standing }), decide({ standing, trigger: "retry" })]).toEqual(["held", "held"]);
    expect([decide({ standing, position: NEW_COMMIT }), decide({ standing, settings: "s2" }), decide({ standing, trigger: "press" })]).toEqual(["send", "send", "send"]);
});

test.each(["remote-ahead", "unreachable", "other"] as const)("%s waits out its backoff, unless the remote moved, the wait ran out, or someone pressed", (kind) => {
    const waiting = { standing: { kind, head: "c2", settings: "s1" }, retryAt: 5_000 };
    // A new commit is no reason to think the network or the remote changed.
    expect([decide(waiting), decide({ ...waiting, position: NEW_COMMIT }), decide({ ...waiting, now: 5_000 })]).toEqual(["backoff", "backoff", "send"]);
    const goes: SendTrigger[] = ["retry", "follow", "press", "landed"];
    expect(goes.map((trigger) => decide({ ...waiting, trigger }))).toEqual(goes.map(() => "send"));
});

test("the backoff doubles from two minutes to an hour", () => {
    expect([1, 2, 5, 6, 50].map((failures) => retryDelay(failures) / 60_000)).toEqual([2, 4, 32, 60, 60]);
});

test("each setting that decides backing up changes the key", () => {
    const base = { mode: "hands-off", backupDestination: "branch", followOrigin: true };
    const keys = [settingsKey(base, true), settingsKey({ ...base, backupDestination: "pull-request" }, true), settingsKey({ ...base, mode: "hands-on" }, true), settingsKey(base, false)];
    expect(new Set(keys).size).toBe(4);
});
