// IO half of parse.ts's pure functions: this shells out, parse.ts reads the answer. Nothing here asserts, so a probe is
// reusable by a tier expecting yes and one expecting no (the doctor's "already installed?" wants undefined).

import { errorMessage } from "@intentic/base/errors";
import { desktop, windowsSession, type SessionState, type WindowInfo } from "@intentic/desktop-automation";
import { appProcesses } from "./app.js";
import { CONFIRM_BUTTON } from "./constants.js";
import {
    asList,
    containerNames,
    installedApp,
    missingEnvNames,
    ownedBy,
    publishedPort,
    type InstalledApp,
    type RunnerTask,
    type UninstallEntry,
} from "./parse.js";
import { powershell, run } from "./run.js";
import { clickSetupButton } from "./native/task-dialog.js";

// Both hives: currentUser install mode puts the app in HKCU, an elevated or per-machine install in HKLM.
const UNINSTALL_KEYS = [
    `HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*`,
    `HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*`,
    `HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*`,
];

// WebView2 Runtime's fixed client id in the Edge updater's registry; Microsoft's constant, not ours.
const WEBVIEW2_CLIENT = `{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}`;

export const findInstalledApp = async (displayName: string): Promise<InstalledApp | undefined> => {
    // -ErrorAction SilentlyContinue: no WOW6432Node hive is an ordinary machine, not a broken one.
    const result = await powershell(
        `$ErrorActionPreference='SilentlyContinue'
         Get-ItemProperty ${UNINSTALL_KEYS.map((key) => `'${key}'`).join(`,`)} |
           Select-Object DisplayName,DisplayVersion,InstallLocation,UninstallString |
           ConvertTo-Json -Depth 3 -Compress`,
    );
    return installedApp(asList<UninstallEntry>(result.stdout), displayName);
};

// Reads the registry rather than firing a link: this asks whether the scheme is registered at all, true even before the
// app has ever run.
export const schemeCommand = async (scheme: string): Promise<string | undefined> => {
    const result = await powershell(
        `$ErrorActionPreference='SilentlyContinue'
         $key = 'Registry::HKEY_CURRENT_USER\\Software\\Classes\\${scheme}\\shell\\open\\command'
         $value = (Get-ItemProperty -Path $key -Name '(default)').'(default)'
         if (-not $value) {
           $key = 'Registry::HKEY_CLASSES_ROOT\\${scheme}\\shell\\open\\command'
           $value = (Get-ItemProperty -Path $key -Name '(default)').'(default)'
         }
         if ($value) { Write-Output $value }`,
    );
    const command = result.stdout.trim();
    return command === `` ? undefined : command;
};

/** The user's own PATH as the registry keeps it (HKCU\Environment), %VARIABLES% unexpanded; empty when there is none. */
export const userPath = async (): Promise<string> => {
    const result = await powershell(
        `$ErrorActionPreference='SilentlyContinue'
         (Get-Item -LiteralPath 'HKCU:\\Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames')`,
    );
    return result.stdout.trim();
};

/** WebView2 runtime's version, or undefined on a machine with none (Windows Server's usual state; the installer fetches it). */
export const webView2 = async (): Promise<string | undefined> => {
    const result = await powershell(
        `$ErrorActionPreference='SilentlyContinue'
         @('HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT}',
           'HKLM:\\SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT}',
           'HKCU:\\SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT}') |
           ForEach-Object { Get-ItemProperty -Path $_ } |
           Select-Object pv |
           ConvertTo-Json -Compress`,
    );
    return asList<{ pv?: string }>(result.stdout).find((entry) => (entry.pv ?? ``) !== ``)?.pv;
};

// Whether this process can see a desktop at all: a runner installed as a Windows service runs in session 0, with no
// window ever mapped, and every assertion after it fails for a reason that isn't the product.
export const userInteractive = async (): Promise<boolean> => {
    const result = await powershell(`[System.Environment]::UserInteractive`);
    return result.stdout.trim().toLowerCase() === `true`;
};

