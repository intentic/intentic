import { literalPathspecs, pathspecArgs } from "./pathspecs.js";
import { GIT_GLOBAL_ARGS, gitCommandLabel } from "./runner.js";

// Pins that literalPathspecs marks every arg after `--` literal, since git wildmatches raw paths (`report[1].txt`
// matches `report1.txt`); the real git behavior is pinned in changes.integration.test.ts.

test("every argument after the pathspec separator is marked literal", () => {
    expect(literalPathspecs(["checkout", "-q", "-f", "HEAD", "--", "report[1].txt", "b.txt"])).toEqual([
        "checkout",
        "-q",
        "-f",
        "HEAD",
        "--",
        ":(literal)report[1].txt",
        ":(literal)b.txt",
    ]);
});

// A name that only looks like magic is still a name; the tree's top and an attribute selection are the caller's words.
test("the tree's top and a selection by attribute pass as written, and nothing else does", () => {
    expect(literalPathspecs(["diff", "a", "b", "--", ":/", ":(exclude,attr:merge=derived)", ":(attr:merge=derived)"])).toEqual([
        "diff",
        "a",
        "b",
        "--",
        ":/",
        ":(exclude,attr:merge=derived)",
        ":(attr:merge=derived)",
    ]);
    expect(literalPathspecs(["diff", "--", ":(glob)*.ts", ":/x", "(attr:x)"])).toEqual(["diff", "--", ":(literal):(glob)*.ts", ":(literal):/x", ":(literal)(attr:x)"]);
});

// Git's preload threads race on attribute lookups (pathspecs.ts): a command selecting by attribute runs without them, and
// nothing else changes, not even a path that merely reads like an attribute selection.
test("a pathspec that selects by attribute turns git's index preload off, and only such a pathspec does", () => {
    expect(pathspecArgs(["diff", "--name-only", "HEAD", "--", ":(attr:merge=derived)"])).toEqual([
        "-c",
        "core.preloadIndex=false",
        "diff",
        "--name-only",
        "HEAD",
        "--",
        ":(attr:merge=derived)",
    ]);
    expect(pathspecArgs(["diff", "HEAD", "--", ":/", ":(exclude,attr:merge=derived)"])).toEqual([
        "-c",
        "core.preloadIndex=false",
        "diff",
        "HEAD",
        "--",
        ":/",
        ":(exclude,attr:merge=derived)",
    ]);
    expect(pathspecArgs(["diff", "HEAD", "--", "(attr:x)", "a.txt"])).toEqual(["diff", "HEAD", "--", ":(literal)(attr:x)", ":(literal)a.txt"]);
    expect(pathspecArgs(["log", "--grep", ":(attr:x)"])).toEqual(["log", "--grep", ":(attr:x)"]);
});

// An option merely starting with `--` (not equal to it) is not the separator, e.g. `--cached`, `--ignore-unmatch`.
test("a long option is not the separator", () => {
    expect(literalPathspecs(["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", "a.txt"])).toEqual([
        "rm",
        "-r",
        "-q",
        "--cached",
        "--ignore-unmatch",
        "--",
        ":(literal)a.txt",
    ]);
});

test("args with no separator, and a separator with nothing after it, are left exactly as they were", () => {
    const noSeparator = ["status", "--porcelain=v2", "-z", "-uall"];
    expect(literalPathspecs(noSeparator)).toEqual(noSeparator);
    const trailing = ["diff", "HEAD", "--"];
    expect(literalPathspecs(trailing)).toEqual(trailing);
});

// Treat only the final `--` as git's separator.
test("a commit message that looks like the separator does not become one", () => {
    expect(literalPathspecs(["commit", "-q", "--only", "-m", "--", "--", "notes.md"])).toEqual([
        "commit",
        "-q",
        "--only",
        "-m",
        "--",
        "--",
        ":(literal)notes.md",
    ]);
});

// update-index takes literal filenames after `--`, not pathspecs; `:(literal)a.txt` would silently match nothing and
// exit 0, leaving the gitlink tracked.
test("plumbing that takes filenames rather than pathspecs is left alone", () => {
    const untrack = ["update-index", "--force-remove", "--", "nested/repo"];
    expect(literalPathspecs(untrack)).toEqual(untrack);
    // Includes `-c` global pairs ahead of the verb, since the verb is read past those first.
    const withGlobals = ["-c", "core.fileMode=false", "update-index", "--force-remove", "--", "nested/repo"];
    expect(literalPathspecs(withGlobals)).toEqual(withGlobals);
});

// --literal-pathspecs is global to the process; git's own commands build pathspecs internally, so it would break
// something like `git stash push --include-untracked`.
test("the global args carry no process-wide pathspec flag", () => {
    expect(GIT_GLOBAL_ARGS).not.toContain("--literal-pathspecs");
});

// A host crash keeps a file's name and size and loses its bytes unless git synced it (durability.ts).
test("every git the runner starts syncs what it writes, and runs no hook or fsmonitor a repository names", () => {
    expect(GIT_GLOBAL_ARGS).toEqual([
        "--no-optional-locks",
        "-c",
        "core.fileMode=false",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.fsync=all",
        "-c",
        "core.fsyncMethod=batch",
    ]);
});

// The daemon's slow-git log names commands by this label, so a credential anywhere in argv must not survive it.
test("a command's label drops every -c value and a URL's credentials, keeping the subcommand", () => {
    expect(gitCommandLabel(["-c", "http.extraheader=Authorization: Basic c2VjcmV0", "clone", "https://example.com/x.git", "x"])).toBe(
        "clone https://example.com/x.git x",
    );
    expect(
        gitCommandLabel([
            "-c",
            "http.lowSpeedLimit=1000",
            "-c",
            "http.lowSpeedTime=30",
            "ls-remote",
            "--symref",
            "https://user:ghp_secret@example.com/x.git",
        ]),
    ).toBe("ls-remote --symref https://example.com/x.git");
    expect(gitCommandLabel(["status", "--porcelain", "--", "a.ts", "b.ts"])).toBe("status --porcelain --");
});
