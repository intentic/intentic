import { basename, win32 } from "node:path";
import { cachedAsync } from "@intentic/base/held";
import { runBounded } from "@intentic/base/process";
import { PS_UTF8_OUTPUT, psText } from "@intentic/desktop-automation";
import { z } from "zod";
import { ANSI } from "./managers.js";
import { appIdFrom, ICON_MAX_CHARS, type PlatformApp, type RunningMatch, type RunningPrograms } from "./app-reading.js";

/* THE PROGRAMS WITH A WINDOW ON A WINDOWS COMPUTER (2026-12-21): the Start menu's shortcuts, the all-users and this
   user's, that start a program installed outside Windows' own folder, each matched to the entry its installer left
   under the registry's Uninstall keys (its version and its uninstaller) and, where winget lists that entry, to its
   winget id. Store apps, which have no shortcut file, are not listed.

   Two PowerShell scripts, both answering JSON in UTF-8 (PS_UTF8_OUTPUT): the listing (WScript.Shell reads each shortcut,
   Get-ItemProperty the Uninstall keys), and the icons apart, so a script scanner that refused the icon script
   (System.Drawing, a memory stream, base64) would cost the icons and not the list. Which shortcut belongs to which
   entry, and what is left out, is decided here, where it can be tested. */

const powershell = async (script: string, timeoutMs: number): Promise<string> => {
    const result = await runBounded("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], {
        timeoutMs,
        maxOutput: 8_000_000,
    });
    if (result.spawnError !== undefined) {
        throw result.spawnError;
    }
    if (result.exitCode !== 0) {
        throw new Error(`PowerShell exited ${String(result.exitCode)} reading the apps: ${result.stderr.text.trim().slice(0, 300)}`);
    }
    return result.stdout.text;
};

const WINDOWS_APPS_SCRIPT = `${PS_UTF8_OUTPUT}$ErrorActionPreference = 'SilentlyContinue';
$shell = New-Object -ComObject WScript.Shell;
$shortcuts = @();
foreach ($root in @([Environment]::GetFolderPath('CommonPrograms'), [Environment]::GetFolderPath('Programs'))) {
  if (-not $root) { continue }
  foreach ($lnk in (Get-ChildItem -LiteralPath $root -Recurse -Filter *.lnk)) {
    $s = $shell.CreateShortcut($lnk.FullName);
    $shortcuts += @{ name = $lnk.BaseName; lnk = $lnk.FullName; target = [string]$s.TargetPath; args = [string]$s.Arguments };
  }
}
$entries = @();
foreach ($key in @('HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*', 'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*', 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*')) {
  foreach ($e in (Get-ItemProperty -Path $key)) {
    if ($e.DisplayName -and -not $e.SystemComponent) {
      $entries += @{ name = [string]$e.DisplayName; version = [string]$e.DisplayVersion; location = [string]$e.InstallLocation; icon = [string]$e.DisplayIcon; uninstall = [string]$e.UninstallString; quiet = [string]$e.QuietUninstallString };
    }
  }
}
ConvertTo-Json -Compress -Depth 4 -InputObject @{ shortcuts = $shortcuts; entries = $entries; windows = [string]$env:WINDIR }`;

const ShortcutSchema = z.object({ name: z.string(), lnk: z.string(), target: z.string(), args: z.string().catch("") });
const EntrySchema = z.object({
    name: z.string(),
    version: z.string().catch(""),
    location: z.string().catch(""),
    icon: z.string().catch(""),
    uninstall: z.string().catch(""),
    quiet: z.string().catch(""),
});
// A list PowerShell may write as null when it holds nothing.
const listOf = <T extends z.ZodType>(schema: T) =>
    z
        .array(schema)
        .nullable()
        .catch([])
        .transform((list) => list ?? []);
const WindowsListingSchema = z.object({ shortcuts: listOf(ShortcutSchema), entries: listOf(EntrySchema), windows: z.string().catch("C:\\Windows") });
export type WindowsListing = z.infer<typeof WindowsListingSchema>;
type Shortcut = z.infer<typeof ShortcutSchema>;
type Entry = z.infer<typeof EntrySchema>;

// One row of `winget list`: the name winget shows (the Uninstall entry's DisplayName, cut with "…" when long) and its id.
interface WingetRow {
    readonly name: string;
    readonly id: string;
    readonly version: string;
}

const lower = (text: string): string => text.toLowerCase();

