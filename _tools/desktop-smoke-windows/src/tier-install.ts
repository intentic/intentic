// Tier 1: does the Windows installer install, launch, and answer a deep link, with no Docker or credentials (loopback
// stand-ins), so it can gate every release.
// 1. install, including a WebView2 fetch on a runtime-less machine
// 2. on disk: the executable and the scripts it spawns, and the `intentic` terminal command on the user's PATH
// 3. intentic:// registered before the app's first run, since the app rewrites it after
// 4. the deep link, with the app not running and already running (different mechanisms)
// 5. uninstall while the app is running (the ordinary state, since it lives in the tray), silently: what an unattended
//    uninstall removes (the app, its own folders, its PATH entry) and nothing it keeps (installer-hooks.nsh)

import { errorMessage } from "@intentic/base/errors";
import type { WindowInfo } from "@intentic/desktop-automation";
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { appExecutable, appRunning, installSilently, launchApp, quitApp, uninstallSilently } from "./app.js";
import { APP_IDENTIFIER, CONFIRM_TITLE, PRODUCT_NAME, SCHEME, SETUP_LINK, WORKSPACE_TITLE } from "./constants.js";
import type { Harness } from "./harness.js";
import { prepareHermeticDesktop } from "./hermetic.js";
import { type InstalledApp, ownedBy, pathHolds, prepareVerdict, transcriptsSince } from "./parse.js";
import { answerConfirm, appWindowTitled, appWindows, findInstalledApp, openLink, schemeCommand, userPath, webView2, windows } from "./probe.js";
import { run } from "./run.js";

export interface InstallTierOptions {
    /** The Intentic-<version>-x64-setup.exe under test. */
    readonly installer: string;
    /** When this is a release gate, the version Windows must read back from the installed candidate. */
    readonly expectedVersion: string | undefined;
    /** Where the app's workspace window should point; a stub origin keeps this tier hermetic. */
    readonly appUrl: string | undefined;
    /** Leave the app installed when the tier finishes; tier 2 needs it, since it runs the installed scripts. */
    readonly keepInstalled: boolean;
}

const WINDOW_SETTLE_SECONDS = 60;
const LINK_SECONDS = 45;
// From the confirmation to the CLI stand-in the app starts powershell.exe and has it load connect.ps1, which on a
// loaded runner is its own wait: run 38459232153's setup screen took 28 s to appear and the stand-in had not run 10 s
// later, where every run before it found it already run (the release smoke passed the same build an hour earlier).
// Measured since: 0.5 to 6 s on a quiet runner, 30.5 s on one release run (2026-10-18) and past 45 s on the next
// (run 39457009059), both while this machine's WSL fleet ran a pipeline's typechecks beside it. What this asserts is WHICH
// `ic` the setup ran, and a setup that ran a real one never writes the stand-in's marker however long it is given, so a
// generous bound costs a broken build some minutes and a working one nothing.
const SETUP_START_SECONDS = 120;

/** The app's own folders: its settings (roaming) and the webview's profile (local), each named for its identifier. */
const appFolders = (): readonly string[] =>
    [process.env[`APPDATA`], process.env[`LOCALAPPDATA`]].filter((base): base is string => base !== undefined && base !== ``).map((base) => join(base, APP_IDENTIFIER));

// Single-instance plugin's own hidden window (15×15 at the origin), named so window counts by owning program can
// exclude it.
const SINGLE_INSTANCE_WINDOW = `${APP_IDENTIFIER}-siw`;

/** One window's title and rectangle as a string, so a failed count can print what it counted. */
const box = (window: WindowInfo): string => `${window.title} — ${window.bounds.x},${window.bounds.y} ${window.bounds.width}×${window.bounds.height}`;

/** Every window on the desktop by title, from one listing, so a failure can be described from the listing it failed on. */
const titleList = (desktop: readonly WindowInfo[]): string =>
    desktop.length === 0 ? `(no windows)` : desktop.map((window) => `- ${window.title}`).join(`\n`);

// Never throws: it only describes a failure already recorded. A listing that timed out on a swamped desktop (run
// 36850369330: every poll of the desktop had) would otherwise escape as an unhandled rejection, end the tier
// mid-way and skip every assertion after it. The first line only: the rest of the message is the script it ran.
const describeWindows = async (): Promise<string> => {
    try {
        return titleList(await windows());
    } catch (error) {
        return `(the windows could not be listed: ${errorMessage(error).split(`\n`)[0]!.trim()})`;
    }
};

