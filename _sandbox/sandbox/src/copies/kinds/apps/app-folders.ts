import type { RecipeData } from "@intentic/sandbox-contract/schemas/app-recipe";
import type { HomeFolder } from "../../../app-state/homes/home-folders.js";

/* WHICH OF THE HOME'S FOLDERS ARE ONE APP'S (2026-12-27), so copying an app takes its settings, data and sign-ins and
 * nobody else's. An app of the catalog has them in its recipe (app-recipes/, its Linux build's `data`), where its folder is
 * named otherwise than the app, or where a copy of its sign-in would not work. Any other app's are found by name: Electron
 * and most toolkits name the folder after the app, its package or its program (`~/.config/Postman`,
 * `~/.config/obs-studio`). */

export interface AppNames {
    readonly listing: string | undefined;
    readonly name: string;
    readonly entry: string;
    readonly package: string | undefined;
    readonly program: string | undefined;
}

// Letters and digits alone, without what a maker adds to tell its packages apart: `Discord-Canary` and `discordcanary`
// are one name, `signal-desktop` is `signal`.
const wordOf = (name: string): string =>
    name
        .toLowerCase()
        .replace(/[-_. ](desktop|stable|bin|esr|app)$/u, "")
        .replace(/[^a-z0-9]/gu, "");

/** One app's names in one home folder: what is directly in it, or all of it. */
export interface AppFolder {
    readonly home: string;
    readonly names: readonly string[] | "all";
}

/** The folders of the home that are this app's, among what stands in each home folder: those its recipe names (`known`),
 *  else the ones named after it. Pure. */
export const appFolders = (app: AppNames, known: Pick<RecipeData, "folders"> | undefined, standing: ReadonlyMap<HomeFolder["id"], readonly string[]>): AppFolder[] => {
    const found = new Map<string, readonly string[] | "all">();
    if (known !== undefined) {
        for (const folder of known.folders) {
            const slash = folder.indexOf("/");
            const [home, name] = slash === -1 ? [folder, undefined] : [folder.slice(0, slash), folder.slice(slash + 1)];
            const here = standing.get(home) ?? [];
            const was = found.get(home) ?? [];
            if (name === undefined && here.length > 0) {
                found.set(home, "all");
            } else if (name !== undefined && was !== "all" && here.includes(name)) {
                found.set(home, [...was, name]);
            }
        }
        return [...found].map(([home, names]) => ({ home, names }));
    }
    const words = new Set(
        [app.listing, app.name, app.entry, app.entry.split(".").at(-1), app.package, app.program].flatMap((name) =>
            name === undefined ? [] : [wordOf(name)],
        ),
    );
    words.delete("");
    for (const home of ["config", "data"]) {
        const names = (standing.get(home) ?? []).filter((name) => words.has(wordOf(name)));
        if (names.length > 0) {
            found.set(home, names);
        }
    }
    // A Flatpak app's folder is its id, which is its entry's name too.
    if (standing.get("flatpak")?.includes(app.entry) === true) {
        found.set("flatpak", [app.entry]);
    }
    return [...found].map(([home, names]) => ({ home, names }));
};