// A path an Uninstall entry names, as a bare path: quotes and an icon index (`,0`) gone.
const barePath = (value: string): string =>
    value
        .trim()
        .replace(/,\s*-?\d+$/, "")
        .replace(/^"(.*)"$/, "$1")
        .replace(/[\\/]+$/, "");

// A folder many apps share (Program Files, a profile, its AppData), which says nothing of which app is in it.
const SHARED_FOLDER =
    /^[a-z]:(?:\\(?:program files(?: \(x86\))?|programdata|users(?:\\[^\\]+(?:\\appdata(?:\\(?:local|roaming)(?:\\programs)?)?)?)?))?$/;
const ownFolder = (folder: string): boolean => folder.length > 3 && !SHARED_FOLDER.test(lower(folder));

// The program an uninstall command runs, when it is not msiexec (whose folder says nothing of the app). Unquoted, a path
// with spaces runs to its first `.exe`, as Windows reads it.
const uninstallerDir = (command: string): string | undefined => {
    const program = /^\s*"([^"]+)"/.exec(command)?.[1] ?? /^\s*(.+?\.exe)\b/i.exec(command)?.[1];
    return program === undefined || /msiexec/i.test(program) ? undefined : win32.dirname(program);
};

interface EntryIndex {
    readonly byIcon: ReadonlyMap<string, Entry>;
    readonly byFolder: ReadonlyMap<string, Entry>;
    readonly byName: ReadonlyMap<string, Entry>;
}

const indexEntries = (entries: readonly Entry[]): EntryIndex => {
    const byIcon = new Map<string, Entry>();
    const byFolder = new Map<string, Entry>();
    const byName = new Map<string, Entry>();
    for (const entry of entries) {
        const icon = lower(barePath(entry.icon));
        if (icon !== "" && !byIcon.has(icon)) {
            byIcon.set(icon, entry);
        }
        const location = barePath(entry.location);
        if (ownFolder(location)) {
            const key = lower(location);
            if (!byFolder.has(key)) {
                byFolder.set(key, entry);
            }
        }
        const uninstDir = uninstallerDir(entry.uninstall);
        if (uninstDir !== undefined && ownFolder(uninstDir)) {
            const key = lower(uninstDir);
            if (!byFolder.has(key)) {
                byFolder.set(key, entry);
            }
        }
        const name = lower(entry.name);
        if (!byName.has(name)) {
            byName.set(name, entry);
        }
    }
    return { byIcon, byFolder, byName };
};

// The Uninstall entry a shortcut belongs to: the one whose icon is that very program; else the one whose folder holds it,
// the most specific first, a folder many apps share claiming none; else the one named as the shortcut is.
const entryOfIndexed = (shortcut: Pick<Shortcut, "name" | "target">, index: EntryIndex): Entry | undefined => {
    const program = lower(shortcut.target);
    const iconed = index.byIcon.get(program);
    if (iconed !== undefined) {
        return iconed;
    }
    for (let slash = program.lastIndexOf("\\"); slash > 2; slash = program.lastIndexOf("\\", slash - 1)) {
        const folderHit = index.byFolder.get(program.slice(0, slash));
        if (folderHit !== undefined) {
            return folderHit;
        }
    }
    return index.byName.get(lower(shortcut.name));
};

// What a Start menu folder holds besides the app itself: its uninstaller, its manual, its website.
const NOT_THE_APP = /\b(?:uninstall|uninstaller|deinstall\w*|odinstaluj|readme|release notes|help|manual|documentation|license|website|homepage)\b/i;
const UNINSTALLER = /^(?:unins\d*|uninst\w*|uninstall\w*)\.exe$/i;

// Whether a shortcut is an app: a program outside Windows' own folder that is not an uninstaller, a manual or a link.
const isAppShortcut = (shortcut: Shortcut, windowsPrefix: string): boolean =>
    lower(shortcut.target).endsWith(".exe") &&
    !lower(shortcut.target).startsWith(windowsPrefix) &&
    !NOT_THE_APP.test(shortcut.name) &&
    !UNINSTALLER.test(win32.basename(shortcut.target));

interface WingetIndex {
    readonly exact: ReadonlyMap<string, string>;
    readonly truncated: readonly { readonly prefix: string; readonly id: string }[];
}

const indexWinget = (rows: readonly WingetRow[]): WingetIndex => {
    const exact = new Map<string, string>();
    const truncated: { readonly prefix: string; readonly id: string }[] = [];
    for (const row of rows) {
        const name = row.name;
        if (!exact.has(name)) {
            exact.set(name, row.id);
        }
        if (name.endsWith("…") && name.length > 4) {
            truncated.push({ prefix: name.slice(0, -1).trimEnd(), id: row.id });
        }
    }
    return { exact, truncated };
};

