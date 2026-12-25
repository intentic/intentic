import { ARTIFACTS_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import { deniedGlobs, isStateDenied } from "./floor.js";

test.each([
    ".intentic/secrets/auth/token.json",
    ".intentic/local/cache/derived/docs/terms.pdf.md",
    ".intentic/records/sessions/claude/projects/-work/a.jsonl",
    // A nested checkout that is itself a workspace.
    "refs/nested-workspace/.intentic/local/cache/code-counts.db",
    // Not declared anywhere: the default is denied, not a free pass.
    ".intentic/undeclared-tomorrow.json",
])("the floor denies %s", (path) => {
    expect(isStateDenied(path)).toBe(true);
});

test.each([
    // The walk must descend to reach the slice below.
    ".intentic",
    ".intentic/config/settings.json",
    ".intentic/config/environment.custom.Dockerfile",
    ".intentic/config/skills/my-skill/SKILL.md",
    ".intentic/config/workspace-extensions/my-ext/index.ts",
    // Git metadata is the liftable ignore layer's.
    "intentic/.git",
])("the floor lets a search reach %s", (path) => {
    expect(isStateDenied(path)).toBe(false);
});

test("told to, it lets through the workspace's own artifacts folder and nothing else of the state", () => {
    const report = `${ARTIFACTS_DIR}audit/report.md`;
    expect(isStateDenied(report)).toBe(true);
    expect(isStateDenied(report, true)).toBe(false);
    // A nested workspace's own, and the records beside it.
    expect(isStateDenied(`refs/nested-workspace/${report}`, true)).toBe(true);
    expect(isStateDenied(".intentic/records/loops.json", true)).toBe(true);
    const lifted = deniedGlobs(false).filter((glob) => !deniedGlobs(true).includes(glob));
    expect(lifted).toEqual([`!**/${ARTIFACTS_DIR.slice(0, -1)}`, `!**/${ARTIFACTS_DIR}attachments`]);
});
