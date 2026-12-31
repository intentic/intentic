import { appName, knownApp } from "./known-app.js";

// The names installers go by in the wild, against the catalog's: which are the same app, and which only look like one.

const LISTINGS = [
    { id: "discord", name: "Discord" },
    { id: "vscode", name: "Visual Studio Code" },
    { id: "7zip", name: "7-Zip" },
    { id: "notepad-plus-plus", name: "Notepad++" },
    { id: "chrome", name: "Google Chrome" },
    { id: "telegram", name: "Telegram" },
    { id: "obs-studio", name: "OBS Studio" },
    { id: "zoom", name: "Zoom" },
    { id: "slack", name: "Slack" },
];

test.each([
    ["DiscordSetup", "discord"],
    ["Discord - https://discord.com/", "discord"],
    ["Microsoft Visual Studio Code", "vscode"],
    ["Visual Studio Code (User)", "vscode"],
    ["7z2408-x64", undefined],
    ["7-Zip", "7zip"],
    ["ChromeSetup", "chrome"],
    ["google-chrome-stable", "chrome"],
    ["Telegram Desktop", "telegram"],
    ["OBS-Studio-31.0-Windows-Installer", "obs-studio"],
    ["ZoomInstallerFull", "zoom"],
    ["slack-desktop", "slack"],
    ["Notepad++ : a free (GNU) source code editor", undefined],
    // Another app whose name only begins or ends like one here.
    ["Zoom Player", undefined],
    ["Discord Bot Maker", undefined],
    ["Setup", undefined],
    ["", undefined],
])("%p is %p in the catalog", (name, listing) => {
    expect(knownApp([name], LISTINGS)).toBe(listing);
});

test("the first of its names that is known counts", () => {
    expect(knownApp(["Some Installer", "SlackSetup"], LISTINGS)).toBe("slack");
});

test.each([
    ["Obsidian-1.8.4", "Obsidian"],
    ["DiscordSetup", "Discord"],
    ["VLC media player", "VLC media player"],
    ["Audacity 3.7.1 Setup", "Audacity"],
    ["tool-x64-setup", "tool"],
    ["7-Zip (x64 edition) Package", "7-Zip"],
    ["PuTTY release 0.82 installer", "PuTTY"],
    ["Setup", "Setup"],
    ["install-potter", "potter"],
    ["Discord - https://discord.com/", "Discord"],
])("%p reads as %p", (said, name) => {
    expect(appName(said)).toBe(name);
});