// winget's name for an Uninstall entry, matched as winget shows it: whole, or cut short with "…".
const wingetIdOfIndexed = (name: string, index: WingetIndex): string | undefined => {
    const direct = index.exact.get(name);
    if (direct !== undefined) {
        return direct;
    }
    for (const row of index.truncated) {
        if (name.startsWith(row.prefix)) {
            return row.id;
        }
    }
    return undefined;
};

// The app shortcuts, one per program and its arguments (a copy in the other Start menu is the same app), and none with
// arguments for a program that also has a shortcut without (ONLYOFFICE's "New document", Python's "Module Docs"), in
// name order.
const appShortcuts = (listing: WindowsListing): Shortcut[] => {
    const windowsPrefix = `${lower(listing.windows.replace(/[\\/]+$/, ""))}\\`;
    const shortcuts = listing.shortcuts.filter((shortcut) => isAppShortcut(shortcut, windowsPrefix));
    const plain = new Set(shortcuts.filter((shortcut) => shortcut.args.trim() === "").map((shortcut) => lower(shortcut.target)));
    const seen = new Set<string>();
    return shortcuts
        .toSorted((one, other) => one.name.localeCompare(other.name))
        .filter((shortcut) => {
            const trimmedArgs = shortcut.args.trim();
            const targetLower = lower(shortcut.target);
            const key = `${targetLower}|${lower(trimmedArgs)}`;
            const kept = !seen.has(key) && (trimmedArgs === "" || !plain.has(targetLower));
            seen.add(key);
            return kept;
        });
};

// What says the app runs: its program, or any program in its own folder (a Squirrel app's Update.exe starts it from a
// versioned folder beside it; an Electron app's helpers run from its folder too).
const runningOf = (target: string): RunningMatch => {
    const folder = win32.dirname(target);
    return { paths: [target], names: [], under: ownFolder(folder) ? `${folder}\\` : undefined };
};

// Every app shortcut as an installed app, with its Uninstall entry's version and uninstaller and winget's id for that
// entry. Pure.
export const windowsAppsOf = (listing: WindowsListing, rows: readonly WingetRow[], icons: ReadonlyMap<string, string>): PlatformApp[] => {
    const entryIndex = indexEntries(listing.entries);
    const wingetIndex = indexWinget(rows);
    const shortcuts = appShortcuts(listing).map((shortcut) => ({ shortcut, entry: entryOfIndexed(shortcut, entryIndex) }));
    const sharing = new Map<Entry, number>();
    for (const { entry } of shortcuts) {
        if (entry !== undefined) {
            sharing.set(entry, (sharing.get(entry) ?? 0) + 1);
        }
    }
    return shortcuts.map(({ shortcut, entry }): PlatformApp => {
        const winget = entry === undefined ? undefined : wingetIdOfIndexed(entry.name, wingetIndex);
        const quiet = entry?.quiet.trim() ?? "";
        const loud = entry?.uninstall.trim() ?? "";
        return {
            id: appIdFrom(lower(`${shortcut.target}|${shortcut.args.trim()}`), "win"),
            name: shortcut.name,
            version: entry?.version,
            icon: icons.get(lower(shortcut.target)),
            package: winget === undefined ? undefined : { manager: "winget", id: winget },
            launch: { kind: "shortcut", path: shortcut.lnk },
            running: runningOf(shortcut.target),
            uninstaller: quiet !== "" ? { command: quiet, quiet: true } : loud !== "" ? { command: loud, quiet: false } : undefined,
            // One entry behind several shortcuts is a suite (Office, LibreOffice): removing any one removes it whole.
            removes: entry !== undefined && (sharing.get(entry) ?? 0) > 1 ? entry.name : undefined,
        };
    });
};

// The icons of these programs, 32×32 PNGs, by program path lowercased; one that cannot be read is left out.
const iconsScript = (programs: readonly string[]): string => `${PS_UTF8_OUTPUT}$ErrorActionPreference = 'SilentlyContinue';
Add-Type -AssemblyName System.Drawing;
$icons = @{};
foreach ($p in @(${programs.map(psText).join(", ")})) {
  $i = [System.Drawing.Icon]::ExtractAssociatedIcon($p);
  if ($i) { $m = New-Object System.IO.MemoryStream; $i.ToBitmap().Save($m, [System.Drawing.Imaging.ImageFormat]::Png); $icons[$p.ToLower()] = [Convert]::ToBase64String($m.ToArray()) }
}
ConvertTo-Json -Compress -InputObject $icons`;

