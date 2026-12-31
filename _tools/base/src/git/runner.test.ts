import { literalPathspecs, pathspecArgs } from "./pathspecs.js";
import { gitLimitMs } from "./limits.js";
import { GIT_GLOBAL_ARGS, gitCommandLabel } from "./runner.js";

// Git wildmatches a raw path (`report[1].txt` matches `report1.txt`), so what follows the last `--` is marked literal.
test.each<[what: string, args: string[], marked: string[]]>([
    ["every path is literal", ["checkout", "HEAD", "--", "report[1].txt", "b.txt"], ["checkout", "HEAD", "--", ":(literal)report[1].txt", ":(literal)b.txt"]],
    [
        "the tree's top and an attribute selection are the caller's words",
        ["diff", "--", ":/", ":(exclude,attr:merge=derived)", ":(attr:merge=derived)"],
        ["diff", "--", ":/", ":(exclude,attr:merge=derived)", ":(attr:merge=derived)"],
    ],
    [
        "a name that only looks like magic is still a name",
        ["diff", "--", ":(glob)*.ts", ":/x", "(attr:x)"],
        ["diff", "--", ":(literal):(glob)*.ts", ":(literal):/x", ":(literal)(attr:x)"],
    ],
    ["only the last -- separates", ["commit", "--only", "-m", "--", "--", "a.md"], ["commit", "--only", "-m", "--", "--", ":(literal)a.md"]],
    ["no separator", ["status", "--porcelain=v2", "a"], ["status", "--porcelain=v2", "a"]],
    ["nothing after it", ["diff", "HEAD", "--"], ["diff", "HEAD", "--"]],
    // Plumbing takes filenames: `:(literal)a.txt` would silently match nothing and exit 0, leaving the gitlink tracked.
    [
        "plumbing, past its global pairs",
        ["-c", "core.fileMode=false", "update-index", "--force-remove", "--", "nested/repo"],
        ["-c", "core.fileMode=false", "update-index", "--force-remove", "--", "nested/repo"],
    ],
])("pathspecs: %s", (_what, args, marked) => {
    expect(literalPathspecs(args)).toEqual(marked);
});

// Git's preload threads race on attribute lookups and crash it (pathspecs.ts).
test("only a pathspec that selects by attribute turns git's index preload off", () => {
    const off = ["-c", "core.preloadIndex=false"];
    for (const args of [
        ["diff", "HEAD", "--", ":(attr:merge=derived)"],
        ["diff", "HEAD", "--", ":/", ":(exclude,attr:merge=derived)"],
    ]) {
        expect(pathspecArgs(args)).toEqual([...off, ...args]);
    }
    expect(pathspecArgs(["diff", "HEAD", "--", "(attr:x)"])).toEqual(["diff", "HEAD", "--", ":(literal)(attr:x)"]);
    expect(pathspecArgs(["log", "--grep", ":(attr:x)"])).toEqual(["log", "--grep", ":(attr:x)"]);
});

// A host crash keeps a file's name and size and loses its bytes unless git synced it (durability.ts); the hook and
// fsmonitor pins are proved against a real repository in runner.integration.test.ts.
test("every git the runner starts syncs what it writes", () => {
    expect(GIT_GLOBAL_ARGS.join(" ")).toContain("-c core.fsync=all -c core.fsyncMethod=batch");
});

// The daemon's slow-git log names commands by this label, so a credential anywhere in argv must not survive it.
test("a command's label drops every -c value and a URL's credentials", () => {
    expect(gitCommandLabel(["-c", "http.extraheader=Authorization: Basic c2VjcmV0", "ls-remote", "--symref", "https://user:hunter2@example.com/x.git"])).toBe(
        "ls-remote --symref https://example.com/x.git",
    );
});

// The slowest git measured took 111 s, on a machine 20 times over its cores: a limit close to that would end real work.
test("a hung git has a limit far past the slowest one measured, and a transfer or a repack has none", () => {
    const slowest = 111_000;
    expect(gitLimitMs("status", true)).toBeGreaterThan(slowest * 10);
    expect(gitLimitMs("checkout", false)).toBeGreaterThan(slowest * 10);
    for (const verb of ["clone", "fetch", "push", "submodule", "gc", "maintenance", "repack"]) {
        expect(gitLimitMs(verb, false)).toBeUndefined();
    }
});
