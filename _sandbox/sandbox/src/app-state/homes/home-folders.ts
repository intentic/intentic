import { basename, join } from "node:path";
import { skippedAnywhere } from "../state-leavings.js";

/* THE FOLDERS OF THE HOME WHERE APPS KEEP WHAT IS THE OWNER'S (2026-12-27): settings, data and sign-ins. The home is the
 * container's own layer, which an update or a rebuild replaces, so these live on the history volume instead (`app-homes/`,
 * place-homes.ts), and an app stays signed in. The rest of the home stays the container's: it belongs to the image, or to
 * a store of the daemon's that already puts it back (~/.ssh, ~/.claude). */

export interface HomeFolder {
    // Its folder's name under `app-homes/`, and the app-state snapshots' name for it.
    readonly id: string;
    // Below the home, forward slashes.
    readonly path: string;
    readonly about: string;
    // Folders directly inside that stay the container's: an agent tool's or a toolchain's, which the image or its
    // environment installs, so an older copy off the volume must never stand in for them.
    readonly programs: readonly string[];
    // The whole folder is one app's, rather than a folder for each app in it.
    readonly oneApp?: true;
}

// The image's agent tools and toolchains keep their own state under ~/.config and ~/.local/share: it changes every turn
// (which would make every snapshot a fresh copy) and is the agent's, not an app's.
const AGENT_TOOLS = ["devin", "opencode", "flutter", "google-chrome-for-testing"];

// What package managers install into ~/.local/share: programs and their stores, gigabytes of them.
const TOOLCHAINS = ["pnpm", "uv", "mise", "pipx", "fnm", "nvm", "virtualenv", "virtualenvs", "pypoetry", "containers", "kotlin", "claude"];

// What the sandbox itself keeps there, made again in each container: its certificate authority (`intentic`) and the
// browsers' trust in it (`pki`), and the launcher's entries of programs that are in the container's layer too.
const SANDBOX_DATA = ["intentic", "pki", "applications"];

// An app that keeps everything in a folder of its own directly in the home.
const own = (name: string, app: string): HomeFolder => ({
    id: name,
    path: `.${name}`,
    about: `${app}'s settings and data (~/.${name})`,
    programs: [],
    oneApp: true,
});

export const HOME_FOLDERS: readonly HomeFolder[] = [
    // `pulse` is the sandbox's own sound server's.
    { id: "config", path: ".config", about: "App settings (~/.config)", programs: [...AGENT_TOOLS, "pulse"] },
    // Flatpak's installation is rebuilt by the environment; its apps' own data is in ~/.var/app.
    { id: "data", path: ".local/share", about: "App data (~/.local/share)", programs: [...AGENT_TOOLS, ...TOOLCHAINS, ...SANDBOX_DATA, "flatpak"] },
    { id: "flatpak", path: ".var/app", about: "Flatpak apps' data (~/.var/app)", programs: [] },
    own("mozilla", "Firefox"),
    own("thunderbird", "Thunderbird"),
    own("zoom", "Zoom"),
    own("steam", "Steam"),
    own("vscode", "Visual Studio Code"),
    own("vscode-oss", "VSCodium"),
    own("putty", "PuTTY"),
    own("minecraft", "Minecraft"),
    own("purple", "Pidgin"),
    own("java", "Java apps"),
    own("wine", "Wine"),
];

export const homePath = (home: string, folder: Pick<HomeFolder, "path">): string => join(home, folder.path);

// `app-homes/` on the history volume, one folder for each of HOME_FOLDERS.
export const appHomesDir = (historyRoot: string): string => join(historyRoot, "app-homes");

/** Whether a bundle leaves out a path of the history volume below `app-homes/`: what an app rebuilds by itself, the
 *  container's own folders, and a snapshot on its way in. */
export const leftOutOfBundle = (relPath: string, isDir: boolean): boolean => {
    const [root, id, top, below] = relPath.split("/");
    return (
        root === "app-homes" &&
        id !== undefined &&
        (skippedAnywhere(basename(relPath), isDir) ||
            // Flatpak's `<app>/cache`.
            (id === "flatpak" && below === "cache") ||
            !HOME_FOLDERS.some((folder) => folder.id === id && (top === undefined || !folder.programs.includes(top))))
    );
};
