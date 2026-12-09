import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { undefinedIfMissing } from "@intentic/base/errors";
import { packageRoot } from "@intentic/constants/node";
import type { NixBlockCoverage, NixCoverage } from "@intentic/sandbox-contract/schemas/environment";
import { z } from "zod";
import type { Services } from "../../composition.js";
import { bakedPackHash, listPacks } from "../../image/packs.js";
import { opt } from "../../opt.js";
import { APP_MARKER } from "../apps/apps.js";
import { customPath } from "../overlay.js";
import { blockCommands, blockTools, type OverlayBlock, splitBlocks, uniqueBlocks } from "../overlay-blocks.js";
import { nixProfileEnv } from "./nix-profile-env.js";
import {
    declaredNixPackages,
    NIX_PROFILE_ENV_DIR,
    nixKeptPath,
    nixPackagesPath,
    nixProfilePackages,
    nixProfilePath,
    nixProfileState,
} from "./nix-profile.js";

/* FROM THE OVERLAY TO THE NIX PROFILE, ONE BLOCK AT A TIME (2026-12-09, after bud-5quq moved this workspace by hand).
   A sandbox made before the Nix profile carries its CLIs and toolchains as hand-written custom blocks, which every
   Intentic update installs again. Moving one is judgment (which attributes, which licences, whether the workspace still
   builds), so an agent does it (the environment skill's "Moving overlay blocks to Nix"); what is mechanical is here:
   what a block gives the container, and whether the profile gives the same, which `environment retire` must hear
   before a block may leave the image (needs/kinds/environment-need.ts), and which blocks the card offers to move.

   What a block gives is read from evidence, never guessed: the commands blockTools names (a version check, a file put
   in a bin directory, an npm global, an apt package of that name), the bin files dpkg lists for each apt package it
   names, every executable in a directory its `ENV PATH` adds, and the variables its other ENV lines set. A command is
   listed only where the container has it now, and an apt package the base image installs as well is left out: taking
   the block away does not take that one away. What evidence misses (a metapackage's commands, a library) the agent's
   own check of the workspace's builds has to find, which is why the skill asks for it before the retirement. */

// Where the image and an overlay put commands; a block's own PATH directories are searched first.
const IMAGE_DIRS = ["/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin"];
const DPKG_INFO = "/var/lib/dpkg/info";
// A file dpkg installed onto PATH: /usr/bin/x, /usr/sbin/x, /bin/x, /sbin/x.
const DPKG_BIN = /^\/(?:usr\/)?s?bin\/([^/]+)$/;

