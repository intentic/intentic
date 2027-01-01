import { docsHref } from "../docs";
import type { FaqItem } from "../faq";
import type { APP_MARKS } from "./os-marks";

// /os/, INTENTIC OS'S PAGE. The reader has a PC and wonders what this would make of it: a computer to work and play on that
// also keeps agents, or a machine in a cupboard that only runs them. It is one system for both, so the page shows it at
// work before it says anything about it, and every claim is what the system does by default.
// Sources: _hosts/os/README.md, docs/guide/intentic-os*.md, docs/guide/intentic-browser.md, the app recipes
// (extensions/windows-apps/app-recipes, _sandbox/sandbox/app-recipes).

/** One of the hero's tabs: what it is, and what stands under it. */
export const osScenes = [
    {
        id: "home",
        tab: "Home",
        shot: "os-home",
        title: "Home",
        line: "Ask an agent for something, or open an app.",
        alt: "The home screen: a field asking what you need done over a mountain sunset, and a row of apps with GIMP, LibreOffice, Discord, Notepad++, Inkscape and Audacity.",
    },
    {
        id: "agents",
        tab: "Agents",
        shot: "os-agents",
        title: "Agents",
        line: "Jobs in sandboxes, here or on another PC, waiting for your yes.",
        alt: "A sandbox in its tab: six agents' jobs in columns for attention, active and finished, and one agent's plan beside them with a button to approve it.",
    },
    {
        id: "site",
        tab: "A website",
        shot: "os-site",
        title: "Any website",
        line: "In a browser that blocks ads, trackers and cookie notices.",
        alt: "Wikipedia's article on water lilies in a tab, in dark colours.",
    },
    {
        id: "linux",
        tab: "A Linux app",
        shot: "os-linux-app",
        title: "Blender",
        line: "A Linux app, with this PC's graphics card behind it.",
        alt: "Blender in a tab, with a pink lotus on a dark pond being modelled.",
    },
    {
        id: "windows",
        tab: "A Windows app",
        shot: "os-windows-app",
        title: "Notepad++",
        line: "A Windows program, run through Wine.",
        alt: "The Windows build of Notepad++ in a tab, with a Python file open.",
    },
    {
        id: "game",
        tab: "A game",
        shot: "os-game",
        title: "SuperTuxKart",
        line: "A game, in a tab or filling the screen.",
        alt: "SuperTuxKart in a tab: a red kart racing over cobblestones at night.",
    },
    {
        id: "pc",
        tab: "Another PC",
        shot: "os-other-pc",
        title: "Another PC",
        line: "Your other computer's screen, to watch or to use.",
        alt: "A Windows PC's screen in a tab: a code editor in front of a shop's prices, over that PC's own taskbar.",
    },
] as const;
export type OsScene = (typeof osScenes)[number]["id"];

/** An app on a shelf: its own mark, or its letters where its maker's mark is not free to draw. */
export interface OsApp {
    readonly name: string;
    /** The tile's colour, the app's own, and whether its ink is light or dark on it. */
    readonly tile: string;
    readonly dark?: boolean;
    readonly mark?: keyof typeof APP_MARKS;
    readonly letters?: string;
}

