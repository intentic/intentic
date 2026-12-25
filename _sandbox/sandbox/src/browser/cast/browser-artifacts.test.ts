import { HISTORY_ROOT, STATE_DIR, WORKSPACE_ROOT } from "@intentic/constants";
import { join } from "node:path";
import { browserOutputDir, placeArtifact, placedNote, screenshotImage, writesFilename } from "./browser-artifacts.js";

const OUTPUT = browserOutputDir(WORKSPACE_ROOT);

// Where a file lands with `taken` already in the output dir.
const place = (filename: string, taken: readonly string[] = []): Promise<string> => {
    const onDisk = new Set(taken.map((name) => join(OUTPUT, name)));
    return placeArtifact(OUTPUT, filename, async (path) => onDisk.has(path));
};

// The whole point: a bare name resolves against the backend's cwd inside @playwright/mcp, which is the owner's main tree.
test.each([
    ["tt-viewport.png", "tt-viewport.png"],
    ["before/nav.png", "before/nav.png"],
    // One that would escape keeps only its basename; so does a worktree's absolute path, which is the main tree's to the backend.
    ["../../escape.png", "escape.png"],
    ["/etc/passwd.png", "passwd.png"],
    [`${WORKSPACE_ROOT}/intentic/docs/report.md`, "report.md"],
    // One that already spells the output dir lands in it, not nested inside it (arena-6hpr, 2026-11-23).
    [`${OUTPUT}/shot.png`, "shot.png"],
    [`${STATE_DIR}/records/artifacts/browser/before/nav.png`, "before/nav.png"],
    [`${HISTORY_ROOT}/worktrees/c1/${STATE_DIR}/records/artifacts/browser/x.png`, "x.png"],
    [`${WORKSPACE_ROOT.slice(1)}/${STATE_DIR}/records/artifacts/browser/x.png`, "x.png"],
])("a model-named file is placed in the output dir, out of every repository: %s", async (filename, expected) => {
    expect(await place(filename)).toBe(join(OUTPUT, expected));
});

// A reused name used to overwrite the earlier shot, so an older transcript showed a newer, unrelated picture.
test("a name earlier files hold takes the next free number, and the note says why", async () => {
    const placed = await place("after.png", ["after.png", "after-2.png"]);
    expect(placed).toBe(join(OUTPUT, "after-3.png"));
    expect(placedNote("after.png", placed, OUTPUT)).toContain(`Saved to ${placed} (an earlier file already has that name)`);
    expect(placedNote("after-3.png", placed, OUTPUT)).toContain(`Saved to ${placed}:`);
    expect(await place(join(OUTPUT, "before/nav"), ["before/nav"])).toBe(join(OUTPUT, "before/nav-2"));
});

test("a tool that writes the file it names is told from one that reads it, and from a page's own", () => {
    const tools = ["browser_take_screenshot", "browser_tool_upstream_adds", "browser_run_code_unsafe", "browser_set_storage_state", "webmcp_export"];
    expect(tools.filter(writesFilename)).toEqual(["browser_take_screenshot", "browser_tool_upstream_adds"]);
});

// The tool's answer is a markdown link relative to the agent's cwd; the chat renders a workspace-root-relative path.
test.each([
    ["../.intentic/records/artifacts/browser/page.png", { type: "image" as const, path: ".intentic/records/artifacts/browser/page.png" }],
    ["../src/index.ts", undefined],
])("a screenshot's answer becomes a picture the chat can render only inside the output dir: %s", (link, image) => {
    expect(screenshotImage(`### Result\n- [Screenshot of viewport](${link})\n`, "/work/myrepo", OUTPUT)).toEqual(image);
});