// Icons read once per program for the agent's life: a program's icon does not change while it stays installed.
const iconCache = new Map<string, string | undefined>();

const readIcons = async (programs: readonly string[]): Promise<Map<string, string>> => {
    const missing = [...new Set(programs.map(lower))].filter((program) => !iconCache.has(program));
    if (missing.length > 0) {
        try {
            const read = z
                .record(z.string(), z.string())
                .catch({})
                .parse(JSON.parse((await powershell(iconsScript(missing), 60_000)).trim() || "{}"));
            for (const program of missing) {
                const base64 = read[program];
                const url = base64 === undefined ? undefined : `data:image/png;base64,${base64}`;
                iconCache.set(program, url !== undefined && url.length <= ICON_MAX_CHARS ? url : undefined);
            }
        } catch {
            // no icons this time (a script scanner, a locked-down PowerShell); asked again next read
        }
    }
    return new Map(
        programs.map(lower).flatMap((program) => {
            const url = iconCache.get(program);
            return url === undefined ? [] : [[program, url] as const];
        }),
    );
};

// `winget list`, read by the columns its separator line sets under its header: whatever language the header is in,
// the name, the id and the version are the first three. A row whose id winget cut short (with "…") is no id. Pure.
export const parseWingetList = (text: string): WingetRow[] => {
    const lines = text
        .replace(ANSI, "")
        .split(/\r?\n/)
        .map((line) => line.split("\r").at(-1) ?? "");
    const separator = lines.findIndex((line) => /^-{10,}\s*$/.test(line));
    const header = lines[separator - 1];
    if (separator < 1 || header === undefined) {
        return [];
    }
    const starts = [...header].flatMap((char, index) => (char !== " " && (index === 0 || header[index - 1] === " ") ? [index] : []));
    if (starts.length < 3) {
        return [];
    }
    return lines.slice(separator + 1).flatMap((line) => {
        const cell = (column: number): string => line.slice(starts[column], starts[column + 1]).trim();
        const [name, id, version] = [cell(0), cell(1), cell(2)];
        return name === "" || id === "" || id.includes("…") || /\s/.test(id) ? [] : [{ name, id, version }];
    });
};

// winget's own list, held ten minutes: it takes seconds, and what winget knows changes only with an install.
const WINGET_LIST_MS = 10 * 60_000;
const wingetRows = cachedAsync<"", WingetRow[]>({ ttlMs: WINGET_LIST_MS, maxEntries: 1 });

export const forgetWingetList = (): void => wingetRows.clear();

const readWingetRows = async (): Promise<WingetRow[]> =>
    await wingetRows.get("", async () => {
        const result = await runBounded("winget.exe", ["list", "--source", "winget", "--accept-source-agreements", "--disable-interactivity"], {
            timeoutMs: 60_000,
        });
        return result.spawnError === undefined ? parseWingetList(result.stdout.text) : [];
    });

export const readWindowsApps = async (): Promise<PlatformApp[]> => {
    const listing = WindowsListingSchema.parse(JSON.parse((await powershell(WINDOWS_APPS_SCRIPT, 60_000)).trim()));
    const windowsPrefix = `${lower(listing.windows.replace(/[\\/]+$/, ""))}\\`;
    const [rows, icons] = await Promise.all([
        // without winget's list the apps are listed with no winget id
        readWingetRows().catch((): WingetRow[] => []),
        readIcons(listing.shortcuts.filter((shortcut) => isAppShortcut(shortcut, windowsPrefix)).map((shortcut) => shortcut.target)),
    ]);
    return windowsAppsOf(listing, rows, icons);
};

// Every program running that this account can see the path of (an elevated one shows none, and is not counted).
export const readWindowsRunning = async (): Promise<RunningPrograms> => {
    const text = await powershell(`${PS_UTF8_OUTPUT}Get-Process | ForEach-Object { $_.Path } | Where-Object { $_ }`, 30_000);
    const paths = text
        .split(/\r?\n/)
        .map((line) => lower(line.trim()))
        .filter((line) => line !== "");
    return { paths: new Set(paths), names: new Set(paths.map((path) => basename(path.replaceAll("\\", "/")))), flatpaks: new Set() };
};

// A shortcut is opened as the Start menu would: with its own arguments and folder.
export const launchWindowsApp = async (shortcut: string): Promise<void> => {
    await powershell(`Start-Process -FilePath ${psText(shortcut)};`, 30_000);
};
