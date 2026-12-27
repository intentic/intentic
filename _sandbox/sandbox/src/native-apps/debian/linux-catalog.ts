import type { AppCategory, AppListing } from "@intentic/sandbox-contract/schemas/native-apps";
import { opt } from "../../opt.js";

/* THE LINUX CATALOG (2026-12-21): popular programs with a window, as Get apps lists them, whatever place could run
   each. Every package id was looked up on 2026-12-21: `debian` in Debian trixie's main archive (apt-cache, and its
   Contents index for the desktop ids below), `flatpak` on Flathub's API, `winget` in microsoft/winget-pkgs' manifests,
   `brew` on formulae.brew.sh's cask API, leaving out casks it marks deprecated. A mark's slug is one simple-icons 13
   ships (`icons/<slug>.svg`), coloured with its own hex; an app simple-icons has no mark for gets a colour alone.
   A listing id that the Windows catalog (extensions/windows-apps catalog/catalog.json) also has is spelled as it
   spells it (`discord`, `vlc`, `putty`, `keepass`, `xnview-mp`, `steam`, `itch`), since one id is one listing across
   sources. Kept as a module rather than a .json file: the image ships the compiled dist/, never src/.

   Beside each listing, what only this sandbox's source needs (`SandboxApp`): the desktop ids its Debian or vendor
   package installs, the first being the app's own window (a package's other entries are parts of it: calibre's
   e-book viewer, KiCad's PCB editor), and whether it needs a GPU to be usable at all.

   (2026-12-27) An app Debian does not carry installs from its maker's own package (`vendor`, bin/vendor-packages.mjs):
   until then Discord, Slack, Signal and a dozen more were "Not offered here" in the one place meant to run them. What
   is left without a way in here ships no Debian package at all (Telegram, Postman, itch), or needs 32-bit libraries and
   a GPU and comes from the Windows apps source (Steam). */

export interface CatalogApp extends AppListing {
    readonly sandbox?: SandboxApp;
}

export interface SandboxApp {
    // Desktop file ids without `.desktop`, the app's main window first.
    readonly desktop?: readonly string[];
    // The package its maker publishes, by its name in bin/vendor-packages.mjs, where Debian has none (`packages.debian`).
    readonly vendor?: string;
    // Given to the program at every start, before what its desktop entry gives it.
    readonly args?: readonly string[];
    // Refuses to run as root, which everything here is: started as an ordinary user instead (AS_USER).
    readonly asUser?: true;
    // Folders under the home folder it keeps its user in, sign-in included, kept across rebuilds (homes.ts).
    readonly keeps?: readonly string[];
    // 3D games that crawl on the CPU renderer this sandbox draws with: blocked here until a GPU is lent.
    readonly gpu?: true;
}

// Chromium and Electron draw through /dev/shm, which Docker makes 64 MB unless told otherwise: Discord's page died on its
// sign-in screen there, and drew with this (2026-12-27). They use /tmp instead. Joplin reads its own arguments and stops
// at one it does not know, so it goes without.
const SMALL_SHM = "--disable-dev-shm-usage";

// Slack and Element switch Chromium's own sandbox back on in their code, whatever they are started with, and Chromium will
// not run one as root: their windows stayed blank. ONLYOFFICE ends as it starts as root (2026-12-27). In a user namespace the program is user 1000 to itself and
// root to everything outside it, so its files stay where they are and are still its own.
const AS_USER: readonly string[] = ["unshare", "--user", "--map-user=1000", "--map-group=1000", "--"];

const app = (
    id: string,
    name: string,
    summary: string,
    category: AppCategory,
    publisher: string,
    homepage: string,
    mark: AppListing["mark"],
    builds: AppListing["builds"],
    packages: AppListing["packages"],
    sandbox?: SandboxApp,
): CatalogApp => ({ id, name, summary, category, publisher, homepage, mark, builds, packages, ...opt("sandbox", sandbox) });

const ALL: AppListing["builds"] = ["linux", "windows", "macos"];