/** WHAT IT RUNS, a shelf a kind. The Windows programs are those a recipe's own check found working. */
export const osShelves: readonly { id: string; title: string; line: string; apps: readonly OsApp[] }[] = [
    {
        id: "web",
        title: "Every website",
        line: "In its own browser, without the ads.",
        apps: [
            { name: "YouTube", mark: "youtube", tile: "#e02f2f" },
            { name: "Gmail", mark: "gmail", tile: "#c8402f" },
            { name: "GitHub", mark: "github", tile: "#2b3138" },
            { name: "Google Docs", mark: "docs", tile: "#3b74d8" },
            { name: "Figma", mark: "figma", tile: "#c9461f" },
            { name: "Notion", mark: "notion", tile: "#ece7df", dark: true },
            { name: "WhatsApp", mark: "whatsapp", tile: "#1d9e52" },
            { name: "Reddit", mark: "reddit", tile: "#e04a14" },
            { name: "Wikipedia", mark: "wikipedia", tile: "#e6e6e6", dark: true },
        ],
    },
    {
        id: "linux",
        title: "Linux apps",
        line: "From Debian, or from their makers.",
        apps: [
            { name: "Blender", mark: "blender", tile: "#d9730b" },
            { name: "GIMP", mark: "gimp", tile: "#5c5543" },
            { name: "Krita", mark: "krita", tile: "#2f8fd8" },
            { name: "Kdenlive", mark: "kdenlive", tile: "#46699a" },
            { name: "LibreOffice", mark: "libreoffice", tile: "#158a03" },
            { name: "Inkscape", mark: "inkscape", tile: "#2b2b2b" },
            { name: "Obsidian", mark: "obsidian", tile: "#7034d8" },
            { name: "OBS Studio", mark: "obs", tile: "#302e31" },
            { name: "VSCodium", mark: "vscodium", tile: "#2a72d4" },
        ],
    },
    {
        id: "windows",
        title: "Windows programs",
        line: "Through Wine, each in a home of its own.",
        apps: [
            { name: "Notepad++", mark: "notepad", tile: "#90e59a", dark: true },
            { name: "7-Zip", mark: "sevenzip", tile: "#f1f1f1", dark: true },
            { name: "Discord", mark: "discord", tile: "#5865f2" },
            { name: "foobar2000", mark: "foobar", tile: "#3a3a3a" },
            { name: "Audacity", mark: "audacity", tile: "#2222cc" },
            { name: "IrfanView", letters: "Ir", tile: "#b3262e" },
            { name: "PuTTY", letters: "Pu", tile: "#35652a" },
            { name: "WinSCP", letters: "Ws", tile: "#2c6aa8" },
            { name: "VLC", mark: "vlc", tile: "#e06f00" },
        ],
    },
    {
        id: "games",
        title: "Games",
        line: "Linux ones, and Windows ones through Proton.",
        apps: [
            { name: "Steam", mark: "steam", tile: "#1b2838" },
            { name: "Counter-Strike 2", mark: "counterstrike", tile: "#b96206" },
            { name: "Cyberpunk 2077", letters: "Cp", tile: "#f2e40a", dark: true },
            { name: "Elden Ring", letters: "Er", tile: "#7d6134" },
            { name: "Baldur's Gate 3", letters: "Bg", tile: "#5c4d86" },
            { name: "Hades", letters: "Ha", tile: "#a8321f" },
            { name: "Portal 2", letters: "P2", tile: "#3a7fa6" },
            { name: "Stardew Valley", letters: "Sv", tile: "#3f7d3a" },
            { name: "Skyrim", letters: "Sk", tile: "#4a5a6b" },
        ],
    },
];

/** The same PC at three times of a day; the agents' work runs under all three. */
export const osMoments = [
    {
        id: "work",
        title: "You work",
        line: "Your apps beside them; they ask when they need you.",
        shot: "os-linux-app",
        alt: "Blender filling the screen.",
    },
    {
        id: "play",
        title: "You play",
        line: "The game fills the screen, and they work on behind it.",
        shot: "os-game",
        alt: "A racing game filling the screen.",
    },
    {
        id: "away",
        title: "You leave",
        line: "Lid shut, or no screen at all: they work on.",
        shot: "os-phone",
        alt: "The same agents on a phone, one of them asking a question.",
    },
] as const;

/** The jobs on the agents' lane, a row each, as shares of the day: you work for the first third of it, play for the second
 *  and are gone for the last. Each begins or ends in a third where there is room for its name. */
export const osJobs = [
    [
        { name: "Fix the failing checkout", from: 2, to: 30 },
        { name: "Write the release notes", from: 46, to: 90 },
    ],
    [
        { name: "Test every page", from: 7, to: 60 },
        { name: "Update the packages", from: 70, to: 96 },
    ],
    [
        { name: "Review a pull request", from: 13, to: 41 },
        { name: "Back everything up", from: 53, to: 99 },
    ],
] as const;

/** Whose side of the wall a thing is on, and what passes only with a yes. */
export const osWalls = {
    yours: [
        { glyph: "globe", title: "Your signed-in browser" },
        { glyph: "key", title: "Your saved passwords" },
        { glyph: "lock", title: "A PIN no agent can enter" },
    ],
    asks: ["Pay", "Send a password", "Delete"],
    theirs: [
        { glyph: "sandbox", title: "Work", label: "4 agents" },
        { glyph: "sandbox", title: "Home", label: "1 agent" },
        { glyph: "sandbox", title: "A Windows app", label: "no agent" },
    ],
} as const;

/** What it does for itself, beside the update's drawing. */
export const osUpkeep = [
    { glyph: "disk", title: "The disk is encrypted", line: "Its TPM chip opens it, or your passphrase does." },
    { glyph: "wrench", title: "The stick repairs it", line: "A broken system is written anew; your files stay." },
    { glyph: "server", title: "One stick, many PCs", line: "With a key file on it, each installs and connects itself." },
    { glyph: "shield", title: "No open ports", line: "The PC dials out; nothing on the internet can dial in." },
] as const;

