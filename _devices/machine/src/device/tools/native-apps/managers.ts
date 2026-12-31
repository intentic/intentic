import { runBounded } from "@intentic/base/process";
import { psText } from "@intentic/desktop-automation";
import type { DeviceAppManager, DeviceAppWait } from "@intentic/sandbox-contract/schemas/device-apps";
import { onPath } from "./app-reading.js";
import type { AppJobPhase } from "@intentic/sandbox-contract/schemas/native-apps";

/* HOW THIS COMPUTER INSTALLS AND REMOVES A PACKAGE (2026-12-21), with the manager it already has: winget on Windows,
   Flatpak (for this user, from Flathub) or apt on Linux, Homebrew casks on a Mac. Each install or removal is a plan of
   one or more commands (`JobPlan`), run by app-jobs.ts, which keeps its log and its phase; each command's lines are read
   here for what they say of the phase and the progress. Nothing here asks for a password silently:
   - winget installs for this user first (`--scope user`), and for every user only when the package has no installer for
     one user alone; then Windows asks an administrator's yes on the screen, which this sees as `consent.exe` running and
     says as `waiting` for `elevation`.
   - apt needs root: run directly as root, through `sudo -n` where sudo asks no password, or through `pkexec`, whose
     password prompt is on the computer's screen (`waiting` for `password` until apt speaks). With none of them, Debian
     packages are not offered here at all.
   - A removal through apt is simulated first and refused when it would take anything with it but the one package. */

export interface JobChange {
    readonly phase?: AppJobPhase;
    readonly progress?: { readonly done: number; readonly total?: number } | null;
    readonly detail?: string | null;
    // `null` ends a wait the job was in.
    readonly waiting?: DeviceAppWait | null;
}

export interface StepOutcome {
    readonly exitCode: number | null;
    readonly spawnError?: Error | undefined;
    readonly aborted: boolean;
    readonly timedOut: boolean;
    // The step's own lines, progress bars left out, for a failure to quote.
    readonly lines: readonly string[];
}

export interface StepOptions {
    readonly env?: NodeJS.ProcessEnv | undefined;
    // What a line says of the job, read as it arrives.
    readonly read?: ((line: string) => JobChange | undefined) | undefined;
    // Asked every few seconds while the step runs, for what no line says (Windows' administrator prompt).
    readonly look?: (() => Promise<JobChange | undefined>) | undefined;
    // Not stopped by a cancel while the job's phase is `install`: it is putting files in place then, and stopping it there
    // leaves the app half installed or half removed. Flatpak's are whole or not at all, so its commands never need it.
    readonly finishes?: boolean | undefined;
    // Its command reads the end of its stdin as the word to stop (runBounded's `stopsOnEof`).
    readonly stopsOnEof?: boolean | undefined;
    readonly timeoutMs: number;
}

export interface JobIo {
    readonly set: (change: JobChange) => void;
    readonly note: (line: string) => void;
    readonly run: (command: string, args: readonly string[], options: StepOptions) => Promise<StepOutcome>;
}

// A failure said in words, for the job's `error`.
export class JobFailure extends Error {}

export type JobPlan = (io: JobIo) => Promise<void>;

// The longest one command may run: a big game's installer on a slow line.
const STEP_MS = 60 * 60_000;

// ANSI colour and cursor sequences, which winget and brew write even to a pipe on some builds.
export const ANSI = /\u001b\[[0-9;?]*[A-Za-z]|\u001b\][^\u0007]*\u0007/g;
export const cleanLine = (line: string): string => line.replace(ANSI, "").trim();

