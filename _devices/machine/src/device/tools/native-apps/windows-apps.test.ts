import { isRunning, NOTHING_RUNNING } from "./app-reading.js";
import { uninstallCommand } from "./managers.js";
import { parseWingetList, type WindowsListing, windowsAppsOf } from "./windows-apps.js";

// A Windows computer's apps are its Start menu's program shortcuts, each matched to the Uninstall entry its installer
// left and to winget's id for that entry. The PowerShell that reads them is not run here; what it answers is.

const START = "C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs";
const LOCAL = "C:\\Users\\ada\\AppData\\Local";

const listing: WindowsListing = {
    windows: "C:\\Windows",
    shortcuts: [
        { name: "GIMP 2.10.38", lnk: `${START}\\GIMP 2.10.38.lnk`, target: "C:\\Program Files\\GIMP 2\\bin\\gimp-2.10.exe", args: "" },
        // The same shortcut in the all-users and this user's Start menu is one app.
        { name: "GIMP 2.10.38", lnk: `C:\\Users\\ada\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\GIMP 2.10.38.lnk`, target: "C:\\Program Files\\GIMP 2\\bin\\gimp-2.10.exe", args: "" },
        { name: "Uninstall GIMP", lnk: `${START}\\Uninstall GIMP.lnk`, target: "C:\\Program Files\\GIMP 2\\uninst\\unins000.exe", args: "" },
        { name: "Discord", lnk: `${START}\\Discord Inc\\Discord.lnk`, target: `${LOCAL}\\Discord\\Update.exe`, args: "--processStart Discord.exe" },
        { name: "Notepad", lnk: `${START}\\Accessories\\Notepad.lnk`, target: "C:\\WINDOWS\\system32\\notepad.exe", args: "" },
        { name: "7-Zip Help", lnk: `${START}\\7-Zip\\7-Zip Help.lnk`, target: "C:\\Program Files\\7-Zip\\7-zip.chm", args: "" },
        { name: "7-Zip File Manager", lnk: `${START}\\7-Zip\\7-Zip File Manager.lnk`, target: "C:\\Program Files\\7-Zip\\7zFM.exe", args: "" },
        { name: "Visual Studio Code", lnk: `${START}\\Visual Studio Code.lnk`, target: `${LOCAL}\\Programs\\Microsoft VS Code\\Code.exe`, args: "" },
    ],
    entries: [
        // A folder that holds every other app's must not claim them: the deepest folder wins.
        { name: "Program Files hog", version: "", location: "C:\\Program Files", icon: "", uninstall: "", quiet: "" },
        {
            name: "GIMP 2.10.38",
            version: "2.10.38",
            location: "C:\\Program Files\\GIMP 2\\",
            icon: "",
            uninstall: '"C:\\Program Files\\GIMP 2\\uninst\\unins000.exe"',
            quiet: '"C:\\Program Files\\GIMP 2\\uninst\\unins000.exe" /VERYSILENT',
        },
        // Squirrel leaves no InstallLocation: its uninstaller's folder is the app's.
        { name: "Discord", version: "1.0.9175", location: "", icon: `${LOCAL}\\Discord\\app.ico`, uninstall: `${LOCAL}\\Discord\\Update.exe --uninstall`, quiet: "" },
        // An MSI's uninstaller is msiexec, which says nothing of the app; its icon is the program itself.
        { name: "7-Zip 24.08 (x64 edition)", version: "24.08", location: "", icon: '"C:\\Program Files\\7-Zip\\7zFM.exe",0', uninstall: "MsiExec.exe /I{23170F69-40C1-2702-2408-000001000000}", quiet: "" },
        {
            name: "Microsoft Visual Studio Code (User)",
            version: "1.96.2",
            location: `${LOCAL}\\Programs\\Microsoft VS Code\\`,
            icon: "",
            uninstall: `"${LOCAL}\\Programs\\Microsoft VS Code\\unins000.exe"`,
            quiet: "",
        },
    ],
};

const columns = (cells: readonly string[]): string => cells.map((cell, at) => cell.padEnd([34, 30, 14, 12, 8][at] ?? 0)).join("").trimEnd();

