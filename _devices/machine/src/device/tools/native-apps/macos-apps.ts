import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { parseJsonWith } from "@intentic/base/json";
import { runBounded } from "@intentic/base/process";
import { homeDir } from "@intentic/local-agent";
import { z } from "zod";
import { appIdFrom, iconUrl, type PlatformApp, type RunningPrograms } from "./app-reading.js";

/* THE PROGRAMS WITH A WINDOW ON A MAC (2026-12-21): the app bundles in /Applications and ~/Applications, as the Finder's
   Applications folder shows them (Apple's own, in /System/Applications, are not the owner's to install or remove). Each
   bundle's Info.plist is read through `plutil` (a binary plist reads the same), its icon converted to a 32-pixel PNG by
   `sips`, and its Homebrew cask, where it came from one, read from `brew info --installed`. Untested on a Mac: this
   computer's agent has been run on Linux and Windows only. */

const output = async (command: string, args: readonly string[], timeoutMs = 15_000): Promise<string> => {
    const result = await runBounded(command, args, { timeoutMs, maxOutput: 4_000_000 });
    return result.spawnError === undefined && result.exitCode === 0 ? result.stdout.text : "";
};

const InfoSchema = z.looseObject({
    CFBundleIdentifier: z.string().optional().catch(undefined),
    CFBundleName: z.string().optional().catch(undefined),
    CFBundleDisplayName: z.string().optional().catch(undefined),
    CFBundleShortVersionString: z.string().optional().catch(undefined),
    CFBundleIconFile: z.string().optional().catch(undefined),
});

// `brew info --cask --installed --json=v2`: each cask's token and the app bundles it put in place.
const BrewInfoSchema = z.object({
    casks: z
        .array(z.object({ token: z.string(), artifacts: z.array(z.unknown()).catch([]) }))
        .catch([]),
});

// The bundle file names each installed cask put in place, by name: `{ "Discord.app": "discord" }`. Pure.
export const caskApps = (text: string): Map<string, string> => {
    const info = parseJsonWith(text, BrewInfoSchema);
    if (info === undefined) {
        return new Map();
    }
    return new Map(
        info.casks.flatMap((cask) =>
            cask.artifacts.flatMap((artifact) => {
                const apps = z.object({ app: z.array(z.unknown()) }).safeParse(artifact);
                return apps.success ? apps.data.app.filter((app): app is string => typeof app === "string").map((app) => [basename(app), cask.token] as const) : [];
            }),
        ),
    );
};

const BREW = ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"];
const brewPath = async (): Promise<string | undefined> => {
    for (const path of BREW) {
        // in order: Apple silicon's prefix first
        if ((await output(path, ["--version"])) !== "") {
            return path;
        }
    }
    return undefined;
};

// Icons converted once per bundle for the agent's life.
const icons = new Map<string, string | undefined>();

const bundleIcon = async (bundle: string, iconFile: string | undefined): Promise<string | undefined> => {
    if (icons.has(bundle)) {
        return icons.get(bundle);
    }
    let url: string | undefined;
    if (iconFile !== undefined) {
        const icns = join(bundle, "Contents", "Resources", iconFile.endsWith(".icns") ? iconFile : `${iconFile}.icns`);
        const scratch = await mkdtemp(join(tmpdir(), "intentic-icon-"));
        try {
            const png = join(scratch, "icon.png");
            await output("sips", ["-s", "format", "png", "-Z", "32", icns, "--out", png]);
            // allow(silent-catch): sips could not convert it; the app is drawn with its letter
            const bytes = await readFile(png).catch(() => undefined);
            url = bytes === undefined ? undefined : iconUrl(bytes, "png");
        } finally {
            await rm(scratch, { recursive: true, force: true });
        }
    }
    icons.set(bundle, url);
    return url;
};

export const readMacApps = async (): Promise<PlatformApp[]> => {
    const folders = ["/Applications", join(homeDir(), "Applications")];
    // allow(silent-catch): a folder that is not there holds no apps
    const bundles = (await Promise.all(folders.map(async (folder) => (await readdir(folder).catch((): string[] => [])).filter((name) => name.endsWith(".app")).map((name) => join(folder, name))))).flat();
    const brew = await brewPath();
    const casks = brew === undefined ? new Map<string, string>() : caskApps(await output(brew, ["info", "--cask", "--installed", "--json=v2"], 60_000));
    const apps = await Promise.all(
        bundles.map(async (bundle): Promise<PlatformApp | undefined> => {
            const info = parseJsonWith(await output("plutil", ["-convert", "json", "-o", "-", join(bundle, "Contents", "Info.plist")]), InfoSchema);
            if (info === undefined) {
                return undefined;
            }
            const cask = casks.get(basename(bundle));
            return {
                id: appIdFrom(info.CFBundleIdentifier ?? bundle, "app"),
                name: info.CFBundleDisplayName ?? info.CFBundleName ?? basename(bundle, ".app"),
                version: info.CFBundleShortVersionString,
                icon: await bundleIcon(bundle, info.CFBundleIconFile),
                package: cask === undefined ? undefined : { manager: "brew", id: cask },
                launch: { kind: "bundle", path: bundle },
                running: { paths: [], names: [], under: `${bundle}/Contents/MacOS/` },
            };
        }),
    );
    return apps.filter((app) => app !== undefined).toSorted((one, other) => one.name.localeCompare(other.name));
};

export const readMacRunning = async (): Promise<RunningPrograms> => {
    const paths = (await output("ps", ["-axo", "comm="]))
        .split("\n")
        .map((line) => line.trim().toLowerCase())
        .filter((line) => line !== "");
    return { paths: new Set(paths), names: new Set(paths.map((path) => basename(path))), flatpaks: new Set() };
};

export const launchMacApp = async (bundle: string): Promise<void> => {
    const result = await runBounded("open", [bundle], { timeoutMs: 30_000 });
    if (result.spawnError !== undefined || result.exitCode !== 0) {
        throw new Error(`Could not open it: ${result.stderr.text.trim() || (result.spawnError?.message ?? `open exited ${String(result.exitCode)}`)}`);
    }
};

export const macBrew = brewPath;
