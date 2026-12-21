import type { AppFixStarted, AppJob, AppKeyInput, AppOpen, AppOpened } from "@intentic/sandbox-contract/schemas/native-apps";
import { opt } from "../../opt.js";
import { AppRefusal } from "../source.js";
import { removeAppImage } from "./appimage.js";
import { jobFixPrompt, openFixPrompt } from "./fix.js";
import type { HeldApp } from "./installed.js";
import { removePackages } from "./install-work.js";
import type { LinuxAppsCore } from "./linux-system.js";

/* THE PRESSES ON AN INSTALLED APP (2026-12-21): open it (on the sandbox desktop, answering its window, or on the
   owner's screen), remove it, and hand a failure to an agent. A failed open is kept as the app's problem, which the
   dock shows and a Fix press hands on with what the app printed. */

const openOnDesktop = async (core: LinuxAppsCore, held: HeldApp, key: string): Promise<AppOpened> => {
    const opened = await core.system.openOnDesktop(held.entry.argv, {
        name: held.app.name,
        gpu: held.listing?.sandbox?.gpu === true,
        exited: () => core.dock.exited(key, opened.group),
        ownsWindow: (pid) => core.dock.ownsWindow(key, pid),
    });
    core.dock.launched(key, opened.group);
    return { opens: "browsers", ...opt("window", opened.window) };
};

/** Opens an installed app where asked, or on the owner's screen while this sandbox may draw there. */
export const open = async (core: LinuxAppsCore, input: AppOpen): Promise<AppOpened> => {
    const held = await core.dock.held(input.key);
    const where = input.where ?? ((await core.system.drawing()) ? "screen" : "desktop");
    try {
        let opened: AppOpened = { opens: "screen" };
        if (where === "screen") {
            await core.system.openOnScreen(held.entry.id);
        } else {
            opened = await openOnDesktop(core, held, input.key);
        }
        core.dock.problems.delete(input.key);
        return opened;
    } catch (error) {
        if (error instanceof AppRefusal && error.kind === "failed") {
            core.dock.problems.set(input.key, error.message.slice(0, 300));
            core.system.publish();
        }
        throw error;
    }
};

/** Removes an app the owner may remove: its packages, its declaration, its AppImage folder. It is not cancellable. */
export const remove = async (core: LinuxAppsCore, input: AppKeyInput): Promise<AppJob> => {
    const held = await core.dock.held(input.key);
    if (!held.app.removable) {
        throw new AppRefusal("refused", `${held.app.name} came with this sandbox's image: it is not removed from here.`);
    }
    const declared = await core.system.declarations.declared();
    const named = [held.owner, held.listing?.packages.debian].filter((name) => name !== undefined);
    const packages = [...(await core.system.packages(named)).keys()];
    return core.jobs.start({
        op: "remove",
        name: held.app.name,
        mark: held.app.mark,
        listing: held.listing?.id,
        key: held.app.key,
        cancellable: false,
        work: async (context) => {
            await removePackages(context, packages, held.app.name);
            for (const name of named.filter((each) => declared.has(each))) {
                context.move({ detail: "Taking it out of this sandbox's environment" });
                await core.system.declarations.undeclare(name);
            }
            if (held.appImage !== undefined) {
                await removeAppImage(core.system.appImages, held.appImage);
            }
            core.dock.problems.delete(held.app.key);
            return { key: held.app.key };
        },
    });
};

/** An agent started on a failed install or removal, with the job's log. */
export const fixJob = async (core: LinuxAppsCore, id: string): Promise<AppFixStarted> => {
    const job = core.jobs.get(id);
    if (job === undefined) {
        throw new AppRefusal("unknown", "That install is no longer kept here: install it again to see why it fails.");
    }
    const installing = job.op === "install";
    if (job.phase !== "failed") {
        throw new AppRefusal("refused", `${job.name}'s ${installing ? "install" : "removal"} did not fail.`);
    }
    const name = core.catalog.find((entry) => entry.id === job.listing)?.packages.debian;
    const fromFile = installing ? "installed from a file the owner uploaded" : `the app ${job.key ?? job.name}`;
    const what = name === undefined ? `It was ${fromFile}.` : `It is the Debian package ${name}, installed the way \`environment install ${name}\` installs it.`;
    const prompt = jobFixPrompt(job, what, core.jobs.logOf(job.id) ?? "");
    return { conversation: await core.system.startAgent(prompt, `Fix the ${job.name} ${job.op}`.slice(0, 80)) };
};

/** An agent started on an app whose last open failed, with what it printed. */
export const fixOpen = async (core: LinuxAppsCore, key: string): Promise<AppFixStarted> => {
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
    return { conversation: await core.system.startAgent(openFixPrompt({ name: held.app.name, problem }, what, log), `Fix ${held.app.name}`.slice(0, 80)) };
};