// As winget prints it: its spinner redrawn with carriage returns before the header, long names and ids cut with "…".
const WINGET_LIST = [
    `   - \r   \\ \r${columns(["Name", "Id", "Version", "Available", "Source"])}`,
    "-".repeat(98),
    columns(["Discord", "Discord.Discord", "1.0.9175", "", "winget"]),
    columns(["GIMP 2.10.38", "GIMP.GIMP", "2.10.38", "3.0.2", "winget"]),
    columns(["Microsoft Visual Studio Code (U…", "Microsoft.VisualStudioCode", "1.96.2", "", "winget"]),
    columns(["Microsoft Visual C++ 2015-2022 …", "Microsoft.VCRedist.2015+.x6…", "14.38.33135", "", "winget"]),
    "",
].join("\r\n");

test("winget's list is read by its header's columns, and an id it cut short is no id", () => {
    expect(parseWingetList(WINGET_LIST)).toEqual([
        { name: "Discord", id: "Discord.Discord", version: "1.0.9175" },
        { name: "GIMP 2.10.38", id: "GIMP.GIMP", version: "2.10.38" },
        { name: "Microsoft Visual Studio Code (U…", id: "Microsoft.VisualStudioCode", version: "1.96.2" },
    ]);
    expect(parseWingetList("No installed package found matching input criteria.")).toEqual([]);
});

test("the Start menu's program shortcuts are the apps, each with its entry's version, uninstaller and winget id", () => {
    const gimpIcon = "data:image/png;base64,AAAA";
    const apps = windowsAppsOf(listing, parseWingetList(WINGET_LIST), new Map([["c:\\program files\\gimp 2\\bin\\gimp-2.10.exe", gimpIcon]]));
    expect(apps.map((app) => app.name)).toEqual(["7-Zip File Manager", "Discord", "GIMP 2.10.38", "Visual Studio Code"]);
    const [zip, discord, gimp, code] = apps;
    expect(zip?.version).toBe("24.08");
    expect(zip?.package).toBeUndefined();
    expect(zip?.uninstaller).toEqual({ command: "MsiExec.exe /I{23170F69-40C1-2702-2408-000001000000}", quiet: false });
    expect(discord?.package).toEqual({ manager: "winget", id: "Discord.Discord" });
    expect(gimp).toMatchObject({
        version: "2.10.38",
        icon: gimpIcon,
        package: { manager: "winget", id: "GIMP.GIMP" },
        launch: { kind: "shortcut", path: `${START}\\GIMP 2.10.38.lnk` },
        uninstaller: { command: '"C:\\Program Files\\GIMP 2\\uninst\\unins000.exe" /VERYSILENT', quiet: true },
    });
    expect(code?.package).toEqual({ manager: "winget", id: "Microsoft.VisualStudioCode" });
    expect(code?.id).toMatch(/^win-[0-9a-f]{16}$/);
});

test("an app's id stays the same between readings", () => {
    const ids = (): string[] => windowsAppsOf(listing, [], new Map()).map((app) => app.id);
    expect(ids()).toEqual(ids());
    expect(new Set(ids()).size).toBe(4);
});

// Squirrel's Update.exe starts the app from a versioned folder beside it, so an app runs when anything in its own folder
// does, whatever case Windows reports it in; a folder many apps share says nothing.
test("an app runs when a program in its own folder runs", () => {
    const [, discord, gimp] = windowsAppsOf(listing, [], new Map());
    const running = (path: string) => ({ ...NOTHING_RUNNING, paths: new Set([path]) });
    expect(discord !== undefined && isRunning(discord.running, running(`${LOCAL}\\Discord\\app-1.0.9175\\Discord.exe`.toLowerCase()), "win32")).toBe(true);
    expect(discord !== undefined && isRunning(discord.running, running("c:\\program files\\gimp 2\\bin\\gimp-2.10.exe"), "win32")).toBe(false);
    expect(gimp !== undefined && isRunning(gimp.running, running("c:\\program files\\gimp 2\\bin\\gimp-2.10.exe"), "win32")).toBe(true);
});