/** BESIDE OTHER SYSTEMS, each as it comes. `is` draws the mark: yes, partly, no. What each cell rests on is in
 *  osCompareSources, which the page shows; a cell without a page behind it does not go in. Of Intentic OS it is
 *  _hosts/os/README.md. Windows' agent accounts are off until turned on and in preview. Epic's anti-cheat starts only where
 *  every key of Secure Boot is on Epic's list, which has Ubuntu's and Bazzite's and not ours. Bazzite counts failed starts
 *  with greenboot and goes back after three (its greenboot.conf). */
type Is = "yes" | "partly" | "no";
export const osSystems = ["Intentic OS", "Windows 11", "Ubuntu", "Bazzite"] as const;
export const osCompare: readonly { what: string; cells: readonly [is: Is, words: string][] }[] = [
    {
        what: "Agents shut out of your logins",
        cells: [
            ["yes", "Built in"],
            ["partly", "In preview, off"],
            ["no", "Yours to set up"],
            ["no", "Yours to set up"],
        ],
    },
    {
        what: "Linux apps",
        cells: [
            ["yes", "In a sandbox"],
            ["partly", "Through WSL"],
            ["yes", "Yes"],
            ["yes", "Yes"],
        ],
    },
    {
        what: "Windows programs",
        cells: [
            ["partly", "Many, through Wine"],
            ["yes", "Yes"],
            ["partly", "Wine, by hand"],
            ["partly", "Many, through Lutris"],
        ],
    },
    {
        what: "Windows games",
        cells: [
            ["partly", "Most, not Fortnite"],
            ["yes", "Yes"],
            ["partly", "Most, Fortnite in beta"],
            ["partly", "Most, Fortnite in beta"],
        ],
    },
    {
        what: "A broken update goes back",
        cells: [
            ["yes", "By itself"],
            ["yes", "By itself"],
            ["no", "By hand"],
            ["yes", "By itself"],
        ],
    },
    {
        what: "Printers",
        cells: [
            ["yes", "Most, without a driver"],
            ["yes", "Yes"],
            ["yes", "Yes"],
            ["yes", "Yes"],
        ],
    },
];
/** The pages the other systems' cells were checked against, and the day. */
export const osCompareChecked = {
    on: "2026-12-31",
    sources: [
        { label: "Windows: agent accounts", url: "https://support.microsoft.com/en-us/windows/ai/ai-features/experimental-agentic-features" },
        { label: "Windows: Linux apps", url: "https://learn.microsoft.com/en-us/windows/wsl/tutorials/gui-apps" },
        {
            label: "Windows: failed updates",
            url: "https://support.microsoft.com/en-us/windows/deployment/updates-lifecycle/startup-failure-we-removed-some-recently-installed-updates",
        },
        { label: "Ubuntu: 26.10", url: "https://documentation.ubuntu.com/release-notes/26.10/" },
        { label: "Bazzite: software", url: "https://docs.bazzite.gg/Installing_and_Managing_Software/software-intro/" },
        { label: "Bazzite: failed starts", url: "https://github.com/ublue-os/bazzite/blob/main/system_files/overrides/etc/greenboot/greenboot.conf" },
        { label: "Valve: Proton", url: "https://partner.steamgames.com/doc/steamhardware/proton" },
        { label: "Epic: anti-cheat", url: "https://onlineservices.epicgames.com/news/introducing-easy-anti-cheat-linux-v2" },
        { label: "Anti-cheat by game", url: "https://areweanticheatyet.com/" },
        { label: "Windows: printers", url: "https://support.microsoft.com/en-us/windows/hardware/printer/add-or-install-a-printer-in-windows" },
        { label: "Ubuntu: printers", url: "https://ubuntu.com/os/docs/latest/how-to/networking/sharing/cups-print-server" },
        { label: "Bazzite: what is in it", url: "https://github.com/ublue-os/bazzite#readme" },
    ],
} as const;
export const osChoose = ["Agents work on this PC", "You need every Windows program", "You shape your own Linux", "You only want to play"] as const;

/** What the PC has to be, and what is missing. */
export const osNeeds = [
    { glyph: "desktop", title: "A PC with UEFI", line: "64-bit, Intel or AMD." },
    { glyph: "disk", title: "A disk to erase", line: "Installing takes all of it." },
    { glyph: "download", title: "A USB stick", line: "4 GB or more, only for installing." },
] as const;
export const osNotYet = ["ARM machines", "Kernel anti-cheat"] as const;