// What reads as the image's alone, judged on the block's instructions (its comments may name anything): the overlay
// keeps it, so the card does not offer to move it. An agent may still retire one; the coverage check is the same.
const STAYS: readonly (readonly [RegExp, string])[] = [
    [/\b(?:nvidia|cuda|cudnn|rocm|vulkan|mesa)\b/i, "a GPU stack matched to the host's driver"],
    [/\b(?:systemctl|systemd|update-rc\.d)\b|\/etc\/init\.d\//, "a system service"],
    [/\b(?:docker(?:-ce|\.io)?|podman|containerd)\b/i, "a container engine"],
    [/\bdpkg\s+-i\b|\.deb\b/, "a vendor .deb"],
    [/\/etc\/apt\/(?:sources\.list\.d|keyrings|trusted\.gpg)/, "packages from an apt repository of its own"],
];

// Dockerfile text without its comment lines.
const withoutComments = (text: string): string =>
    text
        .split("\n")
        .filter((line) => !line.trim().startsWith("#"))
        .join("\n");

// The block's instruction lines without their comments, unfolded.
const instructions = (body: string): string => withoutComments(blockCommands(body).replace(/\\\n\s*/g, " "));

/** Why a block reads as one the image must keep, or undefined for one that could move to the profile. Pure. */
export const staysInImage = (body: string): string | undefined => {
    if (body.trimStart().startsWith(APP_MARKER)) {
        return "an app installed by name (`environment install`): a desktop app from Nix cannot see the image's graphics drivers";
    }
    const commands = instructions(body);
    return STAYS.find(([pattern]) => pattern.test(commands))?.[1];
};

// ENV's pairs, `NAME=value` with the value bare, "double" or 'single' quoted.
const ENV_PAIR = /([A-Za-z_][A-Za-z0-9_]*)=("(?:[^"\\]|\\.)*"|'[^']*'|\S*)/g;
const unquote = (value: string): string => (/^(["']).*\1$/s.test(value) ? value.slice(1, -1) : value);

/** The variables a block's ENV lines set, in both spellings (`ENV A=1 B=2`, the legacy `ENV A 1`), the last set winning. Pure. */
export const blockEnv = (body: string): Map<string, string> => {
    const env = new Map<string, string>();
    for (const line of body.replace(/\\\n\s*/g, " ").split("\n")) {
        const rest = /^\s*ENV\s+(.+)$/i.exec(line)?.[1]?.trim();
        if (rest === undefined) {
            continue;
        }
        const legacy = /^([A-Za-z_][A-Za-z0-9_]*)\s+(.+)$/.exec(rest);
        if (legacy?.[1] !== undefined && legacy[2] !== undefined) {
            env.set(legacy[1], unquote(legacy[2].trim()));
            continue;
        }
        for (const [, name, value] of rest.matchAll(ENV_PAIR)) {
            if (name !== undefined) {
                env.set(name, unquote(value ?? ""));
            }
        }
    }
    return env;
};

/** The directories a block's `ENV PATH` adds, the image's own and `$PATH` itself aside. Pure. */
export const blockPathDirs = (env: ReadonlyMap<string, string>): string[] =>
    (env.get("PATH") ?? "").split(":").filter((dir) => dir.startsWith("/") && !IMAGE_DIRS.includes(dir));

// What the coverage is read from; every path a parameter so a suite reads folders of its own.
export interface CoverageInput {
    // The approved custom section, and the blocks an agent recorded as staying (block name to why).
    readonly custom: string;
    readonly kept: Readonly<Record<string, string>>;
    // The base image's own Dockerfile text, baked packs included: the apt packages it installs are not the block's to lose.
    readonly base: string;
    readonly profile?: string;
    readonly dpkgInfo?: string;
    readonly imageDirs?: readonly string[];
}

const listing = async (dir: string): Promise<readonly string[]> => (await readdir(dir).catch(undefinedIfMissing)) ?? [];

const executable = async (path: string): Promise<boolean> => {
    const info = await stat(path).catch(undefinedIfMissing);
    return info !== undefined && info.isFile() && (info.mode & 0o111) !== 0;
};

// The bin files dpkg lists for each package, a multi-arch package's `<name>:<arch>.list` too.
const dpkgCommands = async (dpkgInfo: string, packages: readonly string[]): Promise<string[]> => {
    if (packages.length === 0) {
        return [];
    }
    const lists = await listing(dpkgInfo);
    const files = packages.flatMap((pkg) => lists.filter((file) => file === `${pkg}.list` || (file.startsWith(`${pkg}:`) && file.endsWith(".list"))));
    const texts = await Promise.all(files.map(async (file) => (await readFile(join(dpkgInfo, file), "utf8").catch(undefinedIfMissing)) ?? ""));
    return texts.flatMap((text) => text.split("\n").flatMap((line) => DPKG_BIN.exec(line.trim())?.[1] ?? []));
};

/** What each approved custom block gives the container and whether the Nix profile gives it too. */
export const coverageOf = async (input: CoverageInput): Promise<NixCoverage> => {
    const profile = input.profile ?? nixProfilePath();
    const imageDirs = input.imageDirs ?? IMAGE_DIRS;
    const blocks = uniqueBlocks(splitBlocks(input.custom.trim())).filter((block) => block.name !== "");
    const packages = await nixProfilePackages(profile);
    const generation = packages === undefined ? undefined : (await nixProfileState(profile))?.generation;
    const inProfile = new Set(packages === undefined ? [] : await listing(join(profile, "bin")));
    const profileVariables = new Set(Object.keys(await nixProfileEnv({}, join(profile, NIX_PROFILE_ENV_DIR))));
    const envs = blocks.map((block) => blockEnv(block.body));
    // Every overlay PATH directory, since a block installs into another's (cargo-xwin into rust's CARGO_HOME).
    const searchDirs = [...new Set(envs.flatMap(blockPathDirs)), ...imageDirs];
    const listings = new Map(await Promise.all(searchDirs.map(async (dir) => [dir, new Set(await listing(dir))] as const)));
    const at = async (command: string, dirs: readonly string[] = searchDirs): Promise<string | undefined> => {
        for (const dir of dirs) {
            if (listings.get(dir)?.has(command) === true && (await executable(join(dir, command)))) {
                return dir;
            }
        }
        return undefined;
    };
    // The base image's instructions alone (a path its comments name is no install): bun, which it copies to
    // /usr/local/bin, stays whatever a block that installs it again says.
    const baseTools = blockTools({ name: "", body: withoutComments(input.base) });
    const inBase = new Set([...baseTools.packages, ...baseTools.candidates]);

    const covered = async (block: OverlayBlock, env: ReadonlyMap<string, string>): Promise<NixBlockCoverage> => {
        const tools = blockTools(block);
        const claimed = [
            ...tools.candidates.filter((name) => !inBase.has(name)),
            ...(await dpkgCommands(
                input.dpkgInfo ?? DPKG_INFO,
                tools.packages.filter((pkg) => !inBase.has(pkg)),
            )),
        ];
        // A command in the block's own PATH directory that the image's directories have too, and that the block does not
        // put there itself, still runs once the block is gone (the Android SDK's sqlite3 beside the image's).
        const fromDirs = (await Promise.all(blockPathDirs(env).map(async (dir) => (await listing(dir)).map((name) => ({ name, dir }))))).flat();
        const ownExecutables = await Promise.all(
            fromDirs.map(async (entry) =>
                (await executable(join(entry.dir, entry.name))) && (claimed.includes(entry.name) || (await at(entry.name, imageDirs)) === undefined)
                    ? [entry.name]
                    : [],
            ),
        );
        const named = [...claimed, ...ownExecutables.flat()];
        const commands: NixBlockCoverage["commands"] = [];
        for (const name of [...new Set(named)].toSorted()) {
            const where = await at(name);
            if (where !== undefined) {
                commands.push({ name, nix: inProfile.has(name), at: where });
            }
        }
        const variables = [...env.keys()].filter((name) => name !== "PATH").map((name) => ({ name, nix: profileVariables.has(name) }));
        const kept = input.kept[block.name];
        return {
            block: block.name,
            ...opt("stays", kept ?? staysInImage(block.body)),
            ...opt("kept", kept === undefined ? undefined : (true as const)),
            commands,
            variables,
        };
    };
    return {
        ...opt("profile", packages === undefined ? undefined : { ...opt("generation", generation), packages }),
        blocks: await Promise.all(blocks.map((block, index) => covered(block, envs[index] ?? new Map()))),
    };
};

/** What a block gives that the profile does not: the names `environment retire` must hear in `--without`. Pure. */
export const uncoveredOf = (block: NixBlockCoverage): string[] => [
    ...block.commands.filter((command) => !command.nix).map((command) => command.name),
    ...block.variables.filter((variable) => !variable.nix).map((variable) => variable.name),
];

// bin/environment-retire.mjs writes it: block name to the reason it stays.
const KeptSchema = z.record(z.string(), z.string());

/** The recorded `environment retire --keep` decisions; a file that is missing or not a map of strings is none. Pure. */
export const parseKept = (text: string | undefined): Record<string, string> => {
    try {
        const parsed = KeptSchema.safeParse(JSON.parse(text ?? "{}"));
        return parsed.success ? parsed.data : {};
    } catch {
        // allow(silent-catch): an unreadable record keeps nothing back, so the card offers every block again.
        return {};
    }
};

/** The approved custom blocks that could move to the profile: not ones that read as the image's, nor ones recorded as staying. Pure. */
export const migratableBlocks = (custom: string, kept: Readonly<Record<string, string>>): string[] =>
    uniqueBlocks(splitBlocks(custom.trim()))
        .filter((block) => block.name !== "" && kept[block.name] === undefined && staysInImage(block.body) === undefined)
        .map((block) => block.name);

// The base image's own steps, and every pack it bakes: what the image installs whatever the overlay says.
const baseDockerfiles = async (): Promise<string> => {
    const own = (await readFile(join(packageRoot(import.meta.url), "Dockerfile"), "utf8").catch(undefinedIfMissing)) ?? "";
    const baked = await Promise.all((await listPacks()).map(async (pack) => ((await bakedPackHash(pack.name)) === pack.hash ? pack.content : "")));
    return [own, ...baked].join("\n");
};

/** The coverage of this sandbox's approved custom section, for GET /environment/nix-coverage and `environment retire`. */
export const readNixCoverage = async (services: Services): Promise<NixCoverage> =>
    coverageOf({
        custom: (await services.files.read(customPath(services))) ?? "",
        kept: parseKept(await services.files.read(nixKeptPath(services.workspace.root))),
        base: await baseDockerfiles(),
    });

/** An approved custom block's steps by its exact name, undefined for none: what `environment retire` takes out. */
export const approvedBlock = async (services: Services, name: string): Promise<string | undefined> =>
    uniqueBlocks(splitBlocks(((await services.files.read(customPath(services))) ?? "").trim())).find((block) => block.name === name)?.body;

/** The attributes the workspace's packages.nix declares, which a retirement's replacements must be among. */
export const declaredNix = async (services: Services): Promise<string[]> =>
    declaredNixPackages((await services.files.read(nixPackagesPath(services.workspace.root))) ?? "");
