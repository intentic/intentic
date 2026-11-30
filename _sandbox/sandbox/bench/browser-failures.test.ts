import { classifyFailure, FAILURE_CLASSES, FAILURE_MEANING } from "./browser-failures.js";

// The classes the corpus report counts by. Each message below is the shape a real failure arrived in (the sandbox's own
// transcripts, 2026-11-23 to 11-30), so a class that stops matching its real message fails here, not silently in a
// report.

test("each real failure shape lands in its class", () => {
    const cases: readonly (readonly [string, string])[] = [
        ["not-found", '### Error\nError: "button[aria-label^="Provider and model"]" does not match any elements.'],
        ["ambiguous", "### Error\nError: browserBackend.callTool: Error: strict mode violation: locator('textarea') resolved to 2 elements:\n    1) <textarea>"],
        ["stale", "### Error\nError: Ref e803 not found in the current page snapshot. Try capturing new snapshot."],
        ["stale", "### Error\nError: browserBackend.callTool: Element is not attached to the DOM\nCall log:\n  - taking element screenshot"],
        ["stale", "Screenshot 6022-3 is out of date: the screen was captured again since (6022-4). Read the coordinates off the latest one."],
        ["timeout", "### Error\nTimeoutError: browserBackend.callTool: Timeout 30000ms exceeded.\nCall log:\n  - taking page screenshot"],
        ["timeout", 'MCP server "web" tool "browser_evaluate" timed out after 300s'],
        ["navigation", "### Error\nError: browserBackend.callTool: net::ERR_CONNECTION_REFUSED at http://x.demo.localhost:47184/demo/agents"],
        ["page-changed", "### Error\nExecution context was destroyed, most likely because of a navigation.\n### Page\n- Page URL: http://x/"],
        ["webmcp", 'no WebMCP tool "editor_look": this page (about:blank) has no document.modelContext, so it registers none.'],
        ["script-error", "### Error\nTypeError: Cannot read properties of null (reading 'getBoundingClientRect')\n    at eval (eval at evaluate (:368:30))"],
        ["script-error", "### Error\nError: page.evaluate: SecurityError: Failed to read the 'localStorage' property from 'Window': Access is denied for this document."],
        ["input", '### Error\nProvide either "text" or "regex" to search for. This tool\'s input schema was not in your prompt when you called it.'],
        ["input", "That region is outside screenshot 6022-6, which is 307×352."],
        ["input", "<tool_use_error>InputValidationError: browser_click failed due to the following issue:\nThe required parameter `target` is missing</tool_use_error>"],
        ["refused", "### Error\nError: File access denied: /tmp/crawl1.txt is outside allowed roots. Allowed roots: /work/.intentic/records/artifacts/browser"],
        ["refused", '<untrusted-content source="browser:chrome" id="c2294f">\nRefused: "Run scripts it writes" is switched off for this browser.'],
        ["unavailable", '"chrome" is not connected right now: that browser is closed, or its computer is asleep.'],
        ["unavailable", "web: the browser exited mid-call"],
        ["unavailable", "This device has no graphical session right now (no DISPLAY or WAYLAND_DISPLAY), so there is no screen."],
        ["owner-driving", "Refused: the owner is using this desktop right now, from their view in the editor. Wait for them to hand it back"],
        ["other", "something nobody has seen before"],
    ];
    for (const [expected, text] of cases) {
        expect([expected, classifyFailure(text)]).toEqual([expected, expected]);
    }
});

test("a covering element wins over the timeout its click ends in, though only the call log names it", () => {
    const text =
        "### Error\nTimeoutError: locator.click: Timeout 30000ms exceeded.\nCall log:\n  - waiting for locator('#download')\n" +
        "  - <div id=\"consent\">…</div> intercepts pointer events\n  - retrying click action";
    expect(classifyFailure(text)).toBe("covered");
});

test("the first line decides before the page text quoted under it", () => {
    // A strict-mode violation lists the elements it matched; their text said "declined", which once read as a refusal.
    const text =
        "### Error\nError: browserBackend.callTool: Error: strict mode violation: locator('.chat-pane') resolved to 12 elements:\n" +
        '    1) <div data-notice-line="">Payment declined, not allowed</div>';
    expect(classifyFailure(text)).toBe("ambiguous");
    // A script error whose stack mentions a WebMCP page is still the script's error.
    expect(classifyFailure("### Error\nTypeError: x is not a function\n    at http://h/demo/webmcp.ts:3 (WebMCP tool registry)")).toBe("script-error");
});

test("every class says what it means", () => {
    for (const failure of FAILURE_CLASSES) {
        expect(FAILURE_MEANING[failure].length).toBeGreaterThan(10);
    }
});
