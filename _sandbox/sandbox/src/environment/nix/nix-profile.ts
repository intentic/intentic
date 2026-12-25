import { readdir, readlink } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { pathExists, readTextIfExists } from "@intentic/base/fs";
import type { EnvironmentItem, RuntimeInstall } from "@intentic/sandbox-contract/schemas/environment";
import { statePath } from "../../state-paths.js";
import { runCheck } from "../../workload/run-check.js";

/* THE SANDBOX'S OWN NIX PROFILE, as the daemon reads it (2026-12, prototype). `environment nix` (bin/environment-nix.mjs)
   builds it: packages from nixpkgs in a store at /nix on storage of the sandbox's own, so an image update leaves them
   where they were and a change applies by flipping the profile's symlink, with no rebuild and no restart. The daemon
   only reads it: where its bin/ goes on PATH, which runtime installs it already answers (so no overlay step is drafted
   for them), and the row the Environment card lists it as. */

const NIX_ROOT = "/nix";
// bin/environment-nix.mjs PROFILE, and bin/environment-nix-path.sh says the same path to the shells.
const NIX_PROFILE = "/nix/var/nix/profiles/intentic";
export const NIX_PROFILE_BIN = `${NIX_PROFILE}/bin`;
// Where the profile is READ from (the card's row, its generation, what it already provides): under INTENTIC_NIX_ROOT
// where one is set, as bin/environment-nix-store.mjs ROOT has it, so a suite reads a folder of its own whatever /nix the
// machine running it holds. The image sets none, so it is NIX_PROFILE. PATH keeps naming /nix: the shells' snippet does.
export const nixProfilePath = (): string => join(process.env["INTENTIC_NIX_ROOT"] ?? NIX_ROOT, "var/nix/profiles/intentic");
// Nix itself (`nix develop`, `nix shell`), in a profile of its own; after the packages' bin, so a nix the owner pinned in
// packages.nix wins.
const NIX_TOOL_BIN = "/nix/var/nix/profiles/intentic-nix/bin";
const NIX_DIRS = [NIX_PROFILE_BIN, NIX_TOOL_BIN];
// The declaration each generation carries (bin/environment-nix.mjs CARRIED), and the markers its list sits between.
const CARRIED_PACKAGES = "share/intentic-environment/packages.nix";
// Where the profile's packages write the variables they need (nix-profile-env.ts).
export const NIX_PROFILE_ENV_DIR = "share/intentic-environment/env.d";
const BEGIN = "# intentic:packages:begin";
const END = "# intentic:packages:end";

// Debian's own dirs, in front of which the profile goes: a Nix toolchain wins over the image's Debian one, and
// everything before them (Intentic's commands in /usr/local/bin, the heavy shims, extensions' bins) still wins over Nix.
const DEBIAN_DIRS = new Set(["/usr/sbin", "/usr/bin", "/sbin", "/bin"]);

/** `path` with the profile's bin/ and Nix's right before Debian's first dir (moved there when they sat elsewhere), else last. Pure. */
export const withNixProfile = (path: string): string => {
    const dirs = path.split(":").filter((dir) => dir !== "" && !NIX_DIRS.includes(dir));
    const at = dirs.findIndex((dir) => DEBIAN_DIRS.has(dir));
    return (at === -1 ? [...dirs, ...NIX_DIRS] : [...dirs.slice(0, at), ...NIX_DIRS, ...dirs.slice(at)]).join(":");
};

/** A turn's PATH: the profile in its place while there is a /nix to hold it, as the shells' snippet has it. */
export const turnPathWithNix = async (path: string, present?: boolean): Promise<string> =>
    (present ?? (await pathExists(NIX_ROOT))) ? withNixProfile(path) : path;

/**
 * The daemon's own PATH gets the profile LAST: what the daemon runs for itself (git, node, tar) is always the image's,
 * which a package someone added to the profile must never change under it, while a tool only the profile has (the
 * toolchain a dev server it starts needs) is still found. A turn's PATH moves it forward (turnPathWithNix). Once per boot.
 */
