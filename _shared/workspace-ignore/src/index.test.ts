import { createIgnoreScope, passMatchers, scannerPruneGlobs } from "./index.js";

test.each([
    ["node_modules", true, true],
    ["app/__pycache__", true, true],
    ["repo/.git", true, true],
    // A git pointer file (worktree, submodule) has to travel in a portability bundle; a search leaves it out by itself.
    ["repo/.git", false, false],
    // A browser login's profile, but not what the browsing produced, which is meant to be opened.
    [".intentic/local/browser/reddit/Default/Cookies", false, true],
    [".intentic/records/artifacts/browser/page.png", false, false],
    [".intentic/config/automations.json", false, false],
    // The reference shelf is the workspace's own refs/ alone.
    ["refs/react/packages/scheduler.js", false, true],
    ["refs\\react\\index.js", false, true],
    ["myrepo/refs", true, false],
    ["refactor/src/main.ts", false, false],
    // Agent worktrees, only directly under .claude.
    ["repo/.claude/worktrees/fix/src/land.ts", false, true],
    ["repo/.claude/skills", true, false],
    ["repo/worktrees/main", true, false],
    // No security floor, and ambiguous names are left to .gitignore.
    ["repo/.env", false, false],
    ["repo/build", true, false],
])("with no .gitignore, %s (folder: %p) is ignored: %p", (path, isDir, ignored) => {
    expect(createIgnoreScope().isIgnored(path.split("/").at(-1) ?? "", path, isDir)).toBe(ignored);
});

test("a content scanner prunes the same subtrees, the reference shelf only at the root, and with ignored files asked for only .git", () => {
    expect(scannerPruneGlobs(false)).toEqual(expect.arrayContaining(["!**/node_modules", "!**/.git", "!/refs", "!**/.claude/worktrees"]));
    expect(scannerPruneGlobs(false)).not.toContain("!**/refs");
    expect(scannerPruneGlobs(true)).toEqual(["!**/.git"]);
});

test("a directory's rules reach its own subtree and not a sibling whose name starts the same", () => {
    const scope = createIgnoreScope().layer("", "*.log\n").layer("app", "*.tmp\n!keep.log\n");
    expect(scope.isIgnored("x.tmp", "app/src/x.tmp", false)).toBe(true);
    expect(scope.isIgnored("x.tmp", "apps/src/x.tmp", false)).toBe(false);
    expect(scope.isIgnored("keep.log", "app/keep.log", false)).toBe(false);
    expect(scope.isIgnored("keep.log", "apps/keep.log", false)).toBe(true);
    expect(scope.isIgnored("app", "app", true)).toBe(false);
});

// A scope held across passes (the resident tree's) keeps the rules' text, not their matchers: a matcher remembers every
// path it answered, so releasing a pass must leave no matcher behind, and the held scope must still answer alike.
test("a scope held past its pass compiles its rules again once the pass is released", () => {
    const pass = passMatchers();
    const scope = createIgnoreScope(pass.matchers).layer("", "*.log\n");
    const before = pass.matchers("*.log\n");
    expect(scope.isIgnored("x.log", "app/x.log", false)).toBe(true);
    expect(pass.matchers("*.log\n")).toBe(before);
    pass.release();
    expect(pass.matchers("*.log\n")).not.toBe(before);
    expect(scope.isIgnored("x.log", "app/x.log", false)).toBe(true);
});