// Repetition read off the triggers, not assumed from the task's existence: a task from before the watchdog existed has
// none. -ErrorAction SilentlyContinue since no task is itself an answer (hand-started), not an error.
export const runnerTask = async (taskName: string): Promise<RunnerTask[]> => {
    const result = await powershell(
        `$ErrorActionPreference='SilentlyContinue'
         Get-ScheduledTask -TaskName '${taskName}' |
           Select-Object @{n='State';e={ [string]$_.State }},
                         @{n='Repetition';e={ ($_.Triggers | Where-Object { $_.Repetition.Interval } |
                                               Select-Object -First 1).Repetition.Interval }} |
           ConvertTo-Json -Depth 3 -Compress`,
    );
    return asList<RunnerTask>(result.stdout);
};

/** Whether a docker CLI is on PATH and its daemon answers. Separate from `dockerContainerOs` on purpose. */
export const dockerReachable = async (): Promise<boolean> => (await run(`docker`, [`info`, `--format`, `{{.OSType}}`])).code === 0;

/** The variables that point a docker CLI at one engine over another (ic's docker.rs `ENGINE_VARS`). */
const ENGINE_VARS = [`DOCKER_HOST`, `DOCKER_TLS_VERIFY`, `DOCKER_CERT_PATH`, `DOCKER_CONTEXT`] as const;

/**
 * Whether Docker Desktop answers, whichever engine this job points its own `docker` at: asked as ic asks it (its
 * `Target::DockerDesktop`), with every engine variable removed. A runner with only Intentic's engine answers no, and the
 * workflow points `docker` at that engine instead (windows-smoke.yml).
 */
export const dockerDesktopReachable = async (): Promise<boolean> =>
    (await run(`docker`, [`info`, `--format`, `{{.OSType}}`], { env: Object.fromEntries(ENGINE_VARS.map((name) => [name, undefined])) })).code === 0;

/**
 * linux or windows, which kind of container this daemon can run. Docker answering isn't enough: Windows-container mode
 * exits 0 too, then fails the sandbox's Linux image pull with an unrelated error. It's Windows CI's default Docker mode,
 * so every runner hits it before any user does.
 */
export const dockerContainerOs = async (): Promise<string | undefined> => {
    const result = await run(`docker`, [`info`, `--format`, `{{.OSType}}`]);
    return result.code === 0 ? result.stdout.trim().toLowerCase() || undefined : undefined;
};

export const dockerInspectRunning = async (container: string): Promise<boolean> => {
    const result = await run(`docker`, [`inspect`, `-f`, `{{.State.Running}}`, container]);
    return result.code === 0 && result.stdout.trim() === `true`;
};

/** The daemon's own answer, read from inside the container so no tunnel or DNS is in the loop. */
export const sandboxHealth = async (container: string): Promise<string | undefined> => {
    const result = await run(`docker`, [`exec`, container, `curl`, `-fsS`, `--max-time`, `10`, `localhost:8787/health`]);
    return result.code === 0 ? result.stdout.trim() : undefined;
};

// Env the run that created this container was actually given; a failed inspect reports every key missing, since a
// container that can't be read carries nothing as far as this can tell.
export const missingContainerEnv = async (container: string, keys: readonly string[]): Promise<string[]> => {
    const result = await run(`docker`, [`inspect`, `-f`, `{{range .Config.Env}}{{println .}}{{end}}`, container]);
    return result.code === 0 ? missingEnvNames(result.stdout, keys) : [...keys];
};

export const dockerLogs = async (container: string, lines: number): Promise<string> => {
    const result = await run(`docker`, [`logs`, `--tail`, String(lines), container]);
    return `${result.stdout}${result.stderr}`;
};

export const removeContainer = async (container: string): Promise<void> => {
    await run(`docker`, [`rm`, `-f`, container]);
};

/** Which host port this container publishes for one of its own, or undefined when it publishes none. */
export const publishedHostPort = async (container: string, containerPort: number): Promise<number | undefined> => {
    const result = await run(`docker`, [`port`, container, `${containerPort}/tcp`]);
    return result.code === 0 ? publishedPort(result.stdout) : undefined;
};

/** Every running container that has claimed a host port, which is how the one holding a derived port is named. */
export const containersPublishing = async (port: number): Promise<string[]> => {
    const result = await run(`docker`, [`ps`, `--filter`, `publish=${port}`, `--format`, `{{.Names}}`]);
    return result.code === 0 ? containerNames(result.stdout) : [];
};

