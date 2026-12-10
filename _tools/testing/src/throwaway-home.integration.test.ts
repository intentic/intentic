import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeThrowawayHome, removeThrowawayHome } from "./throwaway-home.js";

// A stand-in for the real home, so the test never touches the machine's own ~/.cache.
const realHome = (withCache: boolean): string => {
    const home = mkdtempSync(join(tmpdir(), "throwaway-home-real-"));
    if (withCache) {
        mkdirSync(join(home, ".cache", "tool"), { recursive: true });
        writeFileSync(join(home, ".cache", "tool", "kept"), "kept");
    }
    return home;
};

test("the throwaway home shares the real ~/.cache through a link, and removing it leaves the real one whole", () => {
    const real = realHome(true);
    const notes: Array<string> = [];
    try {
        const home = makeThrowawayHome(real, (line) => notes.push(line));
        expect(notes).toEqual([]);
        expect(lstatSync(join(home, ".cache")).isSymbolicLink()).toBe(true);
        expect(readFileSync(join(home, ".cache", "tool", "kept"), "utf8")).toBe("kept");
        writeFileSync(join(home, ".cache", "tool", "written-by-a-test"), "shared");
        writeFileSync(join(home, ".gitconfig"), "a test's own");

        removeThrowawayHome(home);

        expect(existsSync(home)).toBe(false);
        expect(readdirSync(join(real, ".cache", "tool")).toSorted()).toEqual(["kept", "written-by-a-test"]);
        expect(readFileSync(join(real, ".cache", "tool", "kept"), "utf8")).toBe("kept");
        expect(existsSync(join(real, ".gitconfig"))).toBe(false);
    } finally {
        rmSync(real, { recursive: true, force: true });
    }
});

test("with no real ~/.cache there is nothing to share, and the home still comes and goes", () => {
    const real = realHome(false);
    try {
        const home = makeThrowawayHome(real);
        expect(readdirSync(home)).toEqual([]);
        removeThrowawayHome(home);
        expect(existsSync(home)).toBe(false);
    } finally {
        rmSync(real, { recursive: true, force: true });
    }
});