/* WHY A HANDED-OVER SETUP DID NOT START (2026-12-09), said under the row that waited for it. Runs 48151107086 and
 * 48227866381 failed both setup rows with nothing but "waited 120s": the app's record of what it did stays on the
 * runner. On Windows a confirmed setup reaches the CLI stand-in only through this PC's gate, which parks it behind this
 * PC's own setup while the app's PC check says `needsSetup` and Docker does not answer (desktop-app
 * src-tauri/src/handed_setup/rules.rs `pc_gate`), writing `handed-setup.json` for a restart to bring back
 * (handed_setup/park.rs), and that check is `ic docker prepare --dry-run`, asked of the runner as it stands. Past the gate
 * the run can wait on the machine agent's download (handed_setup/app.rs `run`, agent_install.rs), or start and stop short
 * of `ic`, each in a transcript of its own. Never throws: it only describes a failure already recorded. */
const PREPARE_SECONDS = 60;
const TRANSCRIPT_LINES = 15;
const TRANSCRIPTS_SHOWN = 4;

const tailOf = async (path: string): Promise<string> => {
    const lines = (await readFile(path, `utf8`)).trimEnd().split(/\r?\n/);
    return lines.slice(-TRANSCRIPT_LINES).join(`\n`);
};

// The parked setup's file, read against the link: one the cold link's section parked is still there for the next.
const parkedSaid = async (parked: string, since: number): Promise<string> => {
    if (!existsSync(parked)) {
        return `no setup parked on disk`;
    }
    if ((await stat(parked)).mtimeMs >= since) {
        return `the app parked this setup (${parked} written since the link): it waits behind this PC's own setup`;
    }
    return `a setup parked before this link is still on disk (${parked})`;
};

const whySetupDidNotStart = async (installLocation: string, since: number): Promise<string> => {
    const said: string[] = [];
    try {
        said.push(await parkedSaid(join(process.env[`APPDATA`] ?? ``, APP_IDENTIFIER, `handed-setup.json`), since));
        const ic = join(installLocation, `intentic-ic.exe`);
        const check = await run(ic, [`docker`, `prepare`, `--dry-run`], { cwd: installLocation, timeoutMs: PREPARE_SECONDS * 1_000 });
        const verdict = prepareVerdict(check.stdout);
        said.push(
            verdict === undefined
                ? `this PC's check (ic docker prepare --dry-run) said no verdict within ${PREPARE_SECONDS}s, exit ${check.code}: ${check.stderr.trim().split(`\n`)[0] ?? ``}`
                : `this PC's check (ic docker prepare --dry-run) says ${verdict}`,
        );
        const logs = join(process.env[`USERPROFILE`] ?? homedir(), `.intentic`, `logs`);
        const listed = existsSync(logs) ? await readdir(logs) : [];
        const files = await Promise.all(listed.map(async (name) => ({ name, modifiedMs: (await stat(join(logs, name))).mtimeMs })));
        const runs = transcriptsSince(files, since);
        said.push(runs.length === 0 ? `no run of the app's wrote a transcript in ${logs} since the link` : `its runs since the link: ${runs.join(`, `)}`);
        for (const name of runs.slice(-TRANSCRIPTS_SHOWN)) {
            said.push(`--- ${name}, last lines:\n${await tailOf(join(logs, name))}`);
        }
    } catch (error) {
        said.push(`(the rest could not be read: ${errorMessage(error).split(`\n`)[0]!.trim()})`);
    }
    return said.join(`\n`);
};

// The run a confirmed link hands over, held to reaching the CLI stand-in, and under its row when it never did, why.
const assertSetupStarted = async (
    harness: Harness,
    description: string,
    started: () => boolean,
    installLocation: string,
    linkedAt: number,
): Promise<void> => {
    if (!(await harness.untilTrue(SETUP_START_SECONDS, description, started))) {
        harness.detail(await whySetupDidNotStart(installLocation, linkedAt));
    }
};

// Recorded only on refusal: a lost keystroke would otherwise leave later assertions timing out and reading as the app's
// fault.
const answer = (harness: Harness, refusal: string | undefined): void => {
    if (refusal !== undefined) {
        harness.fail(`the confirmation could not be answered`, refusal);
    }
};

// A duplicate lands a moment after the one a title search stops at, so the count is taken after a settle rather than on
// the first sighting.
const DUPLICATE_SETTLE_MS = 3_000;

