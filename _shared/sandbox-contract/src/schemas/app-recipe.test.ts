import { type AppRecipe, AppRecipeSchema } from "./app-recipe.js";

const recipe = (builds: unknown): unknown => ({
    id: "notes",
    name: "Notes",
    summary: "Writes notes",
    category: "tools",
    mark: { color: "#123456" },
    builds,
});
const reads = (builds: unknown): boolean => AppRecipeSchema.safeParse(recipe(builds)).success;
const from = (address: string) => ({ linux: { vendor: { package: "notes", from: { kind: "url", url: address } } } });

// As the Windows apps extension has it (extensions/windows-apps app-recipes/).
test("an app for Windows that runs in Wine reads whole", () => {
    const processExplorer = recipe({
        windows: {
            winget: "Microsoft.Sysinternals.ProcessExplorer",
            runs: "wine",
            installer: {
                url: "https://download.sysinternals.com/files/ProcessExplorer.zip",
                sha256: "0".repeat(64),
                version: "17.06",
                type: "zip",
                exe: "procexp64.exe",
                tricks: ["vcrun2022"],
                sizeMB: 3.4,
            },
            checked: [{ at: "2026-12-10", on: "Wine 11.0", host: "cpu", verdict: "works" }],
        },
    });
    expect(AppRecipeSchema.parse(processExplorer)).toEqual(processExplorer as AppRecipe);
});

test("a Steam game carries what ProtonDB says of it, by its number there, and why nobody tried it", () => {
    const protondb = { tier: "gold", reports: 1960 };
    const game = { ...(recipe({ windows: { runs: "steam", steamApp: 1245620, umu: "umu-1245620", needs: ["gpu"], protondb, note: "Not tried: 60 GB." } }) as object), kind: "game" };
    expect(AppRecipeSchema.parse(game)).toEqual(game as AppRecipe);
    expect(reads({ windows: { protondb } })).toBe(false);
    expect(reads({ windows: { steamApp: 620, protondb: { ...protondb, tier: "great" } } })).toBe(false);
});

test("what goes into a shell holds nothing a shell reads twice", () => {
    expect(reads(from("https://example.org/notes_{version}_amd64.deb?a=1&b=2"))).toBe(true);
    for (const address of ["http://example.org/a.deb", "https://example.org/$(id).deb", "https://example.org/`id`.deb", "https://example.org/a'b.deb", 'https://example.org/a"b.deb', "https://example.org/a b.deb"]) {
        expect([address, reads(from(address))]).toEqual([address, false]);
    }
    const apt = (source: string) => ({ linux: { vendor: { package: "notes", from: { kind: "apt", key: "https://example.org/key.asc", source } } } });
    expect(reads(apt("https://example.org/apt stable main"))).toBe(true);
    expect(reads(apt('https://example.org/apt stable" > /etc/passwd'))).toBe(false);
    expect(reads({ linux: { debian: "notes; id" } })).toBe(false);
    expect(reads({ linux: { vendor: { package: "notes", from: { kind: "url", url: "https://example.org/a.deb" }, leaves: ["/etc/../home"] } } })).toBe(false);
});

test("an app has a build for some system, and one Linux package", () => {
    expect(reads({})).toBe(false);
    expect(reads({ macos: {} })).toBe(true);
    expect(reads({ linux: { debian: "notes", vendor: { package: "notes", from: { kind: "url", url: "https://example.org/a.deb" } } } })).toBe(false);
});

test("a newer recipe reads on an older sandbox without what that does not know", () => {
    expect(AppRecipeSchema.parse({ ...(recipe({ linux: { debian: "notes", later: true } }) as object), later: 1 })).toEqual(recipe({ linux: { debian: "notes" } }) as AppRecipe);
});
