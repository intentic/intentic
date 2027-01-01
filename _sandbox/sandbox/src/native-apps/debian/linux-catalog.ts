import { join } from "node:path";
import { packageRoot } from "@intentic/constants/node";
import type { AppRecipe, LinuxBuild } from "@intentic/sandbox-contract/schemas/app-recipe";
import type { AppListing } from "@intentic/sandbox-contract/schemas/native-apps";
import { opt } from "../../opt.js";
import { readRecipes, recipePicture } from "../recipes.js";

/* THE CATALOG (2026-12-21): popular programs with a window, as Get apps lists them, whatever place could run each. Since
   2026-12-28 each is a recipe of its own, app-recipes/<id>.json, where one table held what an app is, another where its
   maker keeps it, a third which folders are its own and a fourth what a run of it showed.

   Beside each listing, what only this sandbox's source reads: its recipe's Linux build. */

export interface CatalogApp extends AppListing {
    // Its pictures of a run are data: URLs here, not the recipe's file names.
    readonly sandbox?: LinuxBuild;
}

const RECIPES = join(packageRoot(import.meta.url), "app-recipes");

/** A recipe as the catalog's row, its pictures read from `folder`, where it stands. */
const catalogApp = (folder: string, { mark: { image, ...mark }, builds, kind: _kind, ...what }: AppRecipe): CatalogApp => {
    const { linux, windows, macos } = builds;
    const picture = (name: string): string => recipePicture(folder, name);
    return {
        ...what,
        mark: { ...mark, ...opt("image", image && picture(image)) },
        builds: [...(linux ? (["linux"] as const) : []), ...(windows ? (["windows"] as const) : []), ...(macos ? (["macos"] as const) : [])],
        packages: { ...opt("debian", linux?.debian), ...opt("flatpak", linux?.flatpak), ...opt("winget", windows?.winget), ...opt("brew", macos?.brew) },
        ...opt(
            "sandbox",
            linux && { ...linux, ...opt("checked", linux.checked?.map((check) => ({ ...check, ...opt("shots", check.shots?.map(picture)) }))) },
        ),
    };
};

let read: readonly CatalogApp[] | undefined;

/** Every app there is a recipe of, read once. */
export const linuxCatalog = (): readonly CatalogApp[] => (read ??= readRecipes(RECIPES).map((recipe) => catalogApp(RECIPES, recipe)));

/** The package that installs a listing in this sandbox: Debian's, else its maker's; undefined where there is neither. Pure. */
export const packageHere = (listing: CatalogApp): string | undefined => listing.packages.debian ?? listing.sandbox?.vendor?.package;

// Slack and Element switch Chromium's own sandbox back on in their code, whatever they are started with, and Chromium will
// not run one as root: their windows stayed blank. ONLYOFFICE ends as it starts as root (2026-12-27). In a user namespace
// the program is user 1000 to itself and root to everything outside it, so its files stay where they are and are still its
// own.
const AS_USER: readonly string[] = ["unshare", "--user", "--map-user=1000", "--map-group=1000", "--"];

/** Use the same user mapping for a known recipe and a program that explicitly refused root on launch. */
export const asDesktopUser = (argv: readonly string[]): readonly string[] => [...AS_USER, ...argv];

/** A program's command as the catalog has it started: its own arguments before the entry's, since Discord's ends its with
 *  `--`, and as an ordinary user where it refuses root. Pure. */
export const commandOf = (argv: readonly string[], listing: CatalogApp | undefined): readonly string[] => {
    const [program, ...rest] = argv;
    if (program === undefined) {
        return argv;
    }
    const command = [program, ...(listing?.sandbox?.args ?? []), ...rest];
    return listing?.sandbox?.asUser === true ? asDesktopUser(command) : command;
};

/** What the newest run of a listing in a sandbox showed; undefined where nobody ran it. Pure. */
export const checkOf = (listing: CatalogApp) => listing.sandbox?.checked?.at(-1);

/** The listing as GET /apps carries it: the catalog entry without what only this source reads. Pure. */
export const listingOf = ({ sandbox: _here, ...listing }: CatalogApp): AppListing => listing;
