import type { HomeFolder } from "../../../app-state/homes/home-folders.js";

/* WHICH OF THE HOME'S FOLDERS ARE ONE APP'S (2026-12-27), so copying an app takes its settings, data and sign-ins and
 * nobody else's. An app of the catalog is looked up here, where its folder is named otherwise than the app, or where a
 * copy of its sign-in would not work. Any other app's are found by name: Electron and most toolkits name the folder after
 * the app, its package or its program (`~/.config/Postman`, `~/.config/obs-studio`). */

export interface KnownApp {
    // `<home folder>/<name directly in it>`; a home folder alone is the app's own altogether.
    readonly folders: readonly string[];
    // It has nothing to sign in to, so its settings travel without the owner's leave for credentials.
    readonly signsIn?: false;
    // Its sign-in belongs to one computer, and why: it arrives installed, and is signed in here.
    readonly onePlace?: string;
    // Paths in a home folder left behind: what the app downloads again by itself at its next start.
    readonly fetched?: RegExp;
    // It arrives with everything but the sign-in, which is locked to the machine it was made on.
    readonly signInAgain?: true;
}

const plain = (...folders: string[]): KnownApp => ({ folders, signsIn: false });
const keeping = (...folders: string[]): KnownApp => ({ folders });

export const KNOWN_APPS: Readonly<Record<string, KnownApp>> = {
    // Its package holds a starter alone, which downloads Discord itself into its settings: half a gigabyte, in a folder a
    // version, with a record of what is there.
    discord: {
        folders: ["config/discord"],
        fetched: /^discord\/(app-[^/]+|\d+(\.\d+)+|Discord|install-state|installer\.db|module_data|updater_launcher\.log)$/u,
    },
    slack: keeping("config/Slack"),
    zoom: keeping("zoom", "config/zoom.conf", "config/zoomus.conf"),
    telegram: { folders: ["data/TelegramDesktop"], onePlace: "Telegram signs out a session used from two computers." },
    signal: { folders: ["config/Signal"], onePlace: "Signal links each computer by itself, with a code you scan on your phone." },
    element: { folders: ["config/Element"], onePlace: "Matrix gives each device its own keys, so a copy could not read your messages." },
    thunderbird: keeping("thunderbird"),
    mumble: keeping("config/Mumble", "data/Mumble"),
    libreoffice: plain("config/libreoffice"),
    onlyoffice: keeping("config/onlyoffice", "data/onlyoffice"),
    joplin: keeping("config/Joplin", "config/joplin-desktop"),
    xournalpp: plain("config/xournalpp"),
    gimp: plain("config/GIMP"),
    inkscape: plain("config/inkscape"),
    krita: plain("config/kritarc", "config/kritadisplayrc", "config/kritashortcutsrc", "data/krita", "data/krita.log"),
    blender: plain("config/blender"),
    freecad: plain("config/FreeCAD", "data/FreeCAD"),
    kicad: plain("config/kicad", "data/kicad"),
    vlc: plain("config/vlc", "data/vlc"),
    audacity: plain("config/audacity", "data/audacity"),
    kdenlive: plain("config/kdenliverc", "config/kdenlive-layoutsrc", "data/kdenlive"),
    handbrake: plain("config/ghb"),
    spotify: { folders: ["config/spotify"], signInAgain: true },
    mpv: plain("config/mpv"),
    "xnview-mp": plain("config/xnviewmp"),
    firefox: keeping("mozilla", "config/mozilla"),
    vscode: keeping("config/Code", "vscode"),
    vscodium: keeping("config/VSCodium", "vscode-oss"),
    filezilla: keeping("config/filezilla"),
    putty: keeping("putty"),
    qbittorrent: keeping("config/qBittorrent", "data/qBittorrent"),
    wireshark: plain("config/wireshark"),
    keepass: keeping("config/KeePass"),
    dbeaver: keeping("data/DBeaverData"),
    // Its games and its own client are gigabytes it downloads again; its sign-in is locked to the machine.
    steam: {
        folders: ["data/Steam", "steam"],
        fetched: /\/(steamapps|appcache|package|ubuntu12_32|ubuntu12_64|steamrt64|logs|depotcache)$/u,
        signInAgain: true,
    },
    supertuxkart: plain("config/supertuxkart", "data/supertuxkart"),
    "0ad": plain("config/0ad", "data/0ad"),
};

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

/** The folders of the home that are this app's, among what stands in each home folder. Pure. */
export const appFolders = (app: AppNames, standing: ReadonlyMap<HomeFolder["id"], readonly string[]>): AppFolder[] => {
    const known = app.listing === undefined ? undefined : KNOWN_APPS[app.listing];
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