// A line that is only a progress bar or a spinner, which a log keeps one of at most.
export const isProgressLine = (line: string): boolean => /^[-\\|/]$/.test(line) || /[█▒#]{3,}/.test(line) || /^\s*\d{1,3}(?:\.\d+)?%\s*$/.test(line);

const UNITS = new Map([
    ["B", 1],
    ["KB", 1024],
    ["MB", 1024 ** 2],
    ["GB", 1024 ** 3],
]);

// What a failed command said last, for the job's error: its last lines that are not progress, at most 400 characters.
const lastWords = (lines: readonly string[]): string => {
    const said = lines.filter((line) => line !== "" && !isProgressLine(line)).slice(-3).join(" ");
    return said.length > 400 ? `…${said.slice(-400)}` : said;
};

const failedWith = (what: string, outcome: StepOutcome): JobFailure => {
    if (outcome.spawnError !== undefined) {
        return new JobFailure(`${what} could not start: ${outcome.spawnError.message}`);
    }
    if (outcome.timedOut) {
        return new JobFailure(`${what} ran for an hour without finishing and was stopped.`);
    }
    const said = lastWords(outcome.lines);
    return new JobFailure(`${what} failed (exit ${String(outcome.exitCode)})${said === "" ? "." : `: ${said}`}`);
};

const assertDone = (what: string, outcome: StepOutcome): void => {
    if (outcome.spawnError !== undefined || outcome.exitCode !== 0) {
        throw failedWith(what, outcome);
    }
};

/* WINGET */

// winget's own exit codes (its returnCodes.md), as the unsigned numbers Windows reports.
export const WINGET = {
    noApplicableInstaller: 0x8a150010,
    noPackageFound: 0x8a150014,
    alreadyInstalled: 0x8a150061,
    packageInUse: 0x8a150101,
    installInProgress: 0x8a150102,
    fileInUse: 0x8a150103,
    diskFull: 0x8a150105,
    noNetwork: 0x8a150107,
    rebootToFinish: 0x8a150109,
    rebootFirst: 0x8a15010a,
    cancelledByUser: 0x8a15010c,
    installerAlreadyInstalled: 0x8a15010d,
    blockedByPolicy: 0x8a15010f,
} as const;

const unsigned = (code: number | null): number | undefined => (code === null ? undefined : code >>> 0);

// What a winget exit code means for the job, in words, where winget's own last line would not say it plainly.
const wingetWords = (code: number, pkg: string): string | undefined =>
    new Map<number, string>([
        [WINGET.noPackageFound, `winget knows no package "${pkg}".`],
        [WINGET.packageInUse, "The app is running: close it on this computer and try again."],
        [WINGET.fileInUse, "A file it needs is in use: close the app on this computer and try again."],
        [WINGET.installInProgress, "Another installation is running on this computer: try again when it ends."],
        [WINGET.diskFull, "This computer's disk is full."],
        [WINGET.noNetwork, "The installer could not reach the network."],
        [WINGET.rebootFirst, "Windows needs a restart before this can be installed."],
        [WINGET.cancelledByUser, "The installer was cancelled on this computer."],
        [WINGET.blockedByPolicy, "This computer's policy blocks the install."],
    ]).get(code);

// One line of winget's output: a URL is the download starting, `12.0 MB / 98.2 MB` its progress, and a finished
// download the installer about to run.
export const wingetLine = (line: string): JobChange | undefined => {
    if (/https?:\/\//.test(line)) {
        return { phase: "download", detail: null };
    }
    const bytes = /([\d.,]+)\s*(B|KB|MB|GB)\s*\/\s*([\d.,]+)\s*(B|KB|MB|GB)/.exec(line);
    if (bytes !== null) {
        const amount = (value: string, unit: string): number => Math.round(Number(value.replace(",", ".")) * (UNITS.get(unit) ?? 1));
        const done = amount(bytes[1] ?? "0", bytes[2] ?? "B");
        const total = amount(bytes[3] ?? "0", bytes[4] ?? "B");
        return total > 0 && done >= total ? { phase: "install", progress: null } : { phase: "download", progress: total > 0 ? { done, total } : { done } };
    }
    return isProgressLine(line) ? percentLine(line) : undefined;
};

// winget's lines over one install. Its bar goes missing where winget draws none, so the first plain line after a
// download's URL (the installer's hash verified, in whatever language) also says the installer is about to run.
export const wingetReader = (): ((line: string) => JobChange | undefined) => {
    let downloading = false;
    return (line) => {
        const change = wingetLine(line);
        const over = downloading && change === undefined && !isProgressLine(line);
        downloading = change?.phase === "download" || (downloading && !over && change?.phase === undefined);
        return over ? { phase: "install", progress: null } : change;
    };
};

// Windows' administrator prompt is consent.exe, on the secure desktop; tasklist names it whatever the language.
const consentShowing = async (): Promise<boolean> => {
    const result = await runBounded("tasklist.exe", ["/FI", "IMAGENAME eq consent.exe", "/NH"], { timeoutMs: 10_000 });
    return result.stdout.text.toLowerCase().includes("consent.exe");
};

const elevationLook = async (): Promise<JobChange> => ((await consentShowing()) ? { phase: "waiting", waiting: "elevation" } : { waiting: null });

// Store apps are 12-character product ids (9NBLGGH4NNS1); everything else is in winget's own source.
const wingetSource = (pkg: string): string => (/^[0-9A-Z]{12}$/.test(pkg) ? "msstore" : "winget");

const wingetOutcome = (outcome: StepOutcome, pkg: string, what: string): "done" | "needs-machine-scope" => {
    const code = unsigned(outcome.exitCode);
    if (outcome.spawnError === undefined && (code === 0 || code === WINGET.alreadyInstalled || code === WINGET.installerAlreadyInstalled || code === WINGET.rebootToFinish)) {
        return "done";
    }
    if (code === WINGET.noApplicableInstaller) {
        return "needs-machine-scope";
    }
    const words = code === undefined ? undefined : wingetWords(code, pkg);
    if (words !== undefined) {
        throw new JobFailure(words);
    }
    const failure = failedWith(what, outcome);
    throw new JobFailure(code === undefined ? failure.message : `${failure.message} (0x${code.toString(16).toUpperCase()})`);
};

export const wingetInstall =
    (pkg: string): JobPlan =>
    async (io) => {
        const args = ["install", "--id", pkg, "--exact", "--source", wingetSource(pkg), "--accept-package-agreements", "--accept-source-agreements", "--disable-interactivity"];
        const step = () => ({ read: wingetReader(), look: elevationLook, finishes: true, timeoutMs: STEP_MS });
        io.set({ phase: "download", detail: "winget is finding its installer" });
        const own = await io.run("winget.exe", [...args, "--scope", "user"], step());
        if (wingetOutcome(own, pkg, "winget") === "done") {
            return;
        }
        io.note("It has no installer for one user alone: installing it for every user, which Windows asks an administrator's yes for.");
        io.set({ phase: "install", detail: "Installing for every user" });
        if (wingetOutcome(await io.run("winget.exe", args, step()), pkg, "winget") === "needs-machine-scope") {
            throw new JobFailure(`winget has no installer of "${pkg}" for this computer.`);
        }
    };

export const wingetRemove =
    (pkg: string): JobPlan =>
    async (io) => {
        io.set({ phase: "install", detail: "winget is running its uninstaller" });
        const outcome = await io.run("winget.exe", ["uninstall", "--id", pkg, "--exact", "--silent", "--accept-source-agreements", "--disable-interactivity"], {
            read: wingetLine,
            look: elevationLook,
            finishes: true,
            timeoutMs: STEP_MS,
        });
        if (wingetOutcome(outcome, pkg, "winget") !== "done") {
            throw new JobFailure(`winget could not remove "${pkg}".`);
        }
    };

// An uninstall command as its installer registered it, split into the program and the rest: `"C:\…\unins000.exe" /SILENT`,
// an unquoted path with spaces up to its first `.exe` (as Windows reads it), or `MsiExec.exe /I{…}`, which opens the
// package's own maintenance and removes with /X instead. Pure.
export const uninstallCommand = (command: string): { readonly program: string; readonly args: string } | undefined => {
    const trimmed = command.trim();
    const quoted = /^"([^"]+)"\s*(.*)$/.exec(trimmed);
    const bare = /^(.+?\.exe)\b\s*(.*)$/i.exec(trimmed);
    const [program, args] = quoted !== null ? [quoted[1] ?? "", quoted[2] ?? ""] : bare !== null ? [bare[1] ?? "", bare[2] ?? ""] : ["", ""];
    if (program === "") {
        return undefined;
    }
    return { program, args: /msiexec/i.test(program) ? args.replace(/\/I(\s*\{)/i, "/X$1") : args };
};

