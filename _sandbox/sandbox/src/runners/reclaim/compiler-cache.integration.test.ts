import { existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOUR_MS } from "../../system/chore-clock.js";
import { trimCompilerCache } from "./runner-reclaim.js";

// The compiler cache on disk, as sccache lays it out (two levels of folders by key), trimmed by its files' last use.

const DAY = 24 * HOUR_MS;
const NOW = Date.now();

const cacheWith = (files: Readonly<Record<string, number>>): string => {
    const dir = mkdtempSync(join(tmpdir(), "sccache-"));
    for (const [name, usedDaysAgo] of Object.entries(files)) {
        const path = join(dir, name.slice(0, 1), name.slice(1, 2), name);
        mkdirSync(join(path, ".."), { recursive: true });
        writeFileSync(path, Buffer.alloc(1024, 1));
        const at = new Date(NOW - usedDaysAgo * DAY);
        utimesSync(path, at, at);
    }
    return dir;
};

const at = (dir: string, name: string): string => join(dir, name.slice(0, 1), name.slice(1, 2), name);

test("a long idle runner empties the cache of everything not used within the window", async () => {
    const dir = cacheWith({ abold: 5, cdtoday: 0.5 });
    expect(await trimCompilerCache(dir, "long", NOW, DAY, [])).toBe(1024);
    expect(existsSync(at(dir, "abold"))).toBe(false);
    expect(existsSync(at(dir, "cdtoday"))).toBe(true);
});

test("nothing goes while an sccache server runs, nor on a runner still in use", async () => {
    const dir = cacheWith({ abold: 5 });
    expect(await trimCompilerCache(dir, "long", NOW, DAY, [{ argv: ["/usr/local/bin/sccache"] }])).toBe(0);
    expect(await trimCompilerCache(dir, "recent", NOW, DAY, [])).toBe(0);
    expect(existsSync(at(dir, "abold"))).toBe(true);
});

test("a runner that never compiled Rust has nothing to trim", async () => {
    expect(await trimCompilerCache(join(tmpdir(), "no-such-sccache"), "long", NOW, DAY, [])).toBe(0);
});
