import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { assertPath, assertScope, rootsOf, ScopeError, withinRoots } from "./policy.js";
import { grantWith } from "./device-testing.js";

test("roots are one per line, absolute, with ~ expanded; none declared means the home directory", () => {
    expect(rootsOf(grantWith("agent"))).toEqual([resolve(homedir())]);
    const roots = rootsOf(grantWith("agent", { roots: `/srv/app\n\n  ~/projects  \nnot-absolute` }));
    expect(roots).toEqual([resolve("/srv/app"), resolve(join(homedir(), "projects"))]);
});

// The owner narrowed the device and wrote it in a form this machine cannot resolve: that must never read as "nothing
// declared", which is the widest grant there is.
test("declared roots none of which is a full path confine to no folder, not to the home directory", async () => {
    const unusable = grantWith("agent", { roots: `projects\nDocuments/work` });
    expect(rootsOf(unusable)).toEqual([]);
    await expect(assertPath(join(homedir(), "projects", "notes.txt"), unusable, "read")).rejects.toThrow(ScopeError);
});

test.each([
    ["/home/me", true],
    ["/home/me/projects/../notes.txt", true],
    // The trap a naive startsWith falls into.
    ["/home/meeting/file.txt", false],
    ["/home/me/../../etc/passwd", false],
])("%s inside /home/me: %p", (path, inside) => {
    expect(withinRoots(path, ["/home/me"])).toBe(inside);
});

test("a switch that is off is refused by the name on the card, whichever others are on", () => {
    expect(() => assertScope(grantWith("agent", { shell: "off" }), "shell")).toThrow(/Run commands/);
    expect(() => assertScope(grantWith("agent"), "shell")).not.toThrow();
});
