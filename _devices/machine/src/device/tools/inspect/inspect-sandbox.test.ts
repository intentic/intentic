import { icInspectArgs } from "./inspect-sandbox.js";

// inspect_sandbox runs only reads, and the same list `ic sandbox inspect` holds them to (_hosts/ic/src/sandbox/inspect.blood
// tests the same cases on that side): a refusal here is said before ic is asked.

// Words stay whole (argv, never a shell's line to split) and go after a `--`, so a leading flag stays the command's.
test.each([
    ["agents", ["show", "glad-falcon-puep", "--transcript", "--last", "40"]],
    ["agents", ["find", "it's; rm -rf /"]],
    ["agents", ["--help"]],
    ["diagnostics", ["timeline", "glad-falcon-puep"]],
    // Only starts like the refused --on and --out.
    ["agents", ["find", "--online"]],
    ["diagnostics", ["errors", "--output"]],
] as const)("%s %j is read as asked", (command, args) => {
    expect(icInspectArgs("work", command, args)).toEqual(["sandbox", "inspect", "work", command, "--", ...args]);
});

test.each([
    ["agents", ["message", "x"], /does not run agents message: it only reads\. Allowed: agents ls, show/],
    ["agents", ["delegate", "x"], /does not run agents delegate/],
    // One command's read is not the other's, a flag first is not a verb, and help takes nothing after it.
    ["agents", ["timeline", "x"], /does not run agents timeline/],
    ["agents", ["--json", "ls"], /does not run agents --json/],
    ["agents", ["--help", "message"], /--help takes nothing after it/],
    ["agents", [], /its first argument is the verb/],
    ["diagnostics", [""], /its first argument is the verb/],
    ["agents", ["show", "x", "--on=work"], /does not take --on/],
    ["agents", ["find", "--", "--on"], /does not take --on/],
    ["agents", ["bundle", "x", "--out", "/tmp/x.json"], /does not take --out/],
    ["agents", ["bundle", "x", "--out=/tmp/x.json"], /does not take --out/],
] as const)("%s %j is refused", (command, args, refusal) => {
    expect(() => icInspectArgs("work", command, args)).toThrow(refusal);
});

test.each(["--help", "-x", "", "../x", "a/b", "a b"])("the slug %p, which ic would read as a flag or a path, is refused", (slug) => {
    expect(() => icInspectArgs(slug, "agents", ["ls"])).toThrow("is not a sandbox slug");
});