// The uninstaller its installer registered, run as Windows' own Apps settings would: a quiet one asks nothing, any other
// shows its own window, which is the computer's person's to answer.
export const windowsUninstaller =
    (command: string, quiet: boolean): JobPlan =>
    async (io) => {
        const split = uninstallCommand(command);
        if (split === undefined) {
            throw new JobFailure(`Its uninstaller is registered as "${command.slice(0, 200)}", which is not a program to run.`);
        }
        io.set(quiet ? { phase: "install", detail: "Running its uninstaller" } : { phase: "waiting", waiting: "installer", detail: "Its uninstaller is open on this computer's screen" });
        const argumentList = split.args === "" ? "" : ` -ArgumentList ${psText(split.args)}`;
        const outcome = await io.run(
            "powershell.exe",
            ["-NoProfile", "-NonInteractive", "-Command", `$p = Start-Process -FilePath ${psText(split.program)}${argumentList} -Wait -PassThru; exit $p.ExitCode`],
            { look: quiet ? elevationLook : undefined, finishes: true, timeoutMs: STEP_MS },
        );
        assertDone("Its uninstaller", outcome);
    };

// How Windows says its administrator prompt was answered no, and Windows Installer that its own wizard was closed, or that
// all went well but for a restart to come.
const DECLINED = 1223;
const MSI = { cancelled: 1602, busy: 1618, restartsNow: 1641, restartLater: 3010 } as const;

