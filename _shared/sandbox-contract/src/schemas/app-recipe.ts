import { z } from "zod";
import { DevicePackageIdSchema } from "./device-apps.js";
import { AppCommandSchema, AppFactSchema, AppListingSchema, AppMarkSchema, MOST_APP_COMMANDS } from "./native-apps.js";

// AN APP RECIPE (2026-12-28): everything known about one app with a window, in one JSON file: what it is, where each
// system's build of it comes from, how it starts in a sandbox, where it keeps its settings, and what a run of it showed.
// It holds no program. Discord, GIMP and Notepad++ go on shipping what they ship, and a recipe points at that, so an app
// needs nothing from its maker to be offered here. The sandbox's own are in _sandbox/sandbox/app-recipes/ (its README
// says how to write one), and the Windows apps extension keeps its own in the same shape.
//
// READ LENIENTLY, as an extension's manifest is: a field this version does not know is left out, so a newer recipe still
// reads on an older sandbox. A test holds the sandbox's own to having no such field, which is how a typo is caught.
//
// WHAT GOES INTO A SHELL. A Linux build's package names, addresses and paths become lines of the image's Dockerfile and of
// what apt is run with (bin/vendor-packages.mjs), so each is held here to letters no shell reads twice.
//
// NOT A PERMISSION. `needs` is what an app is of no use without. Every app here runs with all of the sandbox in reach, and
// a field that said otherwise would promise what nothing enforces.

// Debian's own rule for a package name (Policy §5.6.1).
const DebianPackageSchema = z
    .string()
    .max(64)
    .regex(/^[a-z0-9][a-z0-9+.-]+$/, 'a Debian package name: lowercase letters, digits, "+", "-" and "."');