export const LINUX_CATALOG: readonly CatalogApp[] = [
    // Chat
    app("discord", "Discord", "Voice, video and text chat for friends and communities", "chat", "Discord Inc.", "https://discord.com", { slug: "discord", color: "#5865F2" }, ALL, {
        flatpak: "com.discordapp.Discord",
        winget: "Discord.Discord",
        brew: "discord",
    }, {
        desktop: ["discord"],
        vendor: "discord",
        args: [SMALL_SHM],
        keeps: [".config/discord"],
    }),
    app("slack", "Slack", "Team messaging in channels, with calls and huddles", "chat", "Slack Technologies", "https://slack.com", { slug: "slack", color: "#4A154B" }, ALL, {
        flatpak: "com.slack.Slack",
        winget: "SlackTechnologies.Slack",
        brew: "slack",
    }, {
        desktop: ["slack"],
        vendor: "slack-desktop",
        args: [SMALL_SHM],
        asUser: true,
        keeps: [".config/Slack"],
    }),
    app("zoom", "Zoom", "Video meetings, webinars and team chat", "chat", "Zoom Communications", "https://zoom.us", { slug: "zoom", color: "#0B5CFF" }, ALL, {
        flatpak: "us.zoom.Zoom",
        winget: "Zoom.Zoom",
        brew: "zoom",
    }, {
        desktop: ["Zoom"],
        vendor: "zoom",
        keeps: [".zoom"],
    }),
    app("telegram", "Telegram", "Fast cloud messaging with groups and channels", "chat", "Telegram FZ-LLC", "https://desktop.telegram.org", { slug: "telegram", color: "#26A5E4" }, ALL, {
        flatpak: "org.telegram.desktop",
        winget: "Telegram.TelegramDesktop",
        brew: "telegram-desktop",
    }),
    app("signal", "Signal", "End-to-end encrypted messages and calls", "chat", "Signal Foundation", "https://signal.org", { slug: "signal", color: "#3B45FD" }, ALL, {
        flatpak: "org.signal.Signal",
        winget: "OpenWhisperSystems.Signal",
        brew: "signal",
    }, {
        desktop: ["signal-desktop"],
        vendor: "signal-desktop",
        args: [SMALL_SHM],
        keeps: [".config/Signal"],
    }),
    app("element", "Element", "Secure chat and calls on the Matrix network", "chat", "Element", "https://element.io", { slug: "element", color: "#0DBD8B" }, ALL, {
        flatpak: "im.riot.Riot",
        winget: "Element.Element",
        brew: "element",
    }, {
        desktop: ["element-desktop"],
        vendor: "element-desktop",
        // This sandbox has no keyring, which Element otherwise asks about before it opens.
        args: [SMALL_SHM, "--storage-mode=allow-plaintext"],
        asUser: true,
        keeps: [".config/Element"],
    }),
    app("thunderbird", "Thunderbird", "Email, calendars and contacts", "chat", "MZLA Technologies", "https://www.thunderbird.net", { slug: "thunderbird", color: "#0A84FF" }, ALL, {
        debian: "thunderbird",
        flatpak: "org.mozilla.Thunderbird",
        winget: "Mozilla.Thunderbird",
        brew: "thunderbird",
    }, { desktop: ["thunderbird"], keeps: [".thunderbird"] }),
    app("mumble", "Mumble", "Low-latency voice chat for groups and gaming", "chat", "The Mumble project", "https://www.mumble.info", { slug: "mumble", color: "#000000" }, ALL, {
        debian: "mumble",
        flatpak: "info.mumble.Mumble",
        winget: "Mumble.Mumble.Client",
    }, { desktop: ["info.mumble.Mumble"] }),

    // Office
    app("libreoffice", "LibreOffice", "Documents, spreadsheets and presentations", "office", "The Document Foundation", "https://www.libreoffice.org", { slug: "libreoffice", color: "#18A303" }, ALL, {
        debian: "libreoffice",
        flatpak: "org.libreoffice.LibreOffice",
        winget: "TheDocumentFoundation.LibreOffice",
        brew: "libreoffice",
    }, { desktop: ["libreoffice-startcenter"] }),
    app("onlyoffice", "ONLYOFFICE Desktop Editors", "Documents, sheets and slides that keep Microsoft Office formats", "office", "Ascensio System", "https://www.onlyoffice.com", { slug: "onlyoffice", color: "#444444" }, ALL, {
        flatpak: "org.onlyoffice.desktopeditors",
        winget: "ONLYOFFICE.DesktopEditors",
        brew: "onlyoffice",
    }, {
        desktop: ["onlyoffice-desktopeditors"],
        vendor: "onlyoffice-desktopeditors",
        asUser: true,
        keeps: [".config/onlyoffice", ".local/share/onlyoffice"],
    }),
    app("obsidian", "Obsidian", "Notes in plain Markdown files, linked together", "office", "Dynalist Inc.", "https://obsidian.md", { slug: "obsidian", color: "#7C3AED" }, ALL, {
        flatpak: "md.obsidian.Obsidian",
        winget: "Obsidian.Obsidian",
        brew: "obsidian",
    }, {
        desktop: ["md.obsidian.Obsidian", "obsidian"],
        vendor: "obsidian",
        args: [SMALL_SHM],
        keeps: [".config/obsidian"],
    }),
    app("joplin", "Joplin", "Notes and to-dos that sync, with end-to-end encryption", "office", "Joplin", "https://joplinapp.org", { slug: "joplin", color: "#1071D3" }, ALL, {
        flatpak: "net.cozic.joplin_desktop",
        winget: "Joplin.Joplin",
        brew: "joplin",
    }, {
        desktop: ["appimagekit-joplin"],
        vendor: "joplin",
        keeps: [".config/Joplin", ".config/joplin-desktop"],
    }),
    app("calibre", "calibre", "E-book library, reader and converter", "office", "Kovid Goyal", "https://calibre-ebook.com", { color: "#6B4A2B" }, ALL, {
        debian: "calibre",
        flatpak: "com.calibre_ebook.calibre",
        winget: "calibre.calibre",
        brew: "calibre",
    }, { desktop: ["calibre-gui", "calibre-ebook-viewer", "calibre-ebook-edit", "calibre-lrfviewer"] }),
    app("xournalpp", "Xournal++", "Handwritten notes and PDF annotation", "office", "The Xournal++ team", "https://xournalpp.github.io", { color: "#2E5D9F" }, ALL, {
        debian: "xournalpp",
        flatpak: "com.github.xournalpp.xournalpp",
        winget: "Xournal++.Xournal++",
    }, { desktop: ["com.github.xournalpp.xournalpp"] }),

    // Design
    app("gimp", "GIMP", "Photo retouching, image editing and painting", "design", "The GIMP Team", "https://www.gimp.org", { slug: "gimp", color: "#5C5543" }, ALL, {
        debian: "gimp",
        flatpak: "org.gimp.GIMP",
        winget: "GIMP.GIMP.3",
        brew: "gimp",
    }, { desktop: ["gimp"] }),
    app("inkscape", "Inkscape", "Vector graphics for illustrations, diagrams and SVG", "design", "The Inkscape Project", "https://inkscape.org", { slug: "inkscape", color: "#000000" }, ALL, {
        debian: "inkscape",
        flatpak: "org.inkscape.Inkscape",
        winget: "Inkscape.Inkscape",
        brew: "inkscape",
    }, { desktop: ["org.inkscape.Inkscape"] }),
    app("krita", "Krita", "Digital painting for illustrators and concept artists", "design", "KDE", "https://krita.org", { slug: "krita", color: "#3BABFF" }, ALL, {
        debian: "krita",
        flatpak: "org.kde.krita",
        winget: "KDE.Krita",
        brew: "krita",
    }, { desktop: ["org.kde.krita"] }),
    app("blender", "Blender", "3D modelling, animation, rendering and video editing", "design", "Blender Foundation", "https://www.blender.org", { slug: "blender", color: "#E87D0D" }, ALL, {
        debian: "blender",
        flatpak: "org.blender.Blender",
        winget: "BlenderFoundation.Blender",
        brew: "blender",
    }, { desktop: ["blender"] }),
    app("freecad", "FreeCAD", "Parametric 3D CAD for product design and engineering", "design", "The FreeCAD project", "https://www.freecad.org", { slug: "freecad", color: "#729FCF" }, ALL, {
        debian: "freecad",
        flatpak: "org.freecad.FreeCAD",
        winget: "FreeCAD.FreeCAD",
        brew: "freecad",
    }, { desktop: ["org.freecad.FreeCAD"] }),
    app("kicad", "KiCad", "Schematics and circuit board design", "design", "KiCad", "https://www.kicad.org", { slug: "kicad", color: "#314CB0" }, ALL, {
        debian: "kicad",
        flatpak: "org.kicad.KiCad",
        winget: "KiCad.KiCad",
        brew: "kicad",
    }, {
        desktop: [
            "org.kicad.kicad",
            "org.kicad.eeschema",
            "org.kicad.pcbnew",
            "org.kicad.gerbview",
            "org.kicad.bitmap2component",
            "org.kicad.pcbcalculator",
        ],
    }),

    // Media
    app("vlc", "VLC media player", "Plays almost any video, audio file or stream", "media", "VideoLAN", "https://www.videolan.org/vlc/", { slug: "vlcmediaplayer", color: "#FF8800" }, ALL, {
        debian: "vlc",
        flatpak: "org.videolan.VLC",
        winget: "VideoLAN.VLC",
        brew: "vlc",
    }, { desktop: ["vlc"] }),
    app("audacity", "Audacity", "Record and edit audio", "media", "Muse Group", "https://www.audacityteam.org", { slug: "audacity", color: "#0000CC" }, ALL, {
        debian: "audacity",
        flatpak: "org.audacityteam.Audacity",
        winget: "Audacity.Audacity",
        brew: "audacity",
    }, { desktop: ["audacity"] }),
    app("obs-studio", "OBS Studio", "Screen recording and live streaming", "media", "The OBS Project", "https://obsproject.com", { slug: "obsstudio", color: "#302E31" }, ALL, {
        debian: "obs-studio",
        flatpak: "com.obsproject.Studio",
        winget: "OBSProject.OBSStudio",
        brew: "obs",
    }, { desktop: ["com.obsproject.Studio"] }),
    app("kdenlive", "Kdenlive", "Video editing on a multi-track timeline", "media", "KDE", "https://kdenlive.org", { slug: "kdenlive", color: "#527EB2" }, ALL, {
        debian: "kdenlive",
        flatpak: "org.kde.kdenlive",
        winget: "KDE.Kdenlive",
        brew: "kdenlive",
    }, { desktop: ["org.kde.kdenlive"] }),
    app("handbrake", "HandBrake", "Converts video from nearly any format", "media", "The HandBrake Team", "https://handbrake.fr", { color: "#C4501B" }, ALL, {
        debian: "handbrake",
        flatpak: "fr.handbrake.ghb",
        winget: "HandBrake.HandBrake",
        brew: "handbrake-app",
    }, { desktop: ["fr.handbrake.ghb"] }),
    app("spotify", "Spotify", "Music and podcast streaming", "media", "Spotify AB", "https://www.spotify.com", { slug: "spotify", color: "#1ED760", dark: true }, ALL, {
        flatpak: "com.spotify.Client",
        winget: "Spotify.Spotify",
        brew: "spotify",
    }, {
        desktop: ["spotify"],
        vendor: "spotify-client",
        args: [SMALL_SHM],
        keeps: [".config/spotify"],
    }),
    app("mpv", "mpv", "A small media player driven from the keyboard", "media", "The mpv project", "https://mpv.io", { slug: "mpv", color: "#691F69" }, ALL, {
        debian: "mpv",
        flatpak: "io.mpv.Mpv",
    }, { desktop: ["mpv"] }),
    app("xnview-mp", "XnView MP", "Image viewer, browser and batch converter", "media", "XnSoft", "https://www.xnview.com/en/xnviewmp/", { color: "#43A047" }, ALL, {
        flatpak: "com.xnview.XnViewMP",
        winget: "XnSoft.XnViewMP",
        brew: "xnviewmp",
    }, {
        desktop: ["XnView"],
        vendor: "xnview",
        keeps: [".config/xnviewmp"],
    }),

    // Tools
    app("firefox", "Firefox", "Mozilla's web browser", "tools", "Mozilla", "https://www.mozilla.org/firefox/", { slug: "firefoxbrowser", color: "#FF7139" }, ALL, {
        debian: "firefox-esr",
        flatpak: "org.mozilla.firefox",
        winget: "Mozilla.Firefox",
        brew: "firefox",
    }, { desktop: ["firefox-esr", "firefox"], keeps: [".mozilla"] }),
    app("chromium", "Chromium", "The open-source browser Google Chrome is built on", "tools", "The Chromium Authors", "https://www.chromium.org", { color: "#1A73E8" }, ALL, {
        debian: "chromium",
        flatpak: "org.chromium.Chromium",
    }, { desktop: ["chromium"], args: [SMALL_SHM] }),
    app("vscode", "Visual Studio Code", "Code editor with debugging, Git and extensions", "tools", "Microsoft", "https://code.visualstudio.com", { color: "#007ACC" }, ALL, {
        flatpak: "com.visualstudio.code",
        winget: "Microsoft.VisualStudioCode",
        brew: "visual-studio-code",
    }, {
        desktop: ["com.microsoft.VSCode", "code"],
        vendor: "code",
        args: ["--no-sandbox", "--user-data-dir=/root/.config/Code", SMALL_SHM],
        keeps: [".config/Code", ".vscode"],
    }),
    app("vscodium", "VSCodium", "Visual Studio Code's open-source build, without telemetry", "tools", "VSCodium", "https://vscodium.com", { slug: "vscodium", color: "#2F80ED" }, ALL, {
        flatpak: "com.vscodium.codium",
        winget: "VSCodium.VSCodium",
        brew: "vscodium",
    }, {
        desktop: ["com.visualstudio.CodeOSS", "codium"],
        vendor: "codium",
        args: ["--no-sandbox", "--user-data-dir=/root/.config/VSCodium", SMALL_SHM],
        keeps: [".config/VSCodium", ".vscode-oss"],
    }),
    app("filezilla", "FileZilla", "FTP, FTPS and SFTP file transfers", "tools", "Tim Kosse", "https://filezilla-project.org", { slug: "filezilla", color: "#BF0000" }, ALL, {
        debian: "filezilla",
        flatpak: "org.filezillaproject.Filezilla",
    }, { desktop: ["filezilla"] }),
    app("putty", "PuTTY", "SSH, Telnet and serial client", "tools", "Simon Tatham", "https://www.chiark.greenend.org.uk/~sgtatham/putty/", { color: "#43B02A" }, ["linux", "windows"], {
        debian: "putty",
        winget: "PuTTY.PuTTY",
    }, { desktop: ["putty"] }),
    app("qbittorrent", "qBittorrent", "BitTorrent client without ads", "tools", "The qBittorrent project", "https://www.qbittorrent.org", { slug: "qbittorrent", color: "#2F67BA" }, ALL, {
        debian: "qbittorrent",
        flatpak: "org.qbittorrent.qBittorrent",
        winget: "qBittorrent.qBittorrent",
    }, { desktop: ["org.qbittorrent.qBittorrent"] }),
    app("wireshark", "Wireshark", "Captures and inspects network traffic", "tools", "Wireshark Foundation", "https://www.wireshark.org", { slug: "wireshark", color: "#1679A7" }, ALL, {
        debian: "wireshark",
        flatpak: "org.wireshark.Wireshark",
        winget: "WiresharkFoundation.Wireshark",
        brew: "wireshark-app",
    }, { desktop: ["org.wireshark.Wireshark"] }),
    app("keepassxc", "KeePassXC", "Password manager whose database stays on your disk", "tools", "KeePassXC Team", "https://keepassxc.org", { slug: "keepassxc", color: "#6CAC4D" }, ALL, {
        debian: "keepassxc-full",
        flatpak: "org.keepassxc.KeePassXC",
        winget: "KeePassXCTeam.KeePassXC",
        brew: "keepassxc",
    }, { desktop: ["org.keepassxc.KeePassXC"] }),
    app("keepass", "KeePass", "Password manager with one encrypted database file", "tools", "Dominik Reichl", "https://keepass.info", { color: "#43A047" }, ["windows", "linux"], {
        debian: "keepass2",
        winget: "DominikReichl.KeePass",
    }, { desktop: ["keepass2"] }),
    app("dbeaver", "DBeaver", "SQL editor and browser for most databases", "tools", "DBeaver Corp", "https://dbeaver.io", { slug: "dbeaver", color: "#382923" }, ALL, {
        flatpak: "io.dbeaver.DBeaverCommunity",
        winget: "DBeaver.DBeaver.Community",
        brew: "dbeaver-community",
    }, {
        desktop: ["dbeaver-ce"],
        vendor: "dbeaver-ce",
        keeps: [".local/share/DBeaverData"],
    }),
    app("postman", "Postman", "Build, send and test HTTP API requests", "tools", "Postman", "https://www.postman.com", { slug: "postman", color: "#FF6C37" }, ALL, {
        flatpak: "com.getpostman.Postman",
        winget: "Postman.Postman",
        brew: "postman",
    }),
    app("bitwarden", "Bitwarden", "Password manager that syncs across your devices", "tools", "Bitwarden Inc.", "https://bitwarden.com", { slug: "bitwarden", color: "#175DDC" }, ALL, {
        flatpak: "com.bitwarden.desktop",
        winget: "Bitwarden.Bitwarden",
        brew: "bitwarden",
    }, {
        desktop: ["bitwarden"],
        vendor: "bitwarden",
        args: [SMALL_SHM],
        keeps: [".config/Bitwarden"],
    }),

    // Games
    app("steam", "Steam", "Valve's games store and launcher", "games", "Valve", "https://store.steampowered.com", { slug: "steam", color: "#1B2838" }, ALL, {
        flatpak: "com.valvesoftware.Steam",
        winget: "Valve.Steam",
        brew: "steam",
    }, { desktop: ["steam"] }),
    app("itch", "itch", "itch.io's app for buying and playing indie games", "games", "itch corp", "https://itch.io/app", { slug: "itchdotio", color: "#FA5C5C" }, ALL, {
        flatpak: "io.itch.itch",
        winget: "ItchIo.Itch",
        brew: "itch",
    }),
    app("luanti", "Luanti", "Block-building voxel games, formerly Minetest", "games", "The Luanti team", "https://www.luanti.org", { slug: "minetest", color: "#53AC56" }, ALL, {
        debian: "luanti",
        flatpak: "org.luanti.luanti",
        winget: "LuantiTeam.Luanti",
        brew: "luanti",
    }, { desktop: ["net.minetest.minetest", "org.luanti.luanti"] }),
    app("supertuxkart", "SuperTuxKart", "3D kart racing with Tux and friends", "games", "The SuperTuxKart team", "https://supertuxkart.net", { color: "#D04A1E" }, ALL, {
        debian: "supertuxkart",
        flatpak: "net.supertuxkart.SuperTuxKart",
        winget: "SuperTuxKart.SuperTuxKart",
        brew: "supertuxkart",
    }, { desktop: ["supertuxkart"], gpu: true }),
    app("0ad", "0 A.D.", "Real-time strategy across ancient civilisations", "games", "Wildfire Games", "https://play0ad.com", { color: "#7A1F1F" }, ALL, {
        debian: "0ad",
        flatpak: "com.play0ad.zeroad",
        winget: "WildfireGames.0AD",
        brew: "0-ad",
    }, { desktop: ["0ad"], gpu: true }),
    app("retroarch", "RetroArch", "One front end for emulators and game engines", "games", "Libretro", "https://www.retroarch.com", { slug: "retroarch", color: "#000000" }, ALL, {
        debian: "retroarch",
        flatpak: "org.libretro.RetroArch",
        winget: "Libretro.RetroArch",
        brew: "retroarch",
    }, { desktop: ["com.libretro.RetroArch"] }),
];

/** The package that installs a listing in this sandbox: Debian's, else its maker's; undefined where there is neither. Pure. */
export const packageHere = (listing: CatalogApp): string | undefined => listing.packages.debian ?? listing.sandbox?.vendor;

/** A program's command as the catalog has it started: its own arguments before the entry's, since Discord's ends its with
 *  `--`, and as an ordinary user where it refuses root. Pure. */
export const commandOf = (argv: readonly string[], listing: CatalogApp | undefined): readonly string[] => {
    const [program, ...rest] = argv;
    if (program === undefined) {
        return argv;
    }
    return [...(listing?.sandbox?.asUser === true ? AS_USER : []), program, ...(listing?.sandbox?.args ?? []), ...rest];
};

/** The listing as GET /apps carries it: the catalog entry without what only this source reads. Pure. */
export const listingOf = ({ sandbox: _here, ...listing }: CatalogApp): AppListing => listing;