export const adoptNixProfilePath = (): void => {
    const dirs = (process.env["PATH"] ?? "").split(":").filter((dir) => dir !== "");
    process.env["PATH"] = [...dirs, ...NIX_DIRS.filter((dir) => !dirs.includes(dir))].join(":");
};

// The program each kind of runtime install is made with, where a mechanical overlay step would call it again.
const INSTALLERS = new Map<RuntimeInstall["kind"], string>([
    ["cargo", "cargo"],
    ["rustup-target", "rustup"],
    ["npm", "npm"],
    ["pip", "pip"],
    ["pipx", "pipx"],
    ["gem", "gem"],
    ["go", "go"],
]);
// Where the image or an overlay puts an installer.
const IMAGE_DIRS = ["/usr/local/cargo/bin", "/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin"];

/**
 * Batch reader for `nixProvided`: lists `profileBin` once and checks each installer in `imageDirs` at most once,
 * turning O(N * 10) sequential stat calls during `GET /environment` into one readdir plus at most a handful of stats.
 */
export const createNixProvisionReader = async (
    profileBin: string = join(nixProfilePath(), "bin"),
    imageDirs: readonly string[] = IMAGE_DIRS,
): Promise<(entry: Pick<RuntimeInstall, "tool" | "kind">) => Promise<boolean>> => {
    const listed = await readdir(profileBin).catch(undefinedIfMissing);
    if (listed === undefined) {
        return async () => false;
    }
    const commands = new Set(listed);
    const inImageCache = new Map<string, Promise<boolean>>();
    const installerInImage = (installer: string): Promise<boolean> => {
        let pending = inImageCache.get(installer);
        if (pending === undefined) {
            pending = Promise.all(imageDirs.map((dir) => pathExists(join(dir, installer)))).then((found) => found.includes(true));
            inImageCache.set(installer, pending);
        }
        return pending;
    };
    return async (entry) => {
        if (commands.has(entry.tool)) {
            return true;
        }
        const installer = INSTALLERS.get(entry.kind);
        if (installer === undefined || !commands.has(installer)) {
            return false;
        }
        return !(await installerInImage(installer));
    };
};

/**
 * Whether the Nix profile already answers a runtime install, so the auto-drafter writes no overlay step for it: the tool
 * itself is a command the profile has, or it was installed with a program (cargo, rustup, …) only the profile has, which
 * a step in the overlay, built FROM the image, would not find.
 */
export const nixProvided = async (
    entry: Pick<RuntimeInstall, "tool" | "kind">,
    profileBin: string = join(nixProfilePath(), "bin"),
    imageDirs: readonly string[] = IMAGE_DIRS,
): Promise<boolean> => {
    if (!(await pathExists(profileBin))) {
        return false;
    }
    if (await pathExists(join(profileBin, entry.tool))) {
        return true;
    }
    const installer = INSTALLERS.get(entry.kind);
    if (installer === undefined || !(await pathExists(join(profileBin, installer)))) {
        return false;
    }
    const inImage = await Promise.all(imageDirs.map((dir) => pathExists(join(dir, installer))));
    return !inImage.includes(true);
};

/** The workspace's declaration (bin/environment-nix.mjs definitionDir), which `environment nix` writes on the main tree. */
export const nixPackagesPath = (root: string): string => statePath(root, ".intentic/config/nix/", "packages.nix");

/** The overlay blocks agents recorded as staying in the image (`environment retire --keep`), beside the declaration. */
export const nixKeptPath = (root: string): string => statePath(root, ".intentic/config/nix/", "keep-in-image.json");

