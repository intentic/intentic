import { chromeName, resolveTarget, servedVersion } from "./target.js";

const COMPATIBILITY = `{\n  'chromium_checkout': 'refs/tags/156.0.8078.149',\n  'depot_tools_checkout': '132599ebbd8d'\n}\n`;

// Chrome lists a next release at zero, and hands one out slowly: neither is the one people are served.
test.each([
    ["156.0.8078.159", { "160.0.8195.45": 0, "156.0.8078.159": 1 }],
    ["156.0.8078.159", { "156.0.8078.168": 0.05, "156.0.8078.159": 0.95 }],
    // Compared as numbers, not as text.
    ["156.0.8078.159", { "156.0.8078.99": 1, "156.0.8078.159": 1 }],
])("follows %s where %j are served", (followed, served) => {
    expect(servedVersion(Object.entries(served).map(([version, fraction]) => ({ version, fraction })))).toBe(followed);
});

test("never makes up a version when nothing is served", () => {
    expect(() => servedVersion([{ version: "160.0.8195.45", fraction: 0 }])).toThrow("names no version");
});

test("a build's name changes with the CEF commit and our patches, and with nothing else", () => {
    const name = (cef: string, recipe: string[]): string => resolveTarget("156.0.8078.159", cef, COMPATIBILITY, recipe).name;
    const base = name("ee5e2fa6", ["patch"]);
    expect(base).toMatch(/^browser-engine-156\.0\.8078\.159-[0-9a-f]{8}-linux64$/);
    expect(name("ee5e2fa6", ["patch"])).toBe(base);
    expect(new Set([base, name("aaaaaaaa", ["patch"]), name("ee5e2fa6", ["other"])]).size).toBe(3);
});

test("the sandbox's browser is named after the same Chromium and its own recipe", () => {
    const base = chromeName("156.0.8078.159", "recipe");
    expect(base).toMatch(/^chrome-156\.0\.8078\.159-[0-9a-f]{8}$/);
    expect(chromeName("156.0.8078.159", "another")).not.toBe(base);
});
