import { existsSync } from "node:fs";
import type { RecordedCall, ToolInput } from "./browser-corpus.js";
import { createReplayer } from "./browser-replay.js";

// Replay through today's router and schemas: what the schema alone takes, what the router repairs or refuses before a
// backend is paid for, and which servers are not replayed here. Needs the browser runtime for the tool list; skipped
// without it.

const recorded = (server: RecordedCall["server"], tool: string, input: ToolInput): RecordedCall => ({
    id: tool,
    server,
    tool,
    input,
    failed: true,
    error: "",
    chars: 0,
    textTokens: 0,
    images: 0,
    imageTokens: 0,
    at: undefined,
    file: "test.jsonl",
});

test("a recorded input is judged by the schema alone and again after the router's own repair", async () => {
    const { chromium } = await import("playwright");
    if (!existsSync(chromium.executablePath())) {
        return;
    }
    const replayer = await createReplayer();
    try {
        // A missing target: the schema names the field, the router refuses before any browser starts.
        const missing = await replayer.replay(recorded("web", "browser_click", { element: "Save" }));
        expect(missing.raw).toMatchObject({ outcome: "rejected", reason: expect.stringContaining("target") });
        expect(missing.routed).toMatchObject({ outcome: "rejected", reason: expect.stringContaining("`target` is required") });
        // A ref in the shape a snapshot prints it: a string either way, sent on as the bare ref.
        expect(await replayer.replay(recorded("web", "browser_click", { target: "[ref=e12]", element: "Save" }))).toEqual({ raw: { outcome: "accepted" }, routed: { outcome: "accepted" } });
        // The wrong type, which no repair turns into a URL.
        expect((await replayer.replay(recorded("web", "browser_navigate", { url: 5 }))).routed).toMatchObject({ outcome: "rejected" });
        // A file:// navigation: schema-valid, refused by the router.
        const file = await replayer.replay(recorded("web", "browser_navigate", { url: "file:///tmp/index.html" }));
        expect(file.raw.outcome).toBe("accepted");
        expect(file.routed).toMatchObject({ outcome: "rejected", reason: expect.stringContaining("file://") });
        // The signed-in browser's `account` is the router's, not the tool's.
        expect((await replayer.replay(recorded("browser", "browser_snapshot", { account: "x" }))).routed.outcome).toBe("accepted");
        // A tool the backend does not have, and the router's own WebMCP tool, which only the router knows.
        expect((await replayer.replay(recorded("web", "browser_teleport", {}))).routed.outcome).toBe("unknown-tool");
        const webmcp = await replayer.replay(recorded("web", "browser_webmcp_call", { name: "editor_look", params: {} }));
        expect([webmcp.raw.outcome, webmcp.routed.outcome]).toEqual(["unknown-tool", "accepted"]);
        // The desktop's own schema; the owner's browser and the computers are not replayed here.
        expect((await replayer.replay(recorded("desktop", "input", { action: "fly" }))).routed.outcome).toBe("rejected");
        expect((await replayer.replay(recorded("desktop", "input", { action: "left_click", coordinate: [10, 20] }))).routed.outcome).toBe("accepted");
        expect((await replayer.replay(recorded("chrome", "click", {}))).routed.outcome).toBe("not-replayed");
    } finally {
        await replayer.close();
    }
    // The first tool list spawns @playwright/mcp to probe its schemas, seconds on a loaded runner.
}, 60_000);
