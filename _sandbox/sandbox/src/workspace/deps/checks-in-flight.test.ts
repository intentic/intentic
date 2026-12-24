import { checkRunningIn, isBuildOutputPath, markCheckRunning } from "./checks-in-flight.js";

test.each([
    ["extensions/saldeo", "extensions/saldeo", ["extensions/sal", "root"]],
    ["", "root", ["app"]],
    ["intentic/_editor/web", "intentic", ["inten", "root"]],
])("a check in %j marks the repo it runs in and no other, until its last release", (dir, repo, others) => {
    const first = markCheckRunning(dir);
    const second = markCheckRunning(dir);
    expect([checkRunningIn(repo), ...others.map(checkRunningIn)]).toEqual([true, ...others.map(() => false)]);
    first();
    expect(checkRunningIn(repo)).toBe(true);
    second();
    expect(checkRunningIn(repo)).toBe(false);
});

test("build output is a whole path segment, so a file merely named after one is the owner's work", () => {
    expect(["dist/bin/tool", "packages/ui/node_modules/left-pad/index.js", "src/dist.ts", "src/distributed/queue.ts"].map(isBuildOutputPath)).toEqual([true, true, false, false]);
});
