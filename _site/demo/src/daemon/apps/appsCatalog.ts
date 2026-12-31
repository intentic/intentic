import type { AppBuild, AppCategory, AppFit, AppListing, AppMark, AppPlaceInfo, AppSourceStatus } from "@intentic/sandbox-contract/schemas/native-apps";
import { DISCORD_SIGN_IN, DISCORD_UPDATER } from "./discordShots";

// THE DEMO'S APP CATALOG, as GET /apps merges it from three sources: the sandbox's Linux apps (`debian`), the owner's
// computers (`device`: winget on ada-pc, Homebrew on ada-air, Flathub on build-box) and the windows-apps extension
// (`intentic.windows-apps`: Windows builds in Wine, games through Steam in Proton, a Windows VM). Each listing says how
// it would run in each place, so Get apps shows every answer a tile can give: a Debian package, a Windows build in Wine
// (its glyph), one that runs with limits (half a circle), and ones that cannot run here until something is lent (DaVinci
// Resolve without a GPU, Office and the Windows VM without KVM).

export const WINDOWS_APPS = `intentic.windows-apps`;

export const DEMO_PLACES: readonly AppPlaceInfo[] = [
    { place: `sandbox`, label: `Sandbox`, os: `linux`, online: true },
    { place: `device:ada-pc`, label: `ada-pc`, os: `windows`, online: true, files: [`.exe`, `.msi`] },
    // Asleep (runs.handler.ts's ada-air), and build-box with its "Run programs" switch off: rows say why, presses wait.
    { place: `device:ada-air`, label: `ada-air`, os: `macos`, online: false, block: `offline` },
    { place: `device:build-box`, label: `build-box`, os: `linux`, online: true, block: `switchOff` },
];

export const demoSources = (loud: boolean): AppSourceStatus[] => [
    { source: `debian`, label: `Linux apps`, files: [`.deb`, `.appimage`] },
    { source: `device`, label: `Your computers`, files: [] },
    { source: WINDOWS_APPS, label: `Windows apps`, files: [`.exe`, `.msi`, `.zip`] },
    // Everything mode: a source whose backend is down is one quiet line over the rest of the catalog.
    ...(loud ? [{ source: `acme.flatpak-apps`, label: `Flathub apps`, files: [], problem: `its backend isn't running.` }] : []),
];

// Binary megabytes, as the view counts bytes back (formatBytes).
const MB = 1_048_576;

// How one way of running a listing in the sandbox differs from the plain answer (a Debian package for a Linux build, a
// Windows build in Wine otherwise).
type SandboxWay = Partial<Omit<AppFit, `listing` | `place`>>;

interface Entry {
    readonly id: string;
    readonly name: string;
    readonly summary: string;
    readonly category: AppCategory;
    readonly publisher?: string;
    readonly mark: AppMark;
    readonly builds: readonly AppBuild[];
    readonly mb: number;
    // The sandbox's ways, when not the plain one; an empty list: none.
    readonly sandbox?: readonly SandboxWay[];
    // Not offered on ada-pc, though a Windows build exists (a Steam game, the VM).
    readonly notOnPc?: true;
}

const mark = (color: string, slug?: string, dark?: true): AppMark => ({ color, slug, dark });