// An address within quotes of either kind: no quote, space, `$`, backtick or backslash.
const AddressSchema = z.string().regex(/^https:\/\/[^\s'"`$\\]+$/, "an https address with no quotes, spaces, $ or backslash");
// Some are deleted as root when the app is removed, so none leads back up.
const PathSchema = z.string().regex(/^(?:\/(?!\.{1,2}(?:\/|$))[A-Za-z0-9._+-]+)+$/, "an absolute path of letters, digits and . _ + -, with no ..");

// A picture in the recipe's folder or under it, by its path from there.
const PICTURE = String.raw`^(?:[a-z0-9][a-z0-9._-]*/)*[a-z0-9][a-z0-9._-]*\.`;
const MarkImageSchema = z.string().regex(new RegExp(`${PICTURE}(?:png|svg)$`), "a .png or .svg, by its path from the recipe");
const ShotSchema = z.string().regex(new RegExp(`${PICTURE}(?:png|jpg)$`), "a .png or .jpg, by its path from the recipe");

// --- Runs ---

// Where a run drew, which decides most of how well one went:
// cpu     the sandbox's own desktop, drawn on its processor: every sandbox has it
// gpu     the same desktop, the app on a graphics card lent to the sandbox
// screen  the screen of the computer the sandbox is on, with that computer's card
export const RecipeHostSchema = z.enum(["cpu", "gpu", "screen"]);
export type RecipeHost = z.infer<typeof RecipeHostSchema>;

// One run by hand and what it showed, never more: a feature nobody tried is `untested`. An app with no run here is
// `untested` altogether.
export const RecipeCheckSchema = z.object({
    at: z.iso.date(),
    // What it ran on, as the Apps view says it: "Debian trixie", "Wine 12.0".
    on: z.string().min(1),
    host: RecipeHostSchema,
    // `broken` is an app that would not start, or was of no use, with no press that changes it: `note` says why.
    verdict: z.enum(["works", "issues", "broken"]),
    note: z.string().max(200).optional(),
    facts: z.array(AppFactSchema).max(8).optional(),
    shots: z.array(ShotSchema).max(4).optional(),
});
export type RecipeCheck = z.infer<typeof RecipeCheckSchema>;

// What an app is of no use without: a graphics card, KVM for a virtual machine, Direct3D 12.
const NeedsSchema = z.array(z.enum(["gpu", "kvm", "d3d12"])).min(1);

// What the next person to try a build or change its recipe should know and no run says: why it is installed the way it is,
// what stood in the way of trying it. The Apps view does not show it; what a run showed is that run's own note.
const BuildNoteSchema = z.string().min(1).max(200);

// --- The Linux build ---

// Where a maker keeps the current .deb of an app Debian does not carry. Always the current one, never a pinned one:
// these apps refuse to run once they are too old (Discord), so a pin would stop working on its own.
export const DebSourceSchema = z.discriminatedUnion("kind", [
    // At an address that never changes.
    z.object({ kind: z.literal("url"), url: AddressSchema }),
    // The latest release of a repository: `{version}` in the address is its tag without the leading v, and `{machine}` the
    // processor as `uname -m` names it.
    z.object({ kind: z.literal("github"), repository: z.string().regex(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/), url: AddressSchema }),
    // The first address on a page that the extended regular expression matches.
    z.object({ kind: z.literal("page"), page: AddressSchema, link: z.string().regex(/^[^'\s]+$/, "no space or single quote") }),
    // An apt repository and the key it signs with: `source` is the rest of its line in apt's list. `folder` is one the
    // package's installer writes through and a sandbox lacks, without which its launcher entry is skipped.
    z.object({
        kind: z.literal("apt"),
        key: AddressSchema,
        source: z.string().regex(/^https:\/\/[A-Za-z0-9._~:/+-]+(?: [A-Za-z0-9._/+-]+)+$/, "the address, the suite and its components"),
        folder: PathSchema.optional(),
    }),
]);
export type DebSource = z.infer<typeof DebSourceSchema>;

export const VendorPackageSchema = z.object({
    package: DebianPackageSchema,
    from: DebSourceSchema,
    // The processors its maker builds it for, as Debian names them; amd64 alone when absent.
    arch: z.array(z.enum(["amd64", "arm64"])).min(1).optional(),
    // Debian packages it does not start without and does not ask apt for.
    also: z.array(DebianPackageSchema).min(1).optional(),
    // Files the package writes outside dpkg's knowledge, taken out with it.
    leaves: z.array(PathSchema).min(1).optional(),
});
export type VendorPackage = z.infer<typeof VendorPackageSchema>;

const isRegExp = (source: string): boolean => {
    try {
        return new RegExp(source, "u").unicode;
    } catch {
        // one that does not compile is the answer, which the schema words
        return false;
    }
};

// Which of the home's folders are the app's, so a copy to another sandbox takes its settings, data and sign-ins and nobody
// else's. An app without this is found by name.
export const RecipeDataSchema = z.object({
    // `<home folder>/<name directly in it>` (`config/discord`); a home folder alone is the app's own altogether.
    folders: z.array(z.string().regex(/^[a-z0-9-]+(?:\/(?!\.{1,2}$)[^/]+)?$/, 'a home folder, or "config/<name>"')).min(1),
    // Absent: its sign-in travels with its folders. `none`: it has nothing to sign in to. `again`: the sign-in is locked to
    // the machine it was made on. `onePlace`: it belongs to one computer, with why.
    signIn: z.union([z.enum(["none", "again"]), z.object({ onePlace: z.string().min(1) })]).optional(),
    // Paths in a home folder left behind, as a regular expression: what the app downloads again by itself.
    fetched: z.string().refine(isRegExp, "not a regular expression").optional(),
});
export type RecipeData = z.infer<typeof RecipeDataSchema>;

// One of the app's commands, by what is given to the program after its own start: `--private-window`. Each opens something,
// since a press on one has a tab of its own for the window that comes.
export const RecipeCommandSchema = AppCommandSchema.extend({ args: z.array(z.string().min(1)).min(1) });
export type RecipeCommand = z.infer<typeof RecipeCommandSchema>;

export const LinuxBuildSchema = z
    .object({
        // Its package in Debian, where Debian has one, or its maker's own. Neither: it is not installed in a sandbox this way.
        debian: DebianPackageSchema.optional(),
        vendor: VendorPackageSchema.optional(),
        flatpak: DevicePackageIdSchema.optional(),
        // The desktop file ids its package installs, without `.desktop`: the app's own window first, then parts of it.
        desktop: z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+-]*$/)).min(1).optional(),
        // Given to the program at every start, before what its desktop entry gives it.
        args: z.array(z.string().min(1)).min(1).optional(),
        // It refuses to run as root, which everything in a sandbox is: started as an ordinary user instead.
        asUser: z.literal(true).optional(),
        needs: NeedsSchema.optional(),
        // In place of the ones its desktop entry has (its `[Desktop Action …]` groups), which are its commands without this.
        commands: z.array(RecipeCommandSchema).min(1).max(MOST_APP_COMMANDS).optional(),
        data: RecipeDataSchema.optional(),
        note: BuildNoteSchema.optional(),
        checked: z.array(RecipeCheckSchema).min(1).optional(),
    })
    .refine(({ debian, vendor }) => debian === undefined || vendor === undefined, "Debian's package and its maker's own: keep one");
export type LinuxBuild = z.infer<typeof LinuxBuildSchema>;

// --- The Windows build ---

// Its installer, by the exact bytes that were tried: checked against their SHA-256 before anything runs.
export const WindowsInstallerSchema = z.object({
    url: AddressSchema,
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    version: z.string().min(1),
    // exe, msi: an installer. zip: an archive of a program that needs none. portable-exe: such a program itself.
    type: z.enum(["exe", "msi", "zip", "portable-exe"]),
    // For a run nobody attends. Empty: it is unattended as it is. Absent: a person has to click through it.
    silentArgs: z.array(z.string()).optional(),
    // The program, where the installer makes no Start-menu shortcut; for a zip its path inside.
    exe: z.string().min(1).optional(),
    // winetricks verbs run before it.
    tricks: z.array(z.string().regex(/^[\w.=-]+$/)).min(1).optional(),
    sizeMB: z.number().positive().optional(),
});

// What ProtonDB's readers report of a Steam game in Proton: its tier there, and how many reports that is from. Theirs and
// not a run of ours, so it is never a verdict: it is what there is to say of a game nobody tried here. Its data is under the
// Open Database License, so whoever keeps recipes with it says where it is from (the Windows apps extension's
// app-recipes/README.md).
export const ProtonDbSchema = z.object({
    tier: z.enum(["platinum", "gold", "silver", "bronze", "borked", "native", "pending"]),
    reports: z.number().int().nonnegative(),
});
export type ProtonDb = z.infer<typeof ProtonDbSchema>;

// What runs it where there is no Windows: Wine, Proton, Steam's own client (`steamApp` is its number there), or a Windows
// in a virtual machine. A Windows computer needs none of it and installs the winget package.
export const WindowsBuildSchema = z
    .object({
        winget: DevicePackageIdSchema.optional(),
        runs: z.enum(["wine", "proton", "steam", "vm"]).optional(),
        installer: WindowsInstallerSchema.optional(),
        steamApp: z.number().int().positive().optional(),
        // Its id in umu's database, which picks the fixes Proton applies to it.
        umu: z.string().min(1).optional(),
        needs: NeedsSchema.optional(),
        // An anti-cheat in the Windows kernel runs neither in Proton nor in a virtual machine: listed, never installed.
        antiCheat: z.literal("kernel").optional(),
        protondb: ProtonDbSchema.optional(),
        note: BuildNoteSchema.optional(),
        checked: z.array(RecipeCheckSchema).min(1).optional(),
    })
    .refine(({ protondb, steamApp }) => protondb === undefined || steamApp !== undefined, "ProtonDB knows a game by its Steam number: steamApp");
export type WindowsBuild = z.infer<typeof WindowsBuildSchema>;

export const MacosBuildSchema = z.object({ brew: DevicePackageIdSchema.optional() });

// --- The recipe ---

// What it is, where its category does not say: a store has games of its own to install and is on their shelf with them.
export const RecipeKindSchema = z.enum(["app", "game", "store"]);
export type RecipeKind = z.infer<typeof RecipeKindSchema>;

export const AppRecipeSchema = AppListingSchema.pick({ id: true, name: true, summary: true, category: true, publisher: true, homepage: true }).extend({
    // Absent: an app.
    kind: RecipeKindSchema.optional(),
    mark: AppMarkSchema.omit({ image: true }).extend({ image: MarkImageSchema.optional() }),
    // One for each system the app is built for, empty where nothing more is known than that there is one.
    builds: z
        .object({ linux: LinuxBuildSchema.optional(), windows: WindowsBuildSchema.optional(), macos: MacosBuildSchema.optional() })
        .refine((builds) => Object.values(builds).some((build) => build !== undefined), "an app has a build for some system"),
});
export type AppRecipe = z.infer<typeof AppRecipeSchema>;