/* ONE LINK, ONE QUESTION — the row neither smoke tier had, and the reason a duplicate shipped on Linux. */
const assertAskedOnce = async (harness: Harness, app: string): Promise<void> => {
    await delay(DUPLICATE_SETTLE_MS);
    let own: WindowInfo[] = [];
    // Retry a failed listing, keeping the first successful snapshot for the exact count below.
    // Polling for a count of one instead could hide a duplicate confirmation that went away between listings.
    const counted = await harness.untilTrue(30, `the confirmations could be counted`, async () => {
        own = await appWindows(app);
        return true;
    });
    if (!counted) {
        return;
    }
    const asked = own.filter((window) => window.title.includes(CONFIRM_TITLE)).length;
    if (asked === 1) {
        harness.pass(`the link was asked about exactly once`);
        return;
    }
    harness.fail(`one setup link raised ${asked} confirmations`, `External links are being handled more than once.`);
};

// The ic CLI beside the app as intentic-ic.exe (tauri.conf.json `externalBin`), which every script the app runs copies
// into place as ic.exe rather than downloading the same release from GitHub (commands.rs INTENTIC_IC_PATH), and which the
// uninstaller runs to remove the rest of Intentic (installer-hooks.nsh, `ic uninstall`). verify-desktop-bundle.sh finds
// it in the archive; this checks the install put it on disk.
const assertCarriesIc = (harness: Harness, installLocation: string): void => {
    const ic = join(installLocation, `intentic-ic.exe`);
    if (existsSync(ic)) {
        harness.pass(`the ic CLI installed beside the app: ${ic}`);
    } else {
        harness.fail(`no intentic-ic.exe beside the app after install`, `Every setup this install runs would download ic from GitHub again.`);
    }
};

// `intentic .` in a terminal: the launchers in bin/ (tauri.windows.conf.json) and that folder on the user's PATH, which
// the installer's hooks add with PowerShell (installer-hooks.nsh INTENTIC_CLI_PATH). verify-desktop-bundle.sh finds the
// launchers in the archive; this checks the install placed them and the hook ran.
const assertTerminalCommand = async (harness: Harness, installLocation: string): Promise<void> => {
    const bin = join(installLocation, `bin`);
    const missing = [`intentic.cmd`, `intentic`].filter((launcher) => !existsSync(join(bin, launcher)));
    if (missing.length === 0) {
        harness.pass(`the terminal command installed at ${bin}`);
    } else {
        harness.fail(`the terminal command is not on disk after install: ${missing.join(`, `)}`);
    }
    if (pathHolds(await userPath(), bin)) {
        harness.pass(`${bin} is on the user's PATH`);
    } else {
        harness.fail(`${bin} is not on the user's PATH`, `\`intentic .\` would not be found in a new terminal; the install's details say why.`);
    }
};

// The uninstall, run silently over the app while it runs, and what it must leave: no entry, no process, no PATH entry,
// none of the app's own folders.
const uninstallRunning = async (harness: Harness, installed: InstalledApp, executable: string): Promise<void> => {
    harness.section(`uninstall, with the app running`);
    const uninstall = await uninstallSilently(installed.uninstallString);
    if (uninstall.code === 0) {
        harness.pass(`the uninstaller completed unattended, without a prompt`);
    } else {
        harness.fail(`the uninstaller exited ${uninstall.code}`, `${uninstall.stdout}${uninstall.stderr}`);
    }
    await harness.untilTrue(60, `Windows no longer lists it`, async () => (await findInstalledApp(PRODUCT_NAME)) === undefined);
    await harness.untilTrue(30, `no process is left running`, async () => !(await appRunning(executable)));
    // An entry left behind would point every terminal at a folder that is gone.
    if (pathHolds(await userPath(), join(installed.installLocation, `bin`))) {
        harness.fail(`the uninstall left the terminal command's folder on the user's PATH`);
    } else {
        harness.pass(`the terminal command's folder is off the user's PATH`);
    }
    // The app's own folders go with every real uninstall, a silent one included (2026-10-18): its settings, and the
    // webview's profile with the signed-in session in it. Before, they stayed unless "Delete app data" was ticked,
    // which a silent uninstall never does. A silent one keeps the reader's data (sandboxes, saved passwords): that is
    // ic's to keep (`--keep-sandboxes`), and nothing of it is in these folders.
    for (const folder of appFolders()) {
        await harness.untilTrue(30, `the uninstall removed the app's folder ${folder}`, () => !existsSync(folder));
    }
};

