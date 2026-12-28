import type { AppFixStarted, AppJob, AppKeyInput, AppOpen, AppOpened, AppStopKey, AppStopped } from "@intentic/sandbox-contract/schemas/native-apps";
import { rm } from "node:fs/promises";
import { errorMessage } from "@intentic/base/errors";
import { vendorFiles, vendorOf } from "../../../bin/vendor-packages.mjs";
import { opt } from "../../opt.js";
import { quit } from "../quit.js";
import { appFailure, AppRefusal, type FixStarter } from "../source.js";
import { removeAppImage, removeUnpacked } from "./appimage.js";
import type { HeldCommand } from "./commands.js";
import { jobFixPrompt, openFixPrompt } from "./fix.js";
import type { HeldApp } from "./installed.js";
import { removePackages } from "./install-work.js";
import { commandOf, packageHere } from "./linux-catalog.js";
import type { LinuxAppsCore } from "./linux-system.js";

/* THE PRESSES ON AN INSTALLED APP (2026-12-21): open it (in a window on the owner's screen, or on the sandbox desktop,
   answering its window), quit it, remove it, and hand a failure to an agent. A failed open is kept as the app's problem,
   which the dock shows and a Fix press hands on with what the app printed.

   WHERE AN APP OPENS (2026-12-22, the owner: showing an app natively "should be the default for every sandbox", "Browser
   might do as a fallback"). On the owner's screen wherever this sandbox may draw there (Intentic OS, and a Windows PC
   running it), unless the press says otherwise; one that will not start there opens on the sandbox desktop in the same
   press, and is remembered as one that does. Why is logged: that fallback hid for weeks that none of them could start
   there (screen-apps.ts, 2026-12-27). One running on the sandbox desktop and asked for on the screen moves there.

   WITH ONE OF ITS COMMANDS (commands.ts, 2026-12-28) it opens where it runs, or would. One that fails says so to whoever
   pressed it and no more: that a private window did not open is nothing wrong with the app, nor a reason for it to open
   anywhere else. */

const openOnDesktop = async (core: LinuxAppsCore, held: HeldApp, key: string, command?: HeldCommand): Promise<AppOpened> => {
    const opened = await core.system.openOnDesktop(commandOf(command?.argv ?? held.entry.argv, held.listing), {
        name: held.app.name,
        isCommand: command !== undefined,
        gpu: held.listing?.sandbox?.needs?.includes("gpu") === true,
        exited: () => core.dock.exited(key, opened.group),
        ownsWindow: (pid) => core.dock.ownsWindow(key, pid),
    });
    core.dock.launched(key, opened.group, "desktop");
    return { opens: "browsers", ...opt("window", opened.window) };
};

// An app that ends in failure this soon after its window should have come never showed one: it is not for this screen.
const SCREEN_TRIAL_MS = 15_000;

const openOnScreen = async (core: LinuxAppsCore, held: HeldApp, key: string, command?: HeldCommand): Promise<AppOpened> => {
    const at = Date.now();
    const { group } = await core.system.openOnScreen(held.entry.id, {
        command: (argv) => commandOf(command?.argv ?? argv, held.listing),
        exited: (ended, failed) => {
            if (failed && command === undefined && Date.now() - at < SCREEN_TRIAL_MS) {
                core.dock.desktopOnly.add(key);
                core.dock.problems.set(key, "It closed as it opened in its own window. Opened again, it shows in a Browsers tab.");
            }
            core.dock.exited(key, ended);
        },
    });
    if (group !== undefined) {
        core.dock.launched(key, group, "screen");
    }
    return { opens: "screen" };
};

const failedToStart = (error: unknown): boolean => error instanceof AppRefusal && error.kind === "failed";

// Whether the app has a window on the sandbox desktop now, which a press then brings up rather than starting it again.
const onDesktop = async (core: LinuxAppsCore, key: string): Promise<boolean> => {
    const pids = new Set(core.dock.pidsOf(key, await core.system.processes()));
    return pids.size > 0 && (await core.system.quit.windows()).some((window) => window.pid !== undefined && pids.has(window.pid));
};

// An app on the sandbox desktop asked for on the owner's screen: most run once per person, so a second copy would hand
// its window to the first and show nothing there. The first is quit, as its close button does it, and one that asks
// something back (unsaved work) or stays is left as it is.
const moveToScreen = async (core: LinuxAppsCore, held: HeldApp, key: string, command?: HeldCommand): Promise<AppOpened> => {
    if (held.app.running && (await onDesktop(core, key))) {
        const { running } = await quit(core.system.quit, (processes) => core.dock.pidsOf(key, processes), false);
        if (running) {
            throw new AppRefusal("refused", `${held.app.name} is open in a tab and didn't close there. Finish what it asks, then open it here.`);
        }
    }
    const opened = await openOnScreen(core, held, key, command);
    core.dock.desktopOnly.delete(key);
    return opened;
};

