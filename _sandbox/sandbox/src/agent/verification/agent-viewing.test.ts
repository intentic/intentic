import { createViewLedger, isObservingCall, isSurfacePath } from "./agent-viewing.js";

// The same tool arrives under a different prefix per MCP server, or bare; opening or closing a browser looks at nothing, or
// a turn would clear itself by the very call that shows it never looked.
test.each<[string, boolean]>([
    ["mcp__web__browser_navigate", true],
    ["mcp__radarsu-omen__browser_snapshot", true],
    ["mcp__rog__browser_console", true],
    ["browser_evaluate", true],
    ["mcp__web__browser_close", false],
    ["mcp__web__browser_press_key", false],
    ["mcp__web__fetch", false],
    ["Read", false],
])("%s observes the page: %p", (name, observes) => {
    expect(isObservingCall(name)).toBe(observes);
});

// An allowlist: the card must never badge a file nobody could render.
test.each<[string, boolean]>([
    ["src/App.vue", true],
    ["a/b/theme.CSS", true],
    ["src/parser.ts", false],
    ["README.md", false],
])("%s is a rendered surface: %p", (path, surface) => {
    expect(isSurfacePath(path)).toBe(surface);
});

test("the card counts each surface edited and not looked at since its last edit", () => {
    const ledger = createViewLedger();
    ledger.noteEdit("src/parser.ts");
    expect(ledger.verdict()).toBeUndefined();
    ledger.noteLook();
    ledger.noteEdit("src/App.vue");
    ledger.noteEdit("src/App.vue");
    expect(ledger.verdict()).toEqual({ paths: ["src/App.vue"] });
    ledger.noteLook();
    expect(ledger.verdict()).toBeUndefined();
    // The one looked at stays looked at when another is edited after it.
    ledger.noteEdit("src/Menu.vue");
    expect(ledger.verdict()).toEqual({ paths: ["src/Menu.vue"] });
});
