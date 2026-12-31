import type { AppBuild, AppFile, AppMark } from "@intentic/sandbox-contract/schemas/native-apps";
import { demoState } from "../../states";
import { DEMO_DAEMON_ORIGIN } from "../../transport";
import { land, landOnPc } from "../sends/arrivals";

// INSTALLERS AMONG WHAT WAS DOWNLOADED (`?installs=`), and what the sandbox reads off each (GET /apps/file): one of an app the
// catalog has for Linux, one of an app nobody knows, a Debian package, one for another Linux and a script.

const MB = 1_048_576;
const MINUTE = 60_000;

interface Installer {
    readonly file: string;
    readonly size: number;
    readonly ago: number;
    readonly host: string;
    readonly build: AppBuild;
    readonly name: string;
    readonly mark: AppMark;
    readonly publisher?: string;
    readonly version?: string;
    readonly listing?: string;
}

const INSTALLERS: readonly Installer[] = [
    {
        file: `DiscordSetup.exe`,
        size: 112 * MB,
        ago: 2 * MINUTE,
        host: `discord.com`,
        build: `windows`,
        name: `Discord`,
        mark: { slug: `discord`, color: `#5865F2` },
        publisher: `Discord Inc.`,
        version: `1.0.9187`,
        listing: `discord`,
    },
    {
        file: `KilnPlannerSetup-3.2.exe`,
        size: 38 * MB,
        ago: 34 * MINUTE,
        host: `kilnworks.test`,
        build: `windows`,
        name: `Kiln Planner`,
        mark: { color: `#C05621` },
        publisher: `Kilnworks Ltd`,
        version: `3.2.0`,
    },
    {
        file: `glaze-mixer_1.4.2_amd64.deb`,
        size: 21 * MB,
        ago: 80 * MINUTE,
        host: `claybook.test`,
        build: `linux`,
        name: `glaze-mixer`,
        mark: { color: `#2F855A` },
        publisher: `Claybook`,
        version: `1.4.2`,
    },
    { file: `studio-ledger-2.0.x86_64.rpm`, size: 54 * MB, ago: 200 * MINUTE, host: `ledger.test`, build: `linux`, name: `studio-ledger`, mark: { color: `#2B6CB0` } },
    { file: `install-potter.sh`, size: 14_200, ago: 300 * MINUTE, host: `potter.test`, build: `linux`, name: `potter`, mark: { color: `#6B46C1` } },
];

const asked = demoState(`installs`);

/** Whether this sandbox runs Windows installers yet; one that does not adds that first, and may restart for it. */
let lacksSupport = asked === `support` || asked === `restarts`;
export const windowsSupport = {
    lacking: (): boolean => lacksSupport,
    added: (): void => {
        lacksSupport = false;
    },
    needed: (build: AppBuild): AppFile[`support`] => (lacksSupport && build === `windows` ? { what: `windows`, bytes: 2_684_354_560, restarts: asked === `restarts` } : undefined),
};

if (asked !== undefined) {
    for (const { file, size, ago, host } of INSTALLERS) {
        const how = { at: Date.now() - ago, origin: DEMO_DAEMON_ORIGIN, from: { kind: `web` as const, host } };
        if (asked === `pc`) {
            landOnPc(file, size, how);
        } else {
            land(file, size, how);
        }
    }
}

const fileOf = (path: string): string => path.slice(path.lastIndexOf(`/`) + 1);

/** What the sandbox reads off the file at `path`: the installer as written down above, else what its name says. */
export const describeInstaller = (path: string): AppFile => {
    const file = fileOf(path);
    const known = INSTALLERS.find((one) => one.file === file);
    if (known === undefined) {
        const build: AppBuild = /\.(?:exe|msi|msix|appx)$/iu.test(file) ? `windows` : /\.(?:dmg|pkg)$/iu.test(file) ? `macos` : `linux`;
        return { file, size: 30 * MB, name: file.replace(/\.[^.]+$/u, ``), mark: { color: `#64748B` }, build, support: windowsSupport.needed(build) };
    }
    const { ago: _ago, host, file: _file, ...said } = known;
    return { ...said, file, from: { kind: `web`, host }, support: windowsSupport.needed(known.build) };
};