const ENTRIES: readonly Entry[] = [
    // --- Chat ---
    {
        id: `discord`,
        name: `Discord`,
        summary: `Voice, video and text chat`,
        category: `chat`,
        publisher: `Discord Inc.`,
        mark: mark(`#5865F2`, `discord`),
        builds: [`linux`, `windows`, `macos`],
        mb: 98,
        // Both builds run here: the Linux one is the pick; the Windows one in Wine was seen to lose screen share.
        sandbox: [
            {
                source: `debian`,
                build: `linux`,
                how: `Linux build, Debian package`,
                verdict: `works`,
                facts: [
                    { label: `Sign-in`, state: `works` },
                    { label: `Text chat`, state: `works` },
                    { label: `Voice and video`, state: `untested` },
                ],
                checked: { at: `2026-12-18T10:20:00Z`, on: `Linux build, Debian trixie` },
                shots: [DISCORD_SIGN_IN],
                downloadBytes: 98 * MB,
                recommended: true,
            },
            {
                source: WINDOWS_APPS,
                build: `windows`,
                how: `Windows build, in Wine`,
                verdict: `issues`,
                note: `Screen share doesn't work in Wine.`,
                facts: [
                    { label: `Sign-in`, state: `works` },
                    { label: `Text chat`, state: `works` },
                    { label: `Voice and video`, state: `untested` },
                    { label: `Screen share`, state: `broken` },
                ],
                checked: { at: `2026-12-21T09:05:00Z`, on: `Windows build in Wine 11` },
                shots: [DISCORD_SIGN_IN, DISCORD_UPDATER],
                downloadBytes: 157 * MB,
                recommended: false,
            },
        ],
    },
    { id: `telegram`, name: `Telegram`, summary: `Messaging with cloud sync`, category: `chat`, publisher: `Telegram FZ-LLC`, mark: mark(`#26A5E4`, `telegram`), builds: [`linux`, `windows`, `macos`], mb: 52 },
    { id: `signal`, name: `Signal`, summary: `Private messaging`, category: `chat`, publisher: `Signal Foundation`, mark: mark(`#3A76F0`, `signal`), builds: [`linux`, `windows`, `macos`], mb: 140 },
    { id: `zoom`, name: `Zoom Workplace`, summary: `Video meetings`, category: `chat`, publisher: `Zoom Communications`, mark: mark(`#0B5CFF`, `zoom`), builds: [`linux`, `windows`, `macos`], mb: 210 },

    // --- Office ---
    {
        id: `libreoffice`,
        name: `LibreOffice`,
        summary: `Documents, spreadsheets, slides`,
        category: `office`,
        publisher: `The Document Foundation`,
        mark: mark(`#18A303`, `libreoffice`),
        builds: [`linux`, `windows`, `macos`],
        mb: 330,
        sandbox: [{ verdict: `works` }],
    },
    {
        id: `microsoft-office`,
        name: `Microsoft Office`,
        summary: `Word, Excel, PowerPoint`,
        category: `office`,
        publisher: `Microsoft`,
        mark: mark(`#D83B01`),
        builds: [`windows`, `macos`],
        mb: 4200,
        sandbox: [
            {
                source: WINDOWS_APPS,
                build: `windows`,
                how: `Windows build, in the Windows VM`,
                verdict: `blocked`,
                note: `Runs only in a Windows VM, which needs KVM.`,
                lift: { kind: `capability`, what: `kvm` },
            },
        ],
    },
    { id: `thunderbird`, name: `Thunderbird`, summary: `Email and calendars`, category: `office`, publisher: `Mozilla`, mark: mark(`#0A84FF`, `thunderbird`), builds: [`linux`, `windows`, `macos`], mb: 85 },
    { id: `obsidian`, name: `Obsidian`, summary: `Notes in plain Markdown files`, category: `office`, publisher: `Obsidian`, mark: mark(`#7C3AED`, `obsidian`), builds: [`linux`, `windows`, `macos`], mb: 120 },

    // --- Design ---
    {
        id: `gimp`,
        name: `GIMP`,
        summary: `Photo editing and retouching`,
        category: `design`,
        publisher: `The GIMP Team`,
        mark: mark(`#5C5543`, `gimp`),
        builds: [`linux`, `windows`, `macos`],
        mb: 120,
        sandbox: [{ verdict: `works` }],
    },
    {
        id: `figma`,
        name: `Figma`,
        summary: `Interface design`,
        category: `design`,
        publisher: `Figma`,
        mark: mark(`#F24E1E`, `figma`),
        builds: [`windows`, `macos`],
        mb: 180,
    },
    { id: `inkscape`, name: `Inkscape`, summary: `Vector drawing`, category: `design`, publisher: `Inkscape Project`, mark: mark(`#1E1E1E`, `inkscape`), builds: [`linux`, `windows`, `macos`], mb: 110 },
    {
        id: `blender`,
        name: `Blender`,
        summary: `3D modelling and animation`,
        category: `design`,
        publisher: `Blender Foundation`,
        mark: mark(`#F5792A`, `blender`),
        builds: [`linux`, `windows`, `macos`],
        mb: 360,
        sandbox: [{ verdict: `issues`, note: `Runs without a GPU here, so renders are slow.` }],
    },

    // --- Media ---
    { id: `vlc`, name: `VLC`, summary: `Plays any video or audio`, category: `media`, publisher: `VideoLAN`, mark: mark(`#FF8800`, `vlcmediaplayer`), builds: [`linux`, `windows`, `macos`], mb: 45 },
    { id: `obs-studio`, name: `OBS Studio`, summary: `Record and stream your screen`, category: `media`, publisher: `OBS Project`, mark: mark(`#302E31`, `obsstudio`), builds: [`linux`, `windows`, `macos`], mb: 150 },
    { id: `audacity`, name: `Audacity`, summary: `Record and edit audio`, category: `media`, publisher: `Muse Group`, mark: mark(`#0000CC`, `audacity`), builds: [`linux`, `windows`, `macos`], mb: 60 },
    {
        id: `davinci-resolve`,
        name: `DaVinci Resolve`,
        summary: `Video editing and colour`,
        category: `media`,
        publisher: `Blackmagic Design`,
        mark: mark(`#233A51`, `davinciresolve`),
        builds: [`linux`, `windows`, `macos`],
        mb: 3100,
        sandbox: [
            {
                source: `debian`,
                build: `linux`,
                how: `Linux build`,
                verdict: `blocked`,
                note: `Needs a GPU, and this sandbox has none.`,
                lift: { kind: `capability`, what: `gpu` },
            },
        ],
    },
    { id: `spotify`, name: `Spotify`, summary: `Music and podcasts`, category: `media`, publisher: `Spotify`, mark: mark(`#1ED760`, `spotify`, true), builds: [`linux`, `windows`, `macos`], mb: 130 },

    // --- Tools ---
    {
        id: `firefox`,
        name: `Firefox`,
        summary: `Web browser`,
        category: `tools`,
        publisher: `Mozilla`,
        mark: mark(`#FF7139`, `firefoxbrowser`),
        builds: [`linux`, `windows`, `macos`],
        mb: 80,
        sandbox: [{ verdict: `works` }],
    },
    {
        id: `notepad-plus-plus`,
        name: `Notepad++`,
        summary: `Text and code editor`,
        category: `tools`,
        publisher: `Don Ho`,
        mark: mark(`#90E59A`, `notepadplusplus`, true),
        builds: [`windows`],
        mb: 24,
        sandbox: [{ verdict: `works`, checked: { at: `2026-12-12T14:00:00Z`, on: `Wine 11` } }],
    },
    { id: `7zip`, name: `7-Zip`, summary: `Packs and unpacks archives`, category: `tools`, publisher: `Igor Pavlov`, mark: mark(`#1E1E1E`, `7zip`), builds: [`linux`, `windows`], mb: 2 },
    { id: `keepassxc`, name: `KeePassXC`, summary: `Password manager`, category: `tools`, publisher: `KeePassXC Team`, mark: mark(`#6CAC4D`, `keepassxc`), builds: [`linux`, `windows`, `macos`], mb: 40 },
    {
        id: `sharex`,
        name: `ShareX`,
        summary: `Screenshots and screen recordings`,
        category: `tools`,
        publisher: `ShareX Team`,
        mark: mark(`#2885F1`, `sharex`),
        builds: [`windows`],
        mb: 9,
        sandbox: [{ verdict: `issues`, note: `Captures only windows that run in Wine.` }],
    },
    {
        id: `windows-vm`,
        name: `Windows VM`,
        summary: `Windows 11 in a virtual machine`,
        category: `tools`,
        publisher: `Microsoft`,
        mark: mark(`#0078D4`),
        builds: [`windows`],
        mb: 5800,
        notOnPc: true,
        sandbox: [
            {
                source: WINDOWS_APPS,
                build: `windows`,
                how: `Virtual machine`,
                verdict: `blocked`,
                note: `Needs KVM, and this sandbox has none.`,
                lift: { kind: `capability`, what: `kvm` },
            },
        ],
    },

    // --- Games ---
    {
        id: `steam`,
        name: `Steam`,
        summary: `Games store and launcher`,
        category: `games`,
        publisher: `Valve`,
        mark: mark(`#171A21`, `steam`),
        builds: [`linux`, `windows`, `macos`],
        mb: 4,
        sandbox: [{ source: WINDOWS_APPS, build: `linux`, how: `Linux build, with Proton for Windows games`, verdict: `issues`, note: `Most games need a GPU this sandbox doesn't have.` }],
    },
    {
        id: `portal-2`,
        name: `Portal 2`,
        summary: `Puzzles with a portal gun`,
        category: `games`,
        publisher: `Valve`,
        mark: mark(`#2B4F7E`),
        builds: [`windows`],
        mb: 8500,
        notOnPc: true,
        sandbox: [{ source: WINDOWS_APPS, build: `windows`, how: `Through Steam, in Proton`, verdict: `works` }],
    },
    { id: `godot`, name: `Godot Engine`, summary: `Makes 2D and 3D games`, category: `games`, publisher: `Godot Foundation`, mark: mark(`#478CBF`, `godotengine`), builds: [`linux`, `windows`, `macos`], mb: 70 },
];

