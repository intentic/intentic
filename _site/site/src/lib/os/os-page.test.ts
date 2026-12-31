// What /os/ says of the system, held to the files that make it true.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "@intentic/constants/node";
import { osCompare, osCompareChecked, osJobs, osScenes, osShelves, osSystems } from "@intentic/site-content/machines/os";
import { osBoot, osGame, osMemory, osMemoryWithoutScreen } from "@intentic/site-content/machines/os-measured";

const root = repoRoot(import.meta.url);

type Part = { memory?: number };
const limits = JSON.parse(readFileSync(join(root, "_hosts/os/test/limits.json"), "utf8")) as Record<string, Record<string, Part>>;
const memoryOf = (edition: Record<string, Part>, keep: (part: string) => boolean): number =>
    Object.entries(edition)
        .filter(([part]) => keep(part))
        .reduce((sum, [, { memory }]) => sum + (memory ?? 0), 0);

describe("the measured memory", () => {
    const desktop = limits.desktop ?? {};

    it("is the memory every release is tested against", () => {
        const named = { Browser: "session/browser", "Desktop app": "session/app", Kernel: "the kernel", Screen: "session/sway" } as Record<
            string,
            string
        >;
        for (const { name, megabytes } of osMemory.filter((part) => named[part.name] !== undefined)) {
            expect<number>(megabytes).toBe(Math.round(desktop[named[name] ?? ""]?.memory ?? 0));
        }
        const total = osMemory.reduce((sum, { megabytes }) => sum + megabytes, 0);
        expect(Math.abs(total - memoryOf(desktop, () => true))).toBeLessThan(2);
    });

    it("leaves the desktop's own parts out of the figure without it", () => {
        expect<number>(osMemoryWithoutScreen).toBe(Math.round(memoryOf(desktop, (part) => !part.startsWith("session/"))));
    });
});

describe("the drawings", () => {
    it("put a start's marks in order, and a game beside work under the game alone", () => {
        expect(osBoot.map(({ at }) => at)).toEqual(osBoot.map(({ at }) => at).toSorted((a, b) => a - b));
        expect<number>(osGame.beside).toBeLessThan(osGame.alone);
    });

    it("keep the jobs of a row apart, inside the day", () => {
        for (const row of osJobs) {
            let free = 0;
            for (const { from, to } of row) {
                expect(from).toBeGreaterThanOrEqual(free);
                expect(to).toBeGreaterThan(from);
                expect(to).toBeLessThanOrEqual(100);
                free = to;
            }
        }
    });

    it("answer every question for every system", () => {
        for (const { cells } of osCompare) {
            expect(cells).toHaveLength(osSystems.length);
        }
    });

    it("name where every other system's answers come from", () => {
        const { on, sources } = osCompareChecked;
        expect(new Date(on).toISOString()).toStartWith(on);
        expect(new Set(sources.map(({ url }) => url)).size).toBe(sources.length);
        expect(sources.filter(({ url }) => !url.startsWith("https://"))).toEqual([]);
        for (const system of osSystems.slice(1)) {
            expect([system, sources.some(({ label }) => label.includes(system.split(" ")[0] ?? system))]).toEqual([system, true]);
        }
    });

    it("have a photograph for each tab, and a mark or letters for each app", () => {
        for (const { shot } of osScenes) {
            expect(existsSync(join(root, `_site/site/src/assets/product/sunset/${shot}.webp`))).toBe(true);
        }
        for (const app of osShelves.flatMap(({ apps }) => apps)) {
            expect([app.mark, app.letters].filter((each) => each !== undefined)).toHaveLength(1);
        }
    });
});

describe("the Windows programs on the shelf", () => {
    const recipes = join(root, "../extensions/windows-apps/app-recipes");
    // The recipes are an extension's, in a repository of its own beside this one.
    it.skipIf(!existsSync(recipes))("are ones a check of ours found working", () => {
        const files: Record<string, string> = { "Notepad++": "notepad-plus-plus", "7-Zip": "7zip", VLC: "vlc" };
        for (const { name } of osShelves.find(({ id }) => id === "windows")?.apps ?? []) {
            const recipe = JSON.parse(readFileSync(join(recipes, `${files[name] ?? name.toLowerCase()}.json`), "utf8")) as {
                builds: { windows: { checked?: { verdict: string }[] } };
            };
            expect([name, recipe.builds.windows.checked?.at(-1)?.verdict]).toEqual([name, "works"]);
        }
    });
});