// The place a press named, or the owner's screen first where this sandbox draws, with the desktop behind it.
const openWhere = async (core: LinuxAppsCore, held: HeldApp, { key, where }: AppOpen, command: HeldCommand | undefined): Promise<AppOpened> => {
    if (where !== undefined) {
        return where === "screen" ? moveToScreen(core, held, key, command) : openOnDesktop(core, held, key, command);
    }
    if (held.app.opens !== "screen" || (held.app.running && (await onDesktop(core, key)))) {
        return openOnDesktop(core, held, key, command);
    }
    if (command !== undefined) {
        return openOnScreen(core, held, key, command);
    }
    try {
        return await openOnScreen(core, held, key);
    } catch (error) {
        if (!failedToStart(error)) {
            throw error;
        }
        core.dock.desktopOnly.add(key);
        core.system.notOnScreen(key, errorMessage(error));
        return openOnDesktop(core, held, key);
    }
};

/** Opens an installed app where asked, or in the best place there is for it now, with one of its commands where asked. */
export const open = async (core: LinuxAppsCore, input: AppOpen): Promise<AppOpened> => {
    const held = await core.dock.held(input.key);
    if (input.command !== undefined) {
        const command = held.commands.find(({ id }) => id === input.command);
        if (command === undefined) {
            throw new AppRefusal("unknown", `${held.app.name} has no such command in this sandbox any more.`);
        }
        return openWhere(core, held, input, command);
    }
    try {
        const opened = await openWhere(core, held, input, undefined);
        core.dock.problems.delete(input.key);
        return opened;
    } catch (error) {
        if (error instanceof AppRefusal && failedToStart(error)) {
            core.dock.problems.set(input.key, error.message.slice(0, 300));
            core.system.publish();
        }
        throw error;
    }
};

/** Quits an installed app: asked as its close button asks, or ended with `force`. */
export const stop = async (core: LinuxAppsCore, input: AppStopKey): Promise<AppStopped> => {
    await core.dock.held(input.key);
    return quit(core.system.quit, (processes) => core.dock.pidsOf(input.key, processes), input.force === true);
};

/** Removes an app the owner may remove: its packages, its declaration, its own folder, and the
 *  file kept to install it from again. Under way, it finishes. */
export const remove = async (core: LinuxAppsCore, input: AppKeyInput): Promise<AppJob> => {
    const held = await core.dock.held(input.key);
    if (!held.app.removable) {
        throw new AppRefusal("refused", `${held.app.name} came with this sandbox's image: it is not removed from here.`);
    }
    const declared = await core.system.declarations.declared();
    const named = [held.owner, held.listing && packageHere(held.listing)].filter((name) => name !== undefined);
    const packages = [...(await core.system.packages(named)).keys()];
    return core.jobs.start({
        op: "remove",
        name: held.app.name,
        mark: held.app.mark,
        listing: held.listing?.id,
        key: held.app.key,
        work: (context) =>
            context.hold(async () => {
                await removePackages(context, packages, held.app.name);
                for (const file of named.flatMap(vendorFiles)) {
                    await rm(file, { force: true });
                }
                for (const name of named.filter((each) => declared.has(each))) {
                    context.move({ detail: "Taking it out of this sandbox's environment" });
                    await core.system.declarations.undeclare(name);
                }
                if (held.appImage !== undefined) {
                    await removeAppImage(core.system.appImages, held.appImage);
                } else if (held.kept?.how.kind === "folder") {
                    await removeUnpacked({ folder: held.kept.how.folder, entry: { file: held.file } });
                }
                await core.system.kept.forget([...named, held.entry.id]);
                core.dock.problems.delete(held.app.key);
                return { key: held.app.key };
            }),
    });
};

/** An agent on a failed install or removal, with the job's log. */
export const fixJob = async (core: LinuxAppsCore, id: string, start: FixStarter): Promise<AppFixStarted> => {
    const job = core.jobs.get(id);
    if (job === undefined) {
        throw new AppRefusal("unknown", "That install is no longer kept here: install it again to see why it fails.");
    }
    const installing = job.op === "install";
    if (job.phase !== "failed") {
        throw new AppRefusal("refused", `${job.name}'s ${installing ? "install" : "removal"} did not fail.`);
    }
    const listing = core.catalog.find((entry) => entry.id === job.listing);
    const name = listing && packageHere(listing);
    const fromFile = installing ? "installed from a file the owner uploaded" : `the app ${job.key ?? job.name}`;
    const what =
        name === undefined
            ? `It was ${fromFile}.`
            : `It is the ${vendorOf(name) === undefined ? "Debian package" : "maker's own package"} ${name}, installed the way \`environment install ${name}\` installs it.`;
    const prompt = jobFixPrompt(job, what, core.jobs.logOf(job.id) ?? "");
    return start(appFailure(`${job.source}/${job.op}/${job.listing ?? job.key ?? job.name}`, `Fix the ${job.name} ${job.op}`, prompt));
};

/** An agent on an app whose last open failed, with what it printed. */
export const fixOpen = async (core: LinuxAppsCore, key: string, start: FixStarter): Promise<AppFixStarted> => {
    const held = await core.dock.held(key);
    const problem = core.dock.problems.get(key);
    if (problem === undefined) {
        throw new AppRefusal("refused", `${held.app.name} opened the last time it was asked to.`);
    }
    const what = [
        `Its desktop entry is ${held.file}, which starts: ${held.entry.argv.join(" ")}`,
        ...(held.owner === undefined ? [] : [`It comes from the Debian package ${held.owner}.`]),
    ].join("\n");
    const log = await core.system.openLog(held.app.name);
    return start(appFailure(`${key}/open`, `Fix ${held.app.name}`, openFixPrompt({ name: held.app.name, problem }, what, log)));
};
