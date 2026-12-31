import { isSource, isTestSupport } from "./subject.ts";

test("code is a source and what only tests load is not, whatever the package is called", () => {
    const paths = [
        "_tools/testing/src/suites/run-record.ts",
        "_editor/web/src/a/B.vue",
        "_tools/base/src/a.test.ts",
        "_sandbox/sandbox/src/testing/daemon.ts",
        "_sandbox/sandbox/src/rules/repo-checks.testing.ts",
        "_tools/base/src/globals.d.ts",
        "_platform/prisma/src/generated/client.ts",
        "_tools/base/README.md",
    ];
    expect(paths.filter(isSource)).toEqual(paths.slice(0, 2));
    expect(paths.filter(isTestSupport)).toEqual(paths.slice(2, 6));
});
