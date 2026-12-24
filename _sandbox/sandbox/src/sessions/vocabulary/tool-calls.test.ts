import { WORKSPACE_ROOT } from "@intentic/constants";
import { homedir } from "node:os";
import { browserOutputDir } from "../../browser/cast/browser-artifacts.js";
import { editDiffContent, resultContent, TOOL_INPUT_CHARS, toolDescription, toolInput, toolLocations } from "./tool-calls.js";

const CWD = WORKSPACE_ROOT;
const OUTPUT = browserOutputDir(WORKSPACE_ROOT);

test.each([
    [{ file_path: "/work/app/src/a.ts" }, [{ path: "app/src/a.ts" }]],
    [{ filePath: "docs/readme.md" }, [{ path: "docs/readme.md" }]],
    [{ file_path: "/work/a.ts", offset: 42 }, [{ path: "a.ts", line: 42 }]],
    [{ file_path: "/work/a.ts", offset: 0 }, [{ path: "a.ts" }]],
    // The routes cannot address a path outside the workspace.
    [{ file_path: "/etc/passwd" }, undefined],
    [{ file_path: "../outside.ts" }, undefined],
    [{ command: "ls" }, undefined],
])("toolLocations of %j", (input, locations) => {
    expect(toolLocations(input, CWD)).toEqual(locations);
});

// A `~/.claude/...` path looks like an escape and is not: those stores are symlinked onto the workspace volume, so the
// CLI's plan is an ordinary workspace file the card can open.
test("toolLocations resolves the SDK's own stores onto the workspace they are linked into", () => {
    expect(toolLocations({ file_path: `${homedir()}/.claude/plans/wiggly-spring.md` }, CWD)).toEqual([
        { path: ".intentic/records/sessions/claude/plans/wiggly-spring.md" },
    ]);
    // Not every ~/.claude entry is linked: skills and settings are image-baked and container-local.
    expect(toolLocations({ file_path: `${homedir()}/.claude/skills/iq/SKILL.md` }, CWD)).toBeUndefined();
    expect(toolLocations({ file_path: `${homedir()}/.claude/settings.json` }, CWD)).toBeUndefined();
});

test.each([
    ["Edit", { file_path: "/work/a.ts", old_string: "foo", new_string: "bar" }, { path: "a.ts", oldText: "foo", newText: "bar" }],
    ["Edit", { filePath: "b.ts", oldString: "x", newString: "y" }, { path: "b.ts", oldText: "x", newText: "y" }],
    // OpenCode 2 names the file `path`.
    ["Edit", { path: "c.ts", oldString: "p", newString: "q" }, { path: "c.ts", oldText: "p", newText: "q" }],
    ["Write", { path: "d.ts", content: "new" }, { path: "d.ts", newText: "new" }],
    ["NotebookEdit", { notebook_path: "/work/n.ipynb", new_source: "cell" }, { path: "n.ipynb", newText: "cell" }],
    // A path outside the workspace is kept for display: locations enforce the route space, not diffs.
    ["Write", { file_path: "/tmp/out.txt", content: "x" }, { path: "/tmp/out.txt", newText: "x" }],
    ["Edit", { file_path: "/work/a.ts" }, undefined],
    ["MultiEdit", { file_path: "/work/a.ts", edits: [] }, undefined],
    ["Bash", { command: "ls" }, undefined],
    ["Write", null, undefined],
])("editDiffContent of %s %j", (name, input, diff) => {
    expect(editDiffContent(name, input, CWD)).toEqual(diff === undefined ? undefined : { type: "diff", ...diff });
});

test("editDiffContent caps oversized sides and flags truncation", () => {
    const big = "x".repeat(40_000);
    const diff = editDiffContent("Write", { file_path: `${WORKSPACE_ROOT}/big.txt`, content: big }, CWD);
    expect(diff).toEqual({ type: "diff", path: "big.txt", newText: big.slice(0, 32_000), truncated: true });
});

// A Read of an image answers with the picture as a block, which the text flattening can only call `[image]`.
const IMAGE_BLOCK = { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBOR" } };

test("a Read that answered with an image carries the file it read, where the chat could fetch it", () => {
    const read = (file_path: string) => ({ name: "Read", input: { file_path } });
    expect(resultContent([IMAGE_BLOCK], CWD, OUTPUT, read(`${WORKSPACE_ROOT}/shots/after.png`))).toEqual([{ type: "image", path: "shots/after.png" }]);
    // Text stays text whatever the file is called; outside the workspace, and with no remembered call, the picture is its mark.
    expect(resultContent("<svg/>", CWD, OUTPUT, read(`${WORKSPACE_ROOT}/logo.svg`))).toEqual([{ type: "text", text: "<svg/>" }]);
    expect(resultContent([IMAGE_BLOCK], CWD, OUTPUT, read("/tmp/shots/after.png"))).toEqual([{ type: "text", text: "[image]" }]);
    expect(resultContent([IMAGE_BLOCK], CWD, OUTPUT, undefined)).toEqual([{ type: "text", text: "[image]" }]);
});

test("a screenshot's answer keeps its words and gains the file they name", () => {
    const answer = "### Result\n- [Screenshot of viewport](.intentic/records/artifacts/browser/shot.png)";
    expect(
        resultContent([{ type: "text", text: answer }, IMAGE_BLOCK], CWD, OUTPUT, { name: "mcp__web__browser_take_screenshot", input: {} }),
    ).toEqual([
        { type: "text", text: answer },
        { type: "image", path: ".intentic/records/artifacts/browser/shot.png" },
    ]);
});

test("toolInput keeps the input of a call with no target, bounded, and nothing for one with a target", () => {
    expect(toolInput({ description: "Map reads", prompt: "Find every read." }, undefined)).toBe('{"description":"Map reads","prompt":"Find every read."}');
    expect(toolInput({ command: "ls" }, "ls")).toBeUndefined();
    expect(toolInput({}, undefined)).toBeUndefined();
    expect(toolInput(undefined, undefined)).toBeUndefined();
    const long = toolInput({ prompt: "x".repeat(TOOL_INPUT_CHARS * 2) }, undefined);
    expect(long?.length).toBe(TOOL_INPUT_CHARS + 1);
    expect(long?.endsWith("…")).toBe(true);
    // An input JSON cannot carry is no input, never a thrown turn.
    expect(toolInput({ size: 1n }, undefined)).toBeUndefined();
});

test("toolDescription keeps a command's own words beside its target, and nothing where the input already carries them", () => {
    expect(toolDescription({ input: { command: "git status", description: " Show working tree status " } }, "git status")).toBe("Show working tree status");
    // A call with no target keeps its whole input (toolInput), description and all.
    expect(toolDescription({ input: { description: "Map reads", prompt: "Find every read." } }, undefined)).toBeUndefined();
    expect(toolDescription({ input: { command: "ls", description: "  " } }, "ls")).toBeUndefined();
    expect(toolDescription({ input: { command: "ls" } }, "ls")).toBeUndefined();
    expect(toolDescription({ input: { command: "ls", description: "x".repeat(400) } }, "ls")).toBe(`${"x".repeat(300)}…`);
});
