import { opt } from "../src/opt.js";
import { computerUseTool, corpusStats, distributionOf, imageSize, imageTokensOf, readComputerUseCalls } from "./browser-corpus.js";

// The corpus reader over a transcript written here in Claude Code's line format: which calls count, how a failure, a
// size and an image are read off the answer, and what the report adds up.

// A 1280×720 PNG's first bytes: signature, then IHDR's length, type, width and height.
const PNG_1280x720 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 5, 0, 0, 0, 2, 0xd0, 8, 6, 0, 0, 0]).toString(
    "base64",
);

const assistant = (blocks: readonly object[], at = "2026-11-28T10:00:00.000Z"): string =>
    JSON.stringify({ type: "assistant", timestamp: at, message: { role: "assistant", content: blocks } });
const user = (blocks: readonly object[]): string => JSON.stringify({ type: "user", message: { role: "user", content: blocks } });
const use = (id: string, name: string, input: object) => ({ type: "tool_use", id, name, input });
const result = (id: string, content: unknown, isError?: boolean) => ({ type: "tool_result", tool_use_id: id, content, ...opt("is_error", isError) });

test("only browser and screen tools count; a device's shell and files do not", () => {
    expect(computerUseTool("mcp__web__browser_click")).toEqual({ server: "web", tool: "browser_click" });
    expect(computerUseTool("mcp__desktop__input")).toEqual({ server: "desktop", tool: "input" });
    expect(computerUseTool("mcp__chrome__snapshot")).toEqual({ server: "chrome", tool: "snapshot" });
    expect(computerUseTool("mcp__devices__screenshot")).toEqual({ server: "devices", tool: "screenshot" });
    expect(computerUseTool("mcp__devices__browser_open")).toEqual({ server: "devices", tool: "browser_open" });
    expect(computerUseTool("mcp__devices__run_command")).toBeUndefined();
    expect(computerUseTool("mcp__devices__read_file")).toBeUndefined();
    expect(computerUseTool("mcp__github__search")).toBeUndefined();
    expect(computerUseTool("Bash")).toBeUndefined();
});

test("reads each call with its input, its failure, its text size and its images", () => {
    const transcript = [
        // The request record lists every tool's definition: it must not read as calls.
        JSON.stringify({ type: "api-request-shape", request: { tools: [{ name: "mcp__web__browser_click" }] } }),
        assistant([{ type: "text", text: "looking" }, use("t1", "mcp__web__browser_navigate", { url: "http://localhost:3000" }), use("t2", "Bash", { command: "ls" })]),
        user([result("t1", [{ type: "text", text: "### Page\n- Page URL: http://localhost:3000" }]), result("t2", "file.txt")]),
        assistant([use("t3", "mcp__web__browser_click", { target: "e12", element: "Save" })]),
        user([result("t3", [{ type: "text", text: "### Error\nError: Ref e12 not found in the current page snapshot." }], true)]),
        assistant([use("t4", "mcp__web__browser_take_screenshot", {})]),
        user([result("t4", [{ type: "text", text: "shot" }, { type: "image", source: { type: "base64", media_type: "image/png", data: PNG_1280x720 } }])]),
        // An answer that lost the error flag but kept Playwright's heading still failed.
        assistant([use("t5", "mcp__web__browser_hover", { target: "#x" })]),
        user([result("t5", '### Error\nError: "#x" does not match any elements.')]),
        // Asked but never answered (the turn was killed): not a call the corpus can say anything about.
        assistant([use("t6", "mcp__web__browser_snapshot", {})]),
        "{ not json",
    ].join("\n");
    const calls = readComputerUseCalls(transcript, "session.jsonl");
    expect(calls.map((call) => call.id)).toEqual(["t1", "t3", "t4", "t5"]);
    expect(calls[0]).toMatchObject({ server: "web", tool: "browser_navigate", input: { url: "http://localhost:3000" }, failed: false, error: undefined, images: 0 });
    expect(calls[0]?.chars).toBe("### Page\n- Page URL: http://localhost:3000".length);
    expect(calls[0]?.at).toBe(Date.parse("2026-11-28T10:00:00.000Z"));
    expect(calls[1]).toMatchObject({ failed: true, error: "### Error\nError: Ref e12 not found in the current page snapshot." });
    expect(calls[2]).toMatchObject({ failed: false, images: 1, imageTokens: imageTokensOf(1280, 720), chars: 4 });
    expect(calls[3]).toMatchObject({ tool: "browser_hover", failed: true });
});

test("image tokens follow the API's downscale: a long edge past 1568 or an area past 1.15 MP is shrunk first", () => {
    expect(imageSize(PNG_1280x720)).toEqual({ width: 1280, height: 720 });
    expect(imageSize(Buffer.from("not an image").toString("base64"))).toBeUndefined();
    expect(imageTokensOf(200, 200)).toBe(Math.ceil((200 * 200) / 750));
    // 1280×720 is 0.92 MP, under both limits.
    expect(imageTokensOf(1280, 720)).toBe(Math.ceil((1280 * 720) / 750));
    // Any image past the limits costs about the same ~1.5k tokens.
    expect(imageTokensOf(3840, 2160)).toBeLessThanOrEqual(1534);
    expect(imageTokensOf(3840, 2160)).toBeGreaterThan(1400);
});

test("distributions are nearest-rank, and the report counts failures by class per tool", () => {
    expect(distributionOf([])).toEqual({ p50: 0, p90: 0, max: 0, mean: 0 });
    expect(distributionOf([5, 1, 3, 2, 4, 6, 7, 8, 9, 10])).toEqual({ p50: 5, p90: 9, max: 10, mean: 6 });
    const transcript = [
        assistant([use("a", "mcp__web__browser_click", { target: "#a" }), use("b", "mcp__web__browser_click", { target: "#b" })], "2026-11-01T00:00:00.000Z"),
        user([result("a", '### Error\nError: "#a" does not match any elements.', true), result("b", "ok")]),
        assistant([use("c", "mcp__desktop__screenshot", {})], "2026-11-03T00:00:00.000Z"),
        user([result("c", "Refused: the owner is using this desktop right now, from their view in the editor.", true)]),
    ].join("\n");
    const stats = corpusStats(readComputerUseCalls(transcript, "one.jsonl"));
    expect(stats).toMatchObject({ sessions: 1, calls: 3, failed: 2, failRate: 0.667, from: "2026-11-01", to: "2026-11-03" });
    expect(stats.perTool.map((tool) => [tool.tool, tool.calls, tool.failed, tool.classes])).toEqual([
        ["web.browser_click", 2, 1, { "not-found": 1 }],
        ["desktop.screenshot", 1, 1, { "owner-driving": 1 }],
    ]);
    expect(stats.classes.map((entry) => [entry.failure, entry.count, entry.share])).toEqual([
        ["owner-driving", 1, 0.5],
        ["not-found", 1, 0.5],
    ]);
});
