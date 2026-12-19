import { fileUrlRefusal, withSandboxNotes } from "./tool-notes.js";

// The notes answer the mistakes agents made in the sandbox's browsers: SwiftShader read as the owner's GPU, Node written
// into browser_run_code_unsafe, a build opened over file://.

describe("the sandbox notes on the browser tools", () => {
    it("say the browser renders in software once, on the navigation every browsing starts with, and what run_code really is", () => {
        const tools = withSandboxNotes([
            { name: "browser_take_screenshot", description: "Take a screenshot of the current page." },
            { name: "browser_run_code_unsafe", description: "Run a Playwright code snippet." },
            { name: "browser_navigate" },
            { name: "browser_click", description: "Perform click on a web page" },
            { name: "browser_evaluate", description: "Evaluate JavaScript expression on page or element" },
        ]);
        expect(tools[2]?.["description"]).toMatch(/file:\/\/ URLs are refused.*SwiftShader.*never the owner's hardware/su);
        expect(tools[1]?.["description"]).toContain("no require, import, process");
        expect(tools[3]).toEqual({ name: "browser_click", description: "Perform click on a web page" });
        // Said once in the whole list (2026-12-19): it rode the screenshot and evaluate too, on both browser servers.
        expect(tools.filter((tool) => String(tool["description"]).includes("SwiftShader"))).toHaveLength(1);
    });

    it("describe the parameters many tools share in a few words, and drop the schema dialect", () => {
        // As @playwright/mcp lists it, the JSON Schema dialect named on every tool.
        const inputSchema = {
            type: "object",
            properties: {
                element: { type: "string", description: "Human-readable element description used to obtain permission to interact with the element" },
                target: { type: "string", description: "Exact target element reference from the page snapshot, or a unique element selector" },
                fields: { type: "array", items: { type: "object", properties: { element: { type: "string", description: "long" } } } },
            },
            required: ["target"],
            $schema: "https://json-schema.org/draft/2020-12/schema",
        };
        const [click] = withSandboxNotes([{ name: "browser_click", inputSchema }]);
        expect(click?.inputSchema).toEqual({
            type: "object",
            properties: {
                element: { type: "string", description: "The element in a few words." },
                target: { type: "string", description: "A ref from the latest snapshot (e.g. e12), or a unique selector." },
                fields: { type: "array", items: { type: "object", properties: { element: { type: "string", description: "The element in a few words." } } } },
            },
            required: ["target"],
        });
    });

    it("say a screenshot's pixels are where the mouse tools act, in place of upstream's 'you can't act on it'", () => {
        const [screenshot, click, drag, wheel] = withSandboxNotes([
            {
                name: "browser_take_screenshot",
                description: "Take a screenshot of the current page. You can't perform actions based on the screenshot, use browser_snapshot for actions.",
            },
            { name: "browser_mouse_click_xy", description: "Click mouse button at a given position" },
            { name: "browser_mouse_drag_xy", description: "Drag left mouse button to a given position" },
            { name: "browser_mouse_wheel", description: "Scroll mouse wheel" },
        ]);
        expect(screenshot?.["description"]).toMatch(/^Take a screenshot of the current page\.\n\nSaved under \/work\/\.intentic\/records\/artifacts\/browser\//u);
        expect(screenshot?.["description"]).toContain("its pixels are the viewport's CSS pixels whatever the screen's pixel ratio, top-left 0,0, where `browser_mouse_click_xy` and the other `_xy` tools act");
        // Acting on the picture is said last, where a hint moves behaviour most; `annotate` explains itself on its parameter.
        expect(screenshot?.["description"]).toMatch(/Act by a snapshot ref whenever the element has one[^\n]*a chart\)\.$/u);
        expect(screenshot?.["description"]).not.toContain("can't perform actions");
        expect(click?.["description"]).toMatch(/^Click mouse button at a given position\.?\n\nx,y are viewport CSS pixels/u);
        expect(drag?.["description"]).toContain("as browser_take_screenshot (default scale) or a snapshot's `boxes` show them");
        expect(wheel).toEqual({ name: "browser_mouse_wheel", description: "Scroll mouse wheel" });
    });

    it("say browser_evaluate waits as long as the page does, last", () => {
        const [evaluate] = withSandboxNotes([{ name: "browser_evaluate", description: "Evaluate JavaScript expression on page or element" }]);
        expect(evaluate?.["description"]).toMatch(/give any in-page wait \(a promise, a poll, a waitFor\) its own deadline\.$/u);
    });

    it("refuse a file:// navigation with the way to serve it, and nothing else", () => {
        expect(fileUrlRefusal({ name: "browser_navigate", arguments: { url: "file:///work/game/dist/index.html" } })).toContain(
            "python3 -m http.server",
        );
        expect(fileUrlRefusal({ name: "browser_navigate", arguments: { url: " FILE:///tmp/x.html" } })).toContain("file:// URLs are refused");
        expect(fileUrlRefusal({ name: "browser_navigate", arguments: { url: "http://localhost:8000/" } })).toBeUndefined();
        expect(fileUrlRefusal({ name: "browser_evaluate", arguments: { url: "file:///x" } })).toBeUndefined();
    });
});