// Opened as a double-click opens it, so one that needs an administrator asks for one itself. Waited on alone: an installer
// that ends by starting its app would otherwise count as running until that app is closed.
const openAndWait = (program: string, args: string): string =>
    [
        "$i = New-Object System.Diagnostics.ProcessStartInfo",
        `$i.FileName = ${psText(program)}`,
        `$i.Arguments = ${psText(args)}`,
        "$i.UseShellExecute = $true",
        "try { $p = [System.Diagnostics.Process]::Start($i) } catch { $e = $_.Exception; while ($e.InnerException) { $e = $e.InnerException }; " +
            `if ($e.NativeErrorCode -eq ${String(DECLINED)}) { exit ${String(DECLINED)} }; [Console]::Error.WriteLine($e.Message); exit 1 }`,
        "if ($null -eq $p) { exit 0 }",
        "$p.WaitForExit()",
        "exit $p.ExitCode",
    ].join("; ");

/** An installer the sandbox sent, run as the computer's own person would: its wizard on their screen, theirs to answer. */
export const windowsInstaller =
    (file: string): JobPlan =>
    async (io) => {
        const msi = /\.msi$/iu.test(file);
        const open = { phase: "waiting", waiting: "installer", detail: "Its installer is open on this computer's screen" } as const;
        io.set(open);
        const outcome = await io.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", msi ? openAndWait("msiexec.exe", `/i "${file}"`) : openAndWait(file, "")], {
            look: async () => ((await consentShowing()) ? { phase: "waiting", waiting: "elevation" } : open),
            finishes: true,
            timeoutMs: STEP_MS,
        });
        switch (outcome.exitCode) {
            case MSI.restartsNow:
            case MSI.restartLater:
                io.note("It asks for a restart of Windows to finish.");
                return;
            case DECLINED:
                throw new JobFailure("Windows' administrator prompt was declined on this computer.");
            case MSI.cancelled:
                throw new JobFailure("The installer was closed before it finished.");
            case MSI.busy:
                throw new JobFailure("Another installation is running on this computer: try again when it ends.");
            default:
                assertDone("Its installer", outcome);
        }
    };

/* FLATPAK */

const FLATHUB = "https://dl.flathub.org/repo/flathub.flatpakrepo";

// A percentage anywhere in the line (`45%`, curl's `100.0%`), as progress out of 100.
export const percentLine = (line: string): JobChange | undefined => {
    const percent = /(?<![\d.])(\d{1,3}(?:\.\d+)?)\s*%/.exec(line);
    return percent === null ? undefined : { progress: { done: Math.min(100, Math.round(Number(percent[1]))), total: 100 } };
};

export const flatpakInstall =
    (pkg: string): JobPlan =>
    async (io) => {
        io.set({ phase: "setup", detail: "Adding Flathub for this user" });
        const remote = await io.run("flatpak", ["remote-add", "--user", "--if-not-exists", "flathub", FLATHUB], { timeoutMs: 120_000 });
        assertDone("Adding Flathub", remote);
        io.set({ phase: "install", detail: null });
        const outcome = await io.run("flatpak", ["install", "--user", "-y", "--noninteractive", "flathub", pkg], { read: percentLine, timeoutMs: STEP_MS });
        assertDone("flatpak", outcome);
    };

