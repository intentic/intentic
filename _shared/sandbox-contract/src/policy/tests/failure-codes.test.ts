import { AgentErrorCodeSchema } from "../../events/agent-events.js";
import { isPrivacyRefusal } from "../../schemas/privacy-egress.js";
import { endsTurn, failureCourseOf, failureFingerprint, failureTraitsOf, failureWhoseOf, repeatsUntilRepaired } from "../failure-codes.js";

test("every refusal the privacy shield names, and no other code, is the privacy kind, turned away at the door", () => {
    const privacy = AgentErrorCodeSchema.options.filter(isPrivacyRefusal);
    expect(privacy.length).toBeGreaterThan(0);
    expect(AgentErrorCodeSchema.options.filter((code) => failureTraitsOf(code)?.kind === "privacy")).toEqual(privacy);
    expect(new Set(privacy.map(failureCourseOf))).toEqual(new Set(["door"]));
});

test("a failure nothing coded is carried on, and a code this build does not know holds nothing", () => {
    expect(failureCourseOf(undefined)).toBe("carry");
    // A plain record lookup would answer the last one with Object.prototype's own member.
    for (const code of ["a-newer-sandbox-code", "constructor"]) {
        expect([failureCourseOf(code), failureTraitsOf(code), repeatsUntilRepaired(code)]).toEqual(["bare", undefined, false]);
    }
});

test("only a runtime's warning about a turn that went on is not its ending", () => {
    expect(AgentErrorCodeSchema.options.filter((code) => !endsTurn(code))).toEqual(["codex-advisory"]);
    expect([endsTurn(undefined), endsTurn("a-newer-sandbox-code")]).toEqual([true, true]);
});

// The user's own failure, twice: bwrap opened other descriptors the second time, and the sentence is still one failure.
test("one failure said twice with different descriptors, pids and suffixes has one fingerprint", () => {
    const bwrap = (upper: number): string =>
        `namespace setup exited 1: bwrap: Can't make overlay mount on (null) with options upperdir=/proc/self/fd/${upper},workdir=/proc/self/fd/${upper + 3},userxattr: Invalid argument`;
    expect(failureFingerprint(undefined, bwrap(6))).toBe(failureFingerprint(undefined, bwrap(7)));
    expect(failureFingerprint(undefined, "sandbox-3fa9c1d2 died at 12:04:31")).toBe(failureFingerprint(undefined, "sandbox-77e0b4aa died at 09:58:02"));
    // Another code, or other words, is another failure.
    expect(failureFingerprint("workspace-broken", bwrap(6))).not.toBe(failureFingerprint(undefined, bwrap(6)));
    expect(failureFingerprint(undefined, "the runtime died")).not.toBe(failureFingerprint(undefined, "the session file is corrupt"));
});

// A failure nobody named is the one most worth looking into, so it is never filed as somebody else's.
test("a failure nothing coded, or coded by a newer build, is ours until it is named", () => {
    expect([failureWhoseOf(undefined), failureWhoseOf("a-newer-sandbox-code"), failureWhoseOf("constructor")]).toEqual(["ours", "ours", "ours"]);
    expect([failureWhoseOf("workspace-broken"), failureWhoseOf("provider-outage"), failureWhoseOf("key-refused")]).toEqual(["ours", "provider", "theirs"]);
});
