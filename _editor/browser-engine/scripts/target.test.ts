import { cefBranchOf, cefChromiumOf, gnDefines, resolveTarget, servedVersion } from "./target.js";

const COMPATIBILITY = `{\n  'chromium_checkout': 'refs/tags/156.0.8078.149',\n  'depot_tools_checkout': '132599ebbd8d'\n}\n`;
const POLICY = { channel: "extended", decoders: "none" } as const;

describe("the version we follow", () => {
    test("is the one people are served, not a newer one listed at zero", () => {
        expect(
            servedVersion([
                { version: "160.0.8195.45", fraction: 0 },
                { version: "156.0.8078.159", fraction: 1 },
            ]),
        ).toBe("156.0.8078.159");
    });

    test("stays on the full release while the next one is handed out slowly", () => {
        expect(
            servedVersion([
                { version: "156.0.8078.168", fraction: 0.05 },
                { version: "156.0.8078.159", fraction: 0.95 },
            ]),
        ).toBe("156.0.8078.159");
    });

    test("is the newer of two served equally, compared as numbers", () => {
        expect(
            servedVersion([
                { version: "156.0.8078.99", fraction: 1 },
                { version: "156.0.8078.159", fraction: 1 },
            ]),
        ).toBe("156.0.8078.159");
    });

    test("is never made up when nothing is served", () => {
        expect(() => servedVersion([{ version: "160.0.8195.45", fraction: 0 }])).toThrow("names no version");
    });
});

test("CEF's branch is Chromium's build number, and its file names the Chromium it was tested with", () => {
    expect(cefBranchOf("156.0.8078.159")).toBe("8078");
    expect(() => cefBranchOf("156")).toThrow("not a Chromium version");
    expect(cefChromiumOf(COMPATIBILITY)).toBe("156.0.8078.149");
    expect(() => cefChromiumOf("{}")).toThrow("names no Chromium version");
});

test("the licensed decoders are built only when engine.json asks for them", () => {
    expect(gnDefines("none")).toContain("ffmpeg_branding=Chromium ");
    expect(gnDefines("built-in")).toContain("ffmpeg_branding=Chrome ");
});

test("a build's name changes with the CEF commit, the decoders and our patches, and with nothing else", () => {
    const name = (cef: string, decoders: "none" | "built-in", recipe: string[]): string =>
        resolveTarget("156.0.8078.159", cef, COMPATIBILITY, { ...POLICY, decoders }, recipe).name;
    const base = name("ee5e2fa6", "none", ["patch"]);
    expect(base).toMatch(/^browser-engine-156\.0\.8078\.159-[0-9a-f]{8}-linux64$/);
    expect(name("ee5e2fa6", "none", ["patch"])).toBe(base);
    expect(name("ee5e2fa6", "built-in", ["patch"])).toMatch(/^browser-engine-156\.0\.8078\.159-[0-9a-f]{8}-h264-linux64$/);
    expect(
        new Set([base, name("aaaaaaaa", "none", ["patch"]), name("ee5e2fa6", "built-in", ["patch"]), name("ee5e2fa6", "none", ["other"])]).size,
    ).toBe(4);
});