export const flatpakRemove =
    (pkg: string, scope: "user" | "system"): JobPlan =>
    async (io) => {
        io.set({ phase: "install", detail: scope === "system" ? "Installed for every user: this computer may ask for a password" : null });
        const outcome = await io.run("flatpak", ["uninstall", `--${scope}`, "-y", "--noninteractive", pkg], { read: percentLine, timeoutMs: STEP_MS });
        assertDone("flatpak", outcome);
    };

/* APT */

// How a command gets root here: as root already, sudo that asks no password, or pkexec with a screen for its prompt.
interface RootRoute {
    readonly prefix: readonly string[];
    readonly asks: boolean;
}

export interface RootHost {
    readonly uid: () => number;
    readonly sudoWithoutPassword: () => Promise<boolean>;
    readonly has: (program: string) => Promise<boolean>;
    readonly env: NodeJS.ProcessEnv;
}

const machineRootHost: RootHost = {
    uid: () => process.getuid?.() ?? -1,
    sudoWithoutPassword: async () => (await runBounded("sudo", ["-n", "true"], { timeoutMs: 10_000 })).exitCode === 0,
    has: async (program) => (await onPath(program)) !== undefined,
    env: process.env,
};

export const rootRoute = async (host: RootHost = machineRootHost): Promise<RootRoute | undefined> => {
    if (host.uid() === 0) {
        return { prefix: [], asks: false };
    }
    if ((await host.has("sudo")) && (await host.sudoWithoutPassword())) {
        return { prefix: ["sudo", "-n"], asks: false };
    }
    const screen = (host.env["DISPLAY"] ?? "") !== "" || (host.env["WAYLAND_DISPLAY"] ?? "") !== "";
    return screen && (await host.has("pkexec")) ? { prefix: ["pkexec"], asks: true } : undefined;
};

// apt's machine-readable progress (`-o APT::Status-Fd=1`): `dlstatus:<n>:<percent>:<what>` while it downloads and
// `pmstatus:<package>:<percent>:<what>` while dpkg works, the same in every language. Any of them means a prompt that
// was up has been answered.
export const aptLine = (line: string): JobChange | undefined => {
    const status = /^(dlstatus|pmstatus):[^:]*:([\d.]+):(.*)$/.exec(line);
    if (status === null) {
        return undefined;
    }
    return {
        phase: status[1] === "dlstatus" ? "download" : "install",
        progress: { done: Math.min(100, Math.round(Number(status[2]))), total: 100 },
        detail: (status[3] ?? "").slice(0, 120) || null,
        waiting: null,
    };
};

// The script run as root, its package passed as "$1" so no character of it is read by the shell. What root runs cannot be
// signalled by the account that asked, so the end of the script's stdin is the word to stop: `download` listens for it
// and ends its apt, and the last apt, where dpkg is at work, does not.
const APT_INSTALL = `export DEBIAN_FRONTEND=noninteractive
exec 3<&0 </dev/null
download() {
    apt-get "$@" & apt=$!
    { read -r _ <&3; kill "$apt"; } 2>/dev/null & ear=$!
    wait "$apt"; code=$?
    kill "$ear" 2>/dev/null
    return "$code"
}
download update -q -o APT::Status-Fd=1 &&
download install -y -q --no-remove --download-only -o APT::Status-Fd=1 -- "$1" &&
apt-get install -y -q --no-remove -o APT::Status-Fd=1 -o Dpkg::Use-Pty=0 -- "$1"`;
const APT_REMOVE = 'export DEBIAN_FRONTEND=noninteractive; apt-get remove -y -q -o APT::Status-Fd=1 -o Dpkg::Use-Pty=0 -- "$1"';

const asRoot = async (io: JobIo, phase: "download" | "install", script: string, pkg: string, route: RootRoute | undefined): Promise<void> => {
    if (route === undefined) {
        throw new JobFailure(
            "A Debian package needs root to install or remove, and this computer has no way to ask for it from here: no passwordless sudo, and no pkexec with a screen for its password prompt.",
        );
    }
    io.set(route.asks ? { phase: "waiting", waiting: "password" } : { phase });
    const [command = "sh", ...rest] = [...route.prefix, "sh", "-c", script, "sh", pkg];
    const outcome = await io.run(command, rest, { read: aptLine, finishes: true, stopsOnEof: true, timeoutMs: STEP_MS });
    // pkexec's own codes: 126 is the prompt dismissed, 127 no agent to show it.
    if (route.asks && outcome.exitCode === 126) {
        throw new JobFailure("The password prompt on this computer was dismissed.");
    }
    if (route.asks && outcome.exitCode === 127 && outcome.lines.some((line) => /authentication agent/i.test(line))) {
        throw new JobFailure("This computer has no password prompt to show (no polkit agent is running on its desktop).");
    }
    assertDone("apt", outcome);
};

