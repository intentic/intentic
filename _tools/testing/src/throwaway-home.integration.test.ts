import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeThrowawayHome, removeThrowawayHome } from "./throwaway-home.js";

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
