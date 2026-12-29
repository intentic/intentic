import { commandFolder } from "./command-folder.js";
import { JS_SUBJECT, vendorSubject } from "./command-guard.js";

const BASH = vendorSubject("Bash");

test.each<[string, string, string | undefined, string | undefined]>([
    ["its call's own", "npm publish", "/srv/b", "/srv/b"],
    ["else the turn's", "npm publish", undefined, "/srv/a"],
    ["a relative one against the turn's", "npm publish", "../b/", "/srv/b"],
    ["one it goes to first, wherever the shell stands", "cd /srv/b && npm publish 2>&1 | tail -5", "/srv/c", "/srv/b"],
    ["quoted", `cd "/srv/my app" && npm publish`, "/srv/c", "/srv/my app"],
    // Whatever these run after a `cd` that fails runs in the shell's own folder.
    ["not one a later step does without", "cd /srv/b && make; npm publish", "/srv/c", "/srv/c"],
    ["or runs instead", "cd /srv/b && make || npm publish", "/srv/c", "/srv/c"],
    ["or in the background", "cd /srv/b && make & npm publish", "/srv/c", "/srv/c"],
    ["or on a line of its own", "cd /srv/b && make\nnpm publish", "/srv/c", "/srv/c"],
    ["nor one that is relative, or that the shell has still to read", "cd b && npm publish", "/srv/c", "/srv/c"],
    ["as a variable is", "cd /srv/$APP && npm publish", "/srv/c", "/srv/c"],
])("a command's folder is %s", (_what, program, cwd, folder) => {
    expect(commandFolder(program, BASH, { cwd }, "/srv/a")).toBe(folder);
});

test("a script's is the turn's wherever the shell stands, and with no turn's folder only what the call names is known", () => {
    expect(commandFolder("await run()", JS_SUBJECT, { cwd: "/srv/b" }, "/srv/a")).toBe("/srv/a");
    expect(commandFolder("npm publish", BASH, { cwd: "/srv/b" }, undefined)).toBe("/srv/b");
    expect(commandFolder("npm publish", BASH, undefined, undefined)).toBeUndefined();
});