test("an uninstall command is split into its program and the rest, and an MSI's removes instead of repairing", () => {
    expect(uninstallCommand('"C:\\Program Files\\GIMP 2\\uninst\\unins000.exe" /VERYSILENT')).toEqual({ program: "C:\\Program Files\\GIMP 2\\uninst\\unins000.exe", args: "/VERYSILENT" });
    expect(uninstallCommand("MsiExec.exe /I{23170F69-40C1-2702-2408-000001000000}")).toEqual({ program: "MsiExec.exe", args: "/X{23170F69-40C1-2702-2408-000001000000}" });
    expect(uninstallCommand("C:\\Users\\ada\\AppData\\Local\\Discord\\Update.exe --uninstall")).toEqual({ program: "C:\\Users\\ada\\AppData\\Local\\Discord\\Update.exe", args: "--uninstall" });
    expect(uninstallCommand("C:\\Program Files (x86)\\Steam\\uninstall.exe")).toEqual({ program: "C:\\Program Files (x86)\\Steam\\uninstall.exe", args: "" });
    expect(uninstallCommand("rundll32 something")).toBeUndefined();
});

// As a real Start menu has them (2026-12-21, a Windows 11 PC): two Discord shortcuts to one program, ONLYOFFICE's "New
// document" beside the app, an uninstaller registered unquoted with spaces in its path, an MSI entry with no folder or
// icon, and an Office suite whose one entry is behind every one of its apps.
test("a real Start menu's quirks: one app per program, the entry by its uninstaller's folder or its name, and a suite said whole", () => {
    const real: WindowsListing = {
        windows: "C:\\WINDOWS",
        shortcuts: [
            { name: "Discord", lnk: "a.lnk", target: `${LOCAL}\\Discord\\Discord.exe`, args: "" },
            { name: "Discord", lnk: "b.lnk", target: `${LOCAL}\\Discord\\Discord.exe`, args: "--processStart Discord.exe" },
            { name: "ONLYOFFICE", lnk: "c.lnk", target: "C:\\Program Files\\ONLYOFFICE\\DesktopEditors\\DesktopEditors.exe", args: "" },
            { name: "New document", lnk: "d.lnk", target: "C:\\Program Files\\ONLYOFFICE\\DesktopEditors\\DesktopEditors.exe", args: "--new:word" },
            { name: "Steam", lnk: "e.lnk", target: "C:\\Program Files (x86)\\Steam\\Steam.exe", args: "" },
            { name: "Tailscale", lnk: "f.lnk", target: "C:\\Program Files\\Tailscale\\tailscale-ipn.exe", args: "" },
            { name: "Word", lnk: "g.lnk", target: "C:\\Program Files\\Microsoft Office\\root\\Office16\\WINWORD.EXE", args: "" },
            { name: "Excel", lnk: "h.lnk", target: "C:\\Program Files\\Microsoft Office\\root\\Office16\\EXCEL.EXE", args: "" },
        ],
        entries: [
            { name: "Steam", version: "2.10.91.91", location: "", icon: "C:\\Program Files (x86)\\Steam\\uninstall.exe", uninstall: "C:\\Program Files (x86)\\Steam\\uninstall.exe", quiet: "" },
            { name: "Tailscale", version: "1.104.5", location: "", icon: "", uninstall: "MsiExec.exe /X{E0FFD161-1530-5E85-A4B5-4CFD7F4FA86E}", quiet: "" },
            { name: "Microsoft 365 - en-us", version: "16.0", location: "C:\\Program Files\\Microsoft Office", icon: "", uninstall: '"C:\\Program Files\\Common Files\\Microsoft Shared\\ClickToRun\\OfficeClickToRun.exe" scenario=install', quiet: "" },
        ],
    };
    const apps = windowsAppsOf(real, [], new Map());
    expect(apps.map((app) => [app.name, app.version, app.removes])).toEqual([
        ["Discord", undefined, undefined],
        ["Excel", "16.0", "Microsoft 365 - en-us"],
        ["ONLYOFFICE", undefined, undefined],
        ["Steam", "2.10.91.91", undefined],
        ["Tailscale", "1.104.5", undefined],
        ["Word", "16.0", "Microsoft 365 - en-us"],
    ]);
    expect(apps[0]?.running.under).toBe(`${LOCAL}\\Discord\\`);
});