export const runInstallTier = async (harness: Harness, options: InstallTierOptions): Promise<void> => {
    if (!existsSync(options.installer)) {
        harness.fail(`the installer is not at ${options.installer}`);
        return;
    }

    const hermetic = await prepareHermeticDesktop(options.appUrl);
    try {
        // Recorded, not asserted: a missing runtime is legitimate, but changes what a launch failure means afterward.
        const runtimeBefore = await webView2();
        harness.section(`the machine, before`);
        harness.pass(`WebView2 runtime: ${runtimeBefore ?? `absent, the installer's bootstrapper has to fetch one`}`);

        const already = await findInstalledApp(PRODUCT_NAME);
        if (already !== undefined) {
            // Not a failure to recover from: installing over an existing one is a different code path, unasserted here.
            harness.fail(
                `${PRODUCT_NAME} ${already.version ?? ``} is already installed at ${already.installLocation}`,
                `This tier asserts a FIRST install on a clean machine. Reset the runner's snapshot, or uninstall by hand:\n  ${already.uninstallString} /S`,
            );
            return;
        }

        // 1. install
        harness.section(`install`);
        const install = await installSilently(options.installer);
        if (install.code === 0) {
            harness.pass(`the installer completed unattended`);
        } else {
            harness.fail(`the installer exited ${install.code}`, `${install.stdout}${install.stderr}`);
            return;
        }

        const installed = await findInstalledApp(PRODUCT_NAME);
        if (installed === undefined) {
            harness.fail(
                `Windows does not list ${PRODUCT_NAME} as installed`,
                `The installer reported success, so this is a bundler-side regression: nothing wrote the uninstall entry that Add/Remove Programs reads.`,
            );
            return;
        }
        harness.pass(`Windows lists it: ${installed.name} ${installed.version ?? `(no version)`} at ${installed.installLocation}`);
        if (options.expectedVersion !== undefined) {
            if (installed.version === options.expectedVersion) {
                harness.pass(`the installed candidate is release ${options.expectedVersion}`);
            } else {
                harness.fail(`Windows installed version ${installed.version ?? `(none)`}, expected ${options.expectedVersion}`);
            }
        }

        // 2. on disk
        harness.section(`on disk`);
        const executable = await appExecutable(installed.installLocation);
        if (executable === undefined) {
            harness.fail(`no executable in ${installed.installLocation}`);
            return;
        }
        harness.pass(`executable at ${executable}`);
        // Process name Windows derives from the executable's base name; window assertions match on this, not title.
        const app = basename(executable, `.exe`);

        // verify-desktop-bundle.sh checks the bundled bytes match source; this checks the install actually placed them.
        const scripts = join(installed.installLocation, `scripts`);
        const shipped = [`connect.ps1`, `recreate.ps1`, `cleanup.ps1`];
        const missing = shipped.filter((script) => !existsSync(join(scripts, script)));
        if (missing.length === 0) {
            harness.pass(`bundled scripts installed at ${scripts}`);
        } else {
            harness.fail(`the bundled scripts are not on disk after install: ${missing.join(`, `)}`);
        }
        assertCarriesIc(harness, installed.installLocation);
        await assertTerminalCommand(harness, installed.installLocation);

        // 3. scheme registration, before first launch
        harness.section(`scheme registration, before first launch`);
        const registered = await schemeCommand(SCHEME);
        if (registered === undefined) {
            harness.fail(
                `nothing is registered for ${SCHEME}://`,
                `Every ${SCHEME}:// link would go nowhere for a user who has just installed and not yet run the app, which is every first-time user.`,
            );
        } else if (registered.includes(installed.installLocation)) {
            harness.pass(`${SCHEME}:// resolves to the installed app: ${registered}`);
        } else {
            harness.fail(`${SCHEME}:// resolves somewhere else: ${registered}`, `Expected a command under ${installed.installLocation}.`);
        }

        // 4. deep link, app not running (checked before any launch, so this is the installer's own registration, not
        //    the app's).
        harness.section(`deep link, app not running`);
        const coldLinkAt = Date.now();
        await openLink(SETUP_LINK);
        if (
            await harness.untilTrue(LINK_SECONDS, `the link started the app, which asked before running it`, () =>
                appWindowTitled(app, CONFIRM_TITLE),
            )
        ) {
            // No screen of its own to land on: the setup runs out of sight (_(2026-10-26) it swapped This device in),
            // so the run itself is what answering it is held to.
            answer(harness, await answerConfirm(app, CONFIRM_TITLE));
            await assertSetupStarted(harness, `the setup ran only the local CLI stand-in`, hermetic.setupStarted, installed.installLocation, coldLinkAt);
        } else {
            harness.detail(await describeWindows());
        }
        await quitApp(executable);
        await harness.untilTrue(20, `the app closed`, async () => (await appWindows(app)).length === 0);

        // 5. launch
        harness.section(`launch`);
        const launch = await launchApp(executable);
        if (launch.code !== 0) {
            harness.fail(`could not start the app`, `${launch.stdout}${launch.stderr}`);
            return;
        }
        if (!(await harness.untilTrue(WINDOW_SETTLE_SECONDS, `the workspace window opened`, () => appWindowTitled(app, WORKSPACE_TITLE)))) {
            harness.detail(
                `The app's window never appeared. On this machine WebView2 was ${runtimeBefore ?? `absent before the install`}; a window that never maps with no runtime present is the runtime, not the app.`,
            );
            harness.detail(await describeWindows());
        }
        if (hermetic.workspaceInspectable) {
            await harness.untilTrue(30, `the workspace WebView loaded the local stub`, () => hermetic.workspaceRequested());
        }
        if (await appRunning(executable)) {
            harness.pass(`the process survived startup`);
        } else {
            harness.fail(`the process exited during startup`, `Workspace origin was ${hermetic.appUrl}.`);
        }

        // 6. deep link, app running (the OS handler, exercising registration and the single-instance forward together).
        harness.section(`deep link, app running`);
        await hermetic.forgetSetup();
        const runningLinkAt = Date.now();
        await openLink(SETUP_LINK);
        if (
            await harness.untilTrue(LINK_SECONDS, `the link reached the running app, which asked before running it`, () =>
                appWindowTitled(app, CONFIRM_TITLE),
            )
        ) {
            await assertAskedOnce(harness, app);
            answer(harness, await answerConfirm(app, CONFIRM_TITLE));
            await assertSetupStarted(harness, `answering it ran the setup`, hermetic.setupStarted, installed.installLocation, runningLinkAt);
        } else {
            harness.detail(await describeWindows());
        }

        // The workspace's one window, still the workspace: the setup runs out of sight, so neither a second window nor a
        // face swapped in over the reader is right. Counted, not measured (a rectangle match could still pass with an
        // extra window mapped). Checked once the run has started, so a late swap is caught rather than raced.
        const visibleFaces = (desktop: readonly WindowInfo[]): WindowInfo[] =>
            ownedBy(desktop, app).filter((window) => window.title !== SINGLE_INSTANCE_WINDOW);
        // The listing the last poll REJECTED, kept rather than read again afterwards: a swap that lands in the
        // seconds a fresh listing costs would leave the detail describing a desktop that passes.
        let rejected: WindowInfo[] = [];
        const workspaceKept = async (): Promise<boolean> => {
            rejected = await windows();
            const own = visibleFaces(rejected);
            return own.length === 1 && own[0]!.title.includes(WORKSPACE_TITLE) && !own[0]!.title.includes(CONFIRM_TITLE);
        };
        // 30s, not 15: one listing may run to run()'s 15s timeout on a loaded runner, and a deadline no longer than
        // that gave the check a single try (run 36886462093 failed on exactly that, with no window ever listed).
        if (!(await harness.untilTrue(30, `the setup ran out of sight, leaving the workspace its one window`, workspaceKept))) {
            // Own windows listed first: two of the app's own and one that isn't the workspace are different failures.
            const own = visibleFaces(rejected);
            harness.detail(own.length === 0 ? `the app showed no window` : own.map((window) => `- ${box(window)}`).join(`\n`));
            harness.detail(titleList(rejected));
        }

        if (await appRunning(executable)) {
            harness.pass(`the original instance handled the link and is still running`);
        } else {
            harness.fail(`the original instance died while handling the link`);
        }

        // 7. uninstall
        if (options.keepInstalled) {
            harness.section(`left installed for the setup tier`);
            harness.pass(`${executable} stays on the machine`);
            return;
        }

        // Deliberately not quit first: the app running is the ordinary state the pre-uninstall hook exists for.
        await uninstallRunning(harness, installed, executable);
    } finally {
        await hermetic.close();
    }
};
