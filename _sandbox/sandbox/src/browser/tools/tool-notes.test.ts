import { fileUrlRefusal, withSandboxNotes } from "./tool-notes.js";

// The notes answer the mistakes agents made in the sandbox's browsers: SwiftShader read as the owner's GPU, Node written
// into browser_run_code_unsafe, a build opened over file://.

describe("the sandbox notes on the browser tools", () => {
    it("say the browser renders in software where a model measures, and what run_code really is", () => {
        const tools = withSandboxNotes([
            { name: "browser_take_screenshot", description: "Take a screenshot of the current page." },
            { name: "browser_run_code_unsafe", description: "Run a Playwright code snippet." },
            { name: "browser_navigate" },
            { name: "browser_click", description: "Perform click on a web page" },
        ]);
        expect(tools[0]?.["description"]).toMatch(/^Take a screenshot of the current page\.\n\n.*SwiftShader.*never the owner's hardware/s);
        expect(tools[1]?.["description"]).toContain("no require, import, process");
        expect(tools[2]?.["description"]).toContain("file:// URLs are refused");
        expect(tools[3]).toEqual({ name: "browser_click", description: "Perform click on a web page" });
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
        expect(screenshot?.["description"]).toMatch(/^Take a screenshot of the current page\.\n\n.*A point read off this picture is where browser_mouse_click_xy/su);
        // Acting on the picture is said last, where a hint moves behaviour most; where it lands is said too.
        expect(screenshot?.["description"]).toMatch(/`annotate: true` numbers every visible interactive element[^\n]*centre\.$/u);
        expect(screenshot?.["description"]).toContain("It is saved under /work/.intentic/records/artifacts/browser/");
        expect(screenshot?.["description"]).not.toContain("can't perform actions");
        expect(screenshot?.["description"]).toContain("Act by ref");
        expect(screenshot?.["description"]).toContain("`annotate: true`");
        expect(click?.["description"]).toMatch(/^Click mouse button at a given position\.?\n\nCoordinates are the viewport's CSS pixels/u);
        expect(drag?.["description"]).toContain("Prefer browser_click on a ref");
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
