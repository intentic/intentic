import { appFolders, type AppNames } from "./app-folders.js";

const names = (own: Partial<AppNames>): AppNames => ({
    listing: undefined,
    name: "An app",
    entry: "an-app",
    package: undefined,
    program: undefined,
    ...own,
});

const standing = (folders: Record<string, readonly string[]>): ReadonlyMap<string, readonly string[]> => new Map(Object.entries(folders));

describe("appFolders", () => {
    test("an app of the catalog has the folders written down for it, those that stand", () => {
        const here = standing({ config: ["Code", "Code - Insiders", "discord"], vscode: ["extensions", "argv.json"], data: ["applications"] });
        expect(appFolders(names({ listing: "vscode", name: "Visual Studio Code", entry: "code" }), here)).toEqual([
            { home: "config", names: ["Code"] },
            { home: "vscode", names: "all" },
        ]);
        expect(appFolders(names({ listing: "gimp", name: "GIMP" }), here)).toEqual([]);
    });

    test("any other app has the ones named after it, its package or its program, and nobody else's", () => {
        const here = standing({ config: ["Postman", "obs-studio", "Post", "session"], data: ["obs-studio", "OBS"] });
        expect(appFolders(names({ name: "Postman", entry: "postman" }), here)).toEqual([{ home: "config", names: ["Postman"] }]);
        expect(appFolders(names({ name: "OBS Studio", entry: "com.obsproject.Studio", package: "obs-studio", program: "obs" }), here)).toEqual([
            { home: "config", names: ["obs-studio"] },
            { home: "data", names: ["obs-studio", "OBS"] },
        ]);
    });

    test("a Flatpak app has the folder of its id", () => {
        const here = standing({ flatpak: ["org.example.Notes", "org.example.Other"], config: [] });
        expect(appFolders(names({ name: "Notes", entry: "org.example.Notes" }), here)).toEqual([{ home: "flatpak", names: ["org.example.Notes"] }]);
    });

    test("nothing is claimed by an app whose name leaves no word", () => {
        expect(appFolders(names({ name: "...", entry: "_" }), standing({ config: ["", "..."], data: [] }))).toEqual([]);
    });
});
