import { errorMessage } from "@intentic/base/errors";
import { debPath, installTargets, repositorySteps, urlSteps } from "../../../bin/vendor-packages.mjs";
import { type AptDownload, aptFailure, autoRemovable, downloadOf } from "./apt-status.js";
import { JobFailure, type JobContext } from "./jobs.js";

/* WHAT AN INSTALL OR A REMOVAL DOES, step by step, as a job runs it (jobs.ts). An install takes the steps
   `environment install` takes (bin/environment-apps.mjs): the package lists read fresh, then apt-get install with
   --no-install-recommends, the same line the image's step runs (environment/apps/apps.ts appSteps), so what a rebuild
   brings back is what was installed now. It is split in two for the progress bar: the archives fetched first, with
   bytes counted (apt's --print-uris says the total), then installed. A removal is apt-get remove, as `environment
   remove` runs it, then the dependencies that removal alone left unneeded: the ones apt's autoremove would take now
   and would not have taken before, so a dependency some earlier removal orphaned stays where it is. Declaring it in
   the environment, and taking it out, is the caller's, once apt is done. */

/** What an install is of: a package by name, or a .deb file's absolute path. */
export interface InstallTarget {
    // What apt-get install is given: the package or the .deb, and what a maker's own needs beside it.
    readonly targets: readonly string[];
    // Shown while it installs: "Installing GIMP".
    readonly name: string;
}

/** A maker's own package made ready for apt (bin/vendor-packages.mjs): its .deb fetched, or its repository added. Answers
 *  what apt-get install is given. */
export const fetchVendor = async (context: JobContext, packageName: string, name: string): Promise<readonly string[]> => {
    context.move({ phase: "download", detail: `Finding ${name}`, progress: undefined });
    const url = urlSteps(packageName);
    const steps = url.length > 0 ? [...url, `echo "$url"`] : repositorySteps(packageName);
    const ran = await context.command("sh", ["-c", steps.join(" && ")], "/");
    if (ran.code !== 0) {
        throw new JobFailure(`${name}'s maker did not answer with its package (exit ${ran.code}).`, ran.output);
    }
    if (url.length > 0) {
        await context.download(ran.output.trim().split("\n").at(-1) ?? "", debPath(packageName)).catch((error: unknown) => {
            context.check();
            throw new JobFailure(`Downloading ${name} failed: ${errorMessage(error)}`);
        });
    }
    return installTargets(packageName);
};

const failed = (what: string, ran: { readonly code: number; readonly output: string }): JobFailure =>
    new JobFailure(`${what} failed (apt-get exit ${ran.code}): ${aptFailure(ran.output, "apt said nothing more")}`, ran.output);

/** The package lists read fresh, then the download counted and fetched. Answers what was fetched. */
export const fetchPackage = async (context: JobContext, { targets }: InstallTarget): Promise<AptDownload> => {
    context.move({ phase: "download", detail: "Reading the package lists", progress: undefined });
    const updated = await context.apt(["update"]);
    if (updated.code !== 0) {
        throw failed("Reading the package lists", updated);
    }
    const planned = await context.apt(["install", "-y", "-qq", "--no-install-recommends", "--print-uris", ...targets]);
    if (planned.code !== 0) {
        throw failed("Working out what to download", planned);
    }
    const download = downloadOf(planned.output);
    if (download.bytes === 0) {
        return download;
    }
    const total = download.bytes;
    context.move({ phase: "download", detail: undefined, progress: { done: 0, total } });
    const fetched = await context.apt(["install", "-y", "--no-install-recommends", "--download-only", ...targets], (status) => {
        if (status.kind === "download") {
            context.move({ progress: { done: Math.round((total * status.percent) / 100), total } });
        }
    });
    if (fetched.code !== 0) {
        throw failed("Downloading", fetched);
    }
    return download;
};

/** dpkg at work: a cancel waits for it (a package half set up is worse than one to remove after). */
export const installPackage = async (context: JobContext, { targets, name }: InstallTarget): Promise<void> => {
    context.move({ phase: "install", progress: undefined, detail: `Installing ${name}` });
    const installed = await context.hold(() =>
        context.apt(["install", "-y", "--no-install-recommends", ...targets], (status) => {
            if (status.kind === "install" && status.words !== "") {
                context.move({ detail: status.words.slice(0, 120) });
            }
        }),
    );
    if (installed.code !== 0) {
        throw failed(`Installing ${name}`, installed);
    }
};

const unneeded = async (context: Pick<JobContext, "apt">): Promise<ReadonlySet<string>> => {
    const simulated = await context.apt(["-s", "autoremove"]);
    return simulated.code === 0 ? autoRemovable(simulated.output) : new Set();
};

const removeAll = async (context: Pick<JobContext, "apt" | "move" | "hold">, packages: readonly string[], name: string): Promise<void> => {
    const removed = await context.hold(() =>
        context.apt(["remove", "-y", ...packages], (status) => {
            if (status.kind === "install" && status.words !== "") {
                context.move({ detail: status.words.slice(0, 120) });
            }
        }),
    );
    if (removed.code !== 0) {
        throw failed(`Removing ${name}`, removed);
    }
};

/** apt-get remove of these packages and of the dependencies only they needed, which a cancel does not stop. */
export const removePackages = async (context: Pick<JobContext, "apt" | "move" | "hold">, packages: readonly string[], name: string): Promise<void> => {
    if (packages.length === 0) {
        return;
    }
    context.move({ phase: "install", progress: undefined, detail: `Removing ${name}` });
    const before = await unneeded(context);
    await removeAll(context, packages, name);
    const left = [...(await unneeded(context))].filter((package_) => !before.has(package_));
    if (left.length > 0) {
        context.move({ detail: `Removing what only ${name} needed` });
        await removeAll(context, left, name);
    }
};
