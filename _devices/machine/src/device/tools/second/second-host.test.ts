import { grantWith } from "../../device-testing.js";
import { secondRun, secondStep } from "./second-host.js";

const SLUG = "sandbox-850b3ad46a90";

// The argv each step runs is the whole interface to ic (its sandbox/second.blood), so it is pinned here.
test("each step is one ic run, and what the other computer sealed goes on its stdin", () => {
    expect(secondRun(SLUG, { step: "key" })).toEqual({ args: ["sandbox", "second", "key", SLUG, "--json"] });
    expect(secondRun(SLUG, { step: "give", peer: "-AbC" })).toEqual({ args: ["sandbox", "second", "give", SLUG, "--peer=-AbC", "--json"] });
    expect(secondRun(SLUG, { step: "take", sealed: "c2VhbGVk" })).toEqual({
        args: ["sandbox", "second", "take", SLUG, "--sealed", "-", "--json"],
        input: "c2VhbGVk",
    });
    expect(secondRun(SLUG, { step: "take", sealed: "c2VhbGVk", place: "E:\\Backups" })).toEqual({
        args: ["sandbox", "second", "take", SLUG, "--sealed", "-", "--place=E:\\Backups", "--json"],
        input: "c2VhbGVk",
    });
});

test("a step that lacks what it carries, or names no sandbox, is refused before anything runs", async () => {
    expect(secondRun(SLUG, { step: "give" })).toContain("the other computer's key");
    expect(secondRun(SLUG, { step: "take" })).toContain("sealed");
    expect(secondRun("../x", { step: "key" })).toContain("not a sandbox name");
    await expect(secondStep(SLUG, undefined, grantWith(["sandboxes"]), () => undefined)).rejects.toThrow("Nothing was changed");
    await expect(secondStep(SLUG, { step: "key" }, grantWith(), () => undefined)).rejects.toThrow("Manage sandboxes on this device");
});
