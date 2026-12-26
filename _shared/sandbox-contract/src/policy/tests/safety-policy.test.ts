import { hardRuleClasses } from "../safety-policy.js";

// The one thing nobody can argue with: a class added here is one an owner can never decide about for themselves, and one
// dropped is a wiped disk nobody was asked about.
test("a person is always asked about a wiped disk, and on a device about any recursive delete or container data too", () => {
    expect([...hardRuleClasses("sandbox")]).toEqual(["system.destructive"]);
    expect([...hardRuleClasses("device")].toSorted()).toEqual(["container.state", "files.destructive", "system.destructive"]);
});