const faq: FaqItem[] = [
    {
        id: "replace-windows",
        question: "Does it replace Windows?",
        answer: [
            "On that PC, yes: it takes the whole disk, and there is no starting one or the other. Many Windows programs then run through Wine and many Windows games through Proton. If you live in one that does not, keep Windows and install intentic on it instead.",
        ],
        more: { label: "Intentic on Windows", href: "/download/" },
    },
    {
        id: "without-a-screen",
        question: "Can it run without a screen?",
        answer: [
            "Yes. Start it once with a screen to install it, or put a key file on the stick and it installs unattended. After that you open its sandboxes from any browser or phone, and the PC keeps working with its lid shut, its screen dark or nothing plugged in.",
        ],
        more: { label: "Every step", href: docsHref("intentic-os") },
    },
    {
        id: "my-pc",
        question: "Will it run on my PC?",
        answer: [
            "It needs a 64-bit Intel or AMD PC that starts with UEFI, which is most made since 2013. So far it is proven on one laptop, with Secure Boot, Intel graphics and an NVIDIA card. Start the stick to see how yours does: it asks for the word ERASE before it writes to the disk.",
        ],
        more: { label: "Help when it does not start", href: docsHref("intentic-os-recovery") },
    },
    {
        id: "what-agents-see",
        question: "What can an agent see of what I do?",
        answer: [
            "What is in its sandbox, and the websites you let it read. The browser you are signed in to runs apart from every sandbox, under an account of its own. For each site you choose whether agents may do nothing, read, or read and act, and paying, deleting and sending a password always ask you.",
        ],
        more: { label: "The browser, and who may use it", href: docsHref("intentic-browser") },
    },
    {
        id: "which-games",
        question: "Will my games run?",
        answer: [
            "Linux games do. Windows games start through Proton, the same layer the Steam Deck uses, so ProtonDB is the place to look yours up. Some online games do not, for their anti-cheat: Valorant, Destiny 2 and PUBG shut Linux out, and Fortnite's Linux beta takes only the systems on Epic's list, which Intentic OS is not on. An NVIDIA card has to be a GTX 16, an RTX 20 or newer.",
        ],
        more: { label: "Games on Intentic OS", href: docsHref("intentic-os-games") },
    },
    {
        id: "my-printer",
        question: "Will my printer and scanner work?",
        answer: [
            "Most made since 2012 do, on your network or on a USB cable, without a driver: what works with AirPrint works here. Many older ones from Brother, Canon, Epson, HP and Samsung have a driver on board. A few small HP lasers, such as the LaserJet P1102, need a program only HP hands out, and do not.",
            "Most printers that scan do that here too, without a driver, and so do many older scanners on a USB cable. What you scan is saved to Downloads as a PDF or as pictures.",
        ],
        more: { label: "Printing, step by step", href: docsHref("intentic-os-printers") },
    },
    {
        id: "what-it-costs",
        question: "What does it cost?",
        answer: [
            "Nothing. It is open source under the MIT licence, with every feature included. You bring the PC and the AI plan your agents run on.",
        ],
        more: { label: "Pricing", href: "/pricing/" },
    },
];

/** Whose pages and programs stand on the photographed screens. */
export const osCredits = [
    { name: "Nymphaea, Wikipedia (CC BY-SA 4.0)", href: "https://en.wikipedia.org/wiki/Nymphaea" },
    {
        name: "Fernando Losada Rodríguez's photograph (CC BY-SA 4.0)",
        href: "https://commons.wikimedia.org/wiki/File:Nymphaea_alba.001_-_Breendonk.jpg",
    },
    { name: "Blender", href: "https://www.blender.org/" },
    { name: "Notepad++", href: "https://notepad-plus-plus.org/" },
    { name: "SuperTuxKart", href: "https://supertuxkart.net/" },
] as const;

export const osContent = {
    eyebrow: "Intentic OS",
    heading: "An operating system for you and your agents",
    sub: "Web, Linux and Windows apps, games and AI agents, each in a tab.",
    start: "Download the stick image",
    source: "Read the source",
    runs: {
        heading: "One system for everything you open",
        lede: "Whatever it was made for, it opens as a tab.",
        not: "These will not run: Valorant, Fortnite, Destiny 2 and PUBG.",
        tip: {
            title: "Which ones run",
            body: "We ran the Windows programs shown here ourselves. The games are ones ProtonDB's players rate gold or better. The four that do not run are kept out by their anti-cheat.",
        },
    },
    day: {
        heading: "It works while you do, and after",
        lede: "One PC through a day: the agents under it never stop.",
        lane: "Your agents",
    },
    speed: { heading: "Quick, on a laptop from 2019" },
    walls: { heading: "Your agents get rooms, not your keys", lede: "Every agent and every app lives in a sandbox, apart from you." },
    keeps: { heading: "An update that fails takes itself back" },
    compare: { heading: "Where it is better, and where it is not" },
    install: { heading: "Onto a PC in four steps", lede: "Installing erases the PC's disk." },
    faq,
};