// @intentic/desktop-automation drives the desktop, this repo's Windows counterpart to the Linux tier's xdotool; this is
// the only place that runs it against a real session.
const screen = desktop();

export const windows = async (): Promise<WindowInfo[]> => await screen.windows();

/** The windows of the app running from this executable, the identity `appRunning` and `quitApp` use (`ownedBy`). */
export const appWindows = async (executable: string): Promise<WindowInfo[]> => {
    const open = await screen.windows();
    return ownedBy(open, await appProcesses(executable));
};

// Matched on the distinctive half of the title, so a wording change doesn't turn into a failed build.
const appWindowShowing = async (executable: string, fragment: string): Promise<WindowInfo | undefined> =>
    (await appWindows(executable)).find((window) => window.title.includes(fragment));

/** Whether one of the app's own windows is showing the named screen. */
export const appWindowTitled = async (executable: string, fragment: string): Promise<boolean> => (await appWindowShowing(executable, fragment)) !== undefined;

const ANSWER_CLICKS = 3;
const ANSWER_SETTLE_MS = 3_000;
const ANSWER_POLL_MS = 250;
// In run 37292817794 the desktop timed out for about two minutes after the cold launch. Failed reads spend time
// from this deadline without using up the clicks the dialog gets.
const ANSWER_DEADLINE_MS = 150_000;

export interface ConfirmOps {
    readonly showing: () => Promise<WindowInfo | undefined>;
    readonly click: (dialog: WindowInfo) => Promise<void>;
    readonly sleep: (ms: number) => Promise<void>;
    readonly now: () => number;
}

const desktopOps = (executable: string, titleFragment: string): ConfirmOps => ({
    showing: () => appWindowShowing(executable, titleFragment),
    click: clickSetupButton,
    sleep: async (ms) => await new Promise<void>((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
});

export const answerConfirm = async (
    executable: string,
    titleFragment: string,
    ops: ConfirmOps = desktopOps(executable, titleFragment),
): Promise<string | undefined> => {
    const closed = async (): Promise<boolean> => {
        const deadline = ops.now() + ANSWER_SETTLE_MS;
        for (;;) {
            // allow(silent-catch): a listing that failed (one past run()'s timeout on a loaded runner) is "not known yet", not "still up".
            const still = await ops.showing().catch(() => null);
            if (still === undefined) {
                return true;
            }
            if (ops.now() >= deadline) {
                return false;
            }
            await ops.sleep(ANSWER_POLL_MS);
        }
    };

    // The message may reach the dialog before the PowerShell process reports back. The tier checks the setup
    // marker after the dialog closes, including when that process times out.
    const deadline = ops.now() + ANSWER_DEADLINE_MS;
    let asked = false;
    let clicks = 0;
    while (clicks < ANSWER_CLICKS) {
        try {
            const dialog = await ops.showing();
            if (dialog === undefined) {
                return asked ? undefined : `no window of ${executable}'s is showing "${titleFragment}" any more`;
            }
            asked = true;
            await ops.click(dialog);
            clicks += 1;
        } catch (error) {
            if (ops.now() >= deadline) {
                return errorMessage(error);
            }
            await ops.sleep(ANSWER_POLL_MS);
            continue;
        }
        if (await closed()) {
            return undefined;
        }
    }
    return `"${titleFragment}" was still up after ${ANSWER_CLICKS} clicks on "${CONFIRM_BUTTON}"`;
};

/** Who holds the keyboard, and whether Windows' sign-in screen is over this desktop. */
export const sessionState = async (): Promise<SessionState> => await windowsSession();

/* Ends the program that DRAWS the lock screen, which is not the same as unlocking one. */
export const dismissLockScreen = async (): Promise<void> => {
    await powershell(
        `$ErrorActionPreference='SilentlyContinue'
         Stop-Process -Name 'LockApp' -Force`,
    );
};

/** Fire a link at the OS the way a browser does, `Start-Process`, resolved through the registered handler. */
export const openLink = async (link: string): Promise<void> => {
    await screen.launch(link);
};