export const aptInstall =
    (pkg: string, route: () => Promise<RootRoute | undefined> = rootRoute): JobPlan =>
    async (io) =>
        await asRoot(io, "download", APT_INSTALL, pkg, await route());

// What `apt-get -s remove` would take out: every `Remv <package> [...]` line. Pure.
const simulatedRemovals = (lines: readonly string[]): string[] => lines.flatMap((line) => /^Remv (\S+)/.exec(line)?.[1] ?? []);

export const aptRemove =
    (pkg: string, route: () => Promise<RootRoute | undefined> = rootRoute): JobPlan =>
    async (io) => {
        io.set({ phase: "setup", detail: "Asking apt what the removal would take" });
        const simulated = await io.run("apt-get", ["-s", "remove", "--", pkg], { env: { ...process.env, LC_ALL: "C" }, timeoutMs: 120_000 });
        assertDone("apt", simulated);
        const removed = simulatedRemovals(simulated.lines);
        if (removed.length === 0) {
            throw new JobFailure(`apt would remove nothing: "${pkg}" is not installed as a Debian package.`);
        }
        const others = removed.filter((name) => name !== pkg);
        if (others.length > 0) {
            throw new JobFailure(
                `Removing "${pkg}" would also remove ${others.slice(0, 8).join(", ")}${others.length > 8 ? ` and ${others.length - 8} more` : ""}, so it was not done from here. Remove it on the computer itself if that is meant.`,
            );
        }
        await asRoot(io, "install", APT_REMOVE, pkg, await route());
    };

/* HOMEBREW */

const BREW_ENV = { HOMEBREW_NO_AUTO_UPDATE: "1", HOMEBREW_NO_INSTALL_CLEANUP: "1", HOMEBREW_NO_ENV_HINTS: "1", NONINTERACTIVE: "1" };

// brew's `==> Downloading`, `==> Installing Cask`, `==> Moving App`, `==> Uninstalling Cask`, and curl's `###  45.2%`.
export const brewLine = (line: string): JobChange | undefined => {
    if (line.startsWith('==> Downloading')) {
        return { phase: "download", progress: null };
    }
    if (/^==> (?:Installing|Moving|Uninstalling|Removing|Purging|Backing)/.test(line)) {
        return { phase: "install", progress: null, detail: line.slice(4, 124) };
    }
    return /#/.test(line) ? percentLine(line) : undefined;
};

export const brewInstall =
    (pkg: string, brew: string): JobPlan =>
    async (io) => {
        io.set({ phase: "download" });
        const outcome = await io.run(brew, ["install", "--cask", pkg], { env: { ...process.env, ...BREW_ENV }, read: brewLine, finishes: true, timeoutMs: STEP_MS });
        assertDone("brew", outcome);
    };

export const brewRemove =
    (pkg: string, brew: string): JobPlan =>
    async (io) => {
        io.set({ phase: "install" });
        const outcome = await io.run(brew, ["uninstall", "--cask", pkg], { env: { ...process.env, ...BREW_ENV }, read: brewLine, finishes: true, timeoutMs: STEP_MS });
        assertDone("brew", outcome);
    };

/* WHICH MANAGERS ARE HERE */

// The managers a Linux computer installs with, in the order it prefers them: Flatpak first, which installs for this user
// with no password, then apt where a way to root exists.
export const linuxManagers = async (has: RootHost["has"], root: () => Promise<RootRoute | undefined>): Promise<DeviceAppManager[]> => {
    const [flatpak, apt, dpkg] = await Promise.all([has("flatpak"), has("apt-get"), has("dpkg")]);
    const debian = apt && dpkg && (await root()) !== undefined;
    return [...(flatpak ? (["flatpak"] as const) : []), ...(debian ? (["debian"] as const) : [])];
};

export const wingetAnswers = async (): Promise<boolean> => {
    const result = await runBounded("winget.exe", ["--version"], { timeoutMs: 20_000 });
    return result.spawnError === undefined && result.exitCode === 0;
};