/** The attributes between the markers of a packages.nix (bin/environment-nix.mjs declaredPackages). Pure. */
export const declaredNixPackages = (text: string): string[] => {
    const lines = text.split("\n");
    const begin = lines.findIndex((line) => line.trim() === BEGIN);
    const end = lines.findIndex((line, index) => index > begin && line.trim() === END);
    if (begin === -1 || end === -1) {
        return [];
    }
    return [
        ...new Set(
            lines
                .slice(begin + 1, end)
                .map((line) => line.replace(/#.*$/, "").trim())
                .filter((line) => line !== ""),
        ),
    ];
};

// Commands named on the card; a toolchain's profile holds hundreds (LLVM alone ships ~100).
const TOOLS_SHOWN = 40;

/** The profile's current generation, for GET /environment: undefined while there is no profile. A readlink, no probe. */
export const nixProfileState = async (profile: string = nixProfilePath()): Promise<{ generation?: number } | undefined> => {
    const link = await readlink(profile).catch(undefinedIfMissing);
    if (link === undefined) {
        return undefined;
    }
    const generation = Number(/-(\d+)-link$/.exec(link)?.[1]);
    return Number.isInteger(generation) && generation > 0 ? { generation } : {};
};

/** The attributes the profile's current generation was built from, as it carries them: undefined while there is no profile. */
export const nixProfilePackages = async (profile: string = nixProfilePath()): Promise<string[] | undefined> => {
    const carried = await readTextIfExists(join(profile, CARRIED_PACKAGES));
    return carried === undefined ? undefined : declaredNixPackages(carried);
};

const SIZE_QUERY_MS = 20_000;

/**
 * What the profile's current generation takes on disk with everything it needs, in bytes: undefined while there is no
 * profile or Nix cannot say. Nix's own record of its store, so no folder is walked.
 */
export const nixProfileBytes = async (profile: string = nixProfilePath()): Promise<number | undefined> => {
    if ((await readlink(profile).catch(undefinedIfMissing)) === undefined) {
        return undefined;
    }
    const ran = await runCheck({
        argv: [join(NIX_TOOL_BIN, "nix"), "--extra-experimental-features", "nix-command", "path-info", "--closure-size", profile],
        timeoutMs: SIZE_QUERY_MS,
        workload: { class: "command" },
        kind: "probe",
        captureBytes: 4096,
    });
    const bytes = ran.exitCode === 0 ? Number(ran.stdout.trim().split(/\s+/).at(-1)) : Number.NaN;
    return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : undefined;
};

/**
 * The Environment card's row for the profile, read off its current generation: no probe runs, so a profile of hundreds
 * of commands costs a directory listing. None while there is no profile. Its origin is `custom` (an agent asked
 * for it for this workspace) with no `block`, so no overlay Remove is offered: `environment nix remove` is how.
 */
export const nixProfileItems = async (profile: string = nixProfilePath()): Promise<EnvironmentItem[]> => {
    const link = await readlink(profile).catch(undefinedIfMissing);
    if (link === undefined) {
        return [];
    }
    const generation = /-(\d+)-link$/.exec(link)?.[1];
    const packages = (await nixProfilePackages(profile)) ?? [];
    const commands = ((await readdir(join(profile, "bin")).catch(undefinedIfMissing)) ?? []).toSorted();
    const item: EnvironmentItem = {
        id: "nix:profile",
        name: "Nix profile",
        origin: "custom",
        originLabel: `environment nix${generation === undefined ? "" : `, generation ${generation}`}`,
        state: "active",
        tools: commands.slice(0, TOOLS_SHOWN).map((name) => ({ name })),
        purpose: "Packages from nixpkgs in this sandbox's own store: kept across image updates, changed with `environment nix` without a rebuild.",
        detail:
            packages.length === 0
                ? "No package is declared in .intentic/config/nix/packages.nix."
                : `Declared in .intentic/config/nix/packages.nix: ${packages.join(", ")}.${commands.length > TOOLS_SHOWN ? ` ${commands.length} commands in all.` : ""}`,
    };
    return [item];
};