const listingOf = (entry: Entry): AppListing => ({
    id: entry.id,
    name: entry.name,
    summary: entry.summary,
    category: entry.category,
    publisher: entry.publisher,
    mark: entry.mark,
    builds: [...entry.builds],
    packages: {},
});

export const DEMO_LISTINGS: readonly AppListing[] = ENTRIES.map(listingOf);

const fit = (entry: Entry, place: string, way: Omit<AppFit, `listing` | `place` | `facts` | `shots` | `recommended`> & Partial<AppFit>): AppFit => ({
    listing: entry.id,
    place,
    facts: [],
    shots: [],
    recommended: true,
    downloadBytes: entry.mb * MB,
    ...way,
});

// The sandbox's plain answer: a Debian package for a Linux build, else the Windows build in Wine.
const sandboxFits = (entry: Entry): AppFit[] => {
    const linux = entry.builds.includes(`linux`);
    const plain = linux
        ? { source: `debian`, build: `linux` as const, how: `Debian package`, verdict: `untested` as const }
        : { source: WINDOWS_APPS, build: `windows` as const, how: `Windows build, in Wine`, verdict: `untested` as const };
    return (entry.sandbox ?? [{}]).map((way) => fit(entry, `sandbox`, { ...plain, ...way }));
};

// A computer's answer through its own package manager, where a build for its OS exists.
const computerFit = (entry: Entry, device: string, os: AppBuild, how: string): AppFit[] =>
    entry.builds.includes(os) ? [fit(entry, `device:${device}`, { source: `device`, build: os, how, verdict: `untested` })] : [];

export const DEMO_FITS: readonly AppFit[] = ENTRIES.flatMap((entry) => [
    ...sandboxFits(entry),
    ...(entry.notOnPc ? [] : computerFit(entry, `ada-pc`, `windows`, `From winget`)),
    ...computerFit(entry, `ada-air`, `macos`, `From Homebrew`),
    ...computerFit(entry, `build-box`, `linux`, `From Flathub`),
]);
