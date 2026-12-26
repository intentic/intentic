import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeThrowawayHome, removeThrowawayHome, transpilerCache } from "./throwaway-home.js";

test("the throwaway home shares the real ~/.cache through a link, and removing it leaves the real one whole", () => {
    // A stand-in for the real home, so the test never touches the machine's own ~/.cache.
    const real = mkdtempSync(join(tmpdir(), "throwaway-home-real-"));
    try {
        // Nothing to share: the home still comes and goes.
        const bare = makeThrowawayHome(real);
        expect(readdirSync(bare)).toEqual([]);
        removeThrowawayHome(bare);
        expect(existsSync(bare)).toBe(false);

        mkdirSync(join(real, ".cache"));
        writeFileSync(join(real, ".cache", "kept"), "kept");
        const home = makeThrowawayHome(real);
        expect(readFileSync(join(home, ".cache", "kept"), "utf8")).toBe("kept");
        writeFileSync(join(home, ".cache", "written-by-a-test"), "shared");
        writeFileSync(join(home, ".gitconfig"), "a test's own");
        removeThrowawayHome(home);
        expect(existsSync(home)).toBe(false);
        expect(readdirSync(real)).toEqual([".cache"]);
        expect(readdirSync(join(real, ".cache")).toSorted()).toEqual(["kept", "written-by-a-test"]);
    } finally {
        rmSync(real, { recursive: true, force: true });
    }
});

test("bun's transpiler cache is the real home's, wherever the caller's environment puts it", () => {
    expect(transpilerCache({}, "/home/me")).toBe(join("/home/me", ".bun", "install", "cache", "@t@"));
    expect(transpilerCache({ BUN_INSTALL: "/opt/bun" }, "/home/me")).toBe(join("/opt/bun", "install", "cache", "@t@"));
    expect(transpilerCache({ BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", BUN_INSTALL: "/opt/bun" }, "/home/me")).toBe("0");
});
