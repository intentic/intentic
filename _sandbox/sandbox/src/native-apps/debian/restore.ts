import { errorMessage } from "@intentic/base/errors";
import { pathExists } from "@intentic/base/fs";
import { installAppImage, unpackKept } from "./appimage.js";
import { fetchPackage, installPackage, removePackages } from "./install-work.js";
import type { JobContext } from "./jobs.js";
import type { KeptInstall } from "./kept-installs.js";
import type { LinuxAppsCore } from "./linux-system.js";

/* APPS INSTALLED FROM A FILE, PUT BACK (2026-12-27). A container that replaced another holds what its image and its
 * environment install, and none of these: each is installed again from the file kept of it (kept-installs.ts), as a job in
 * the same line as any other install, so the dock shows it coming until it is there. */

type Kept = readonly [id: string, install: KeptInstall];

// How a kept app stands in this container.
type Standing =
    // Put here, or still to come: this container was made without it.
    | "here"
    | "missing"
    // In the image by itself, so its file is not needed any more.
    | "image"
    // Taken out by hand, past the Apps view: it is not wanted back.
    | "removed";

const deb = async (core: LinuxAppsCore, packageName: string, version: string): Promise<"none" | "older" | "whole"> => {
    const standing = (await core.system.packages([packageName])).get(packageName);
    return standing === undefined ? "none" : (await core.system.newer(version, standing.version)) ? "older" : "whole";
};

const standingOf = async (core: LinuxAppsCore, { how, entry }: KeptInstall, placed: boolean): Promise<Standing> => {
    const entryThere = entry !== undefined && (await pathExists(entry));
    if (how.kind === "deb") {
        const found = await deb(core, how.package, how.version);
        if (found === "whole") {
            return placed ? "here" : "image";
        }
        // Its files are there and dpkg does not know it: an update applied to the running sandbox put another list in place.
        return placed && found === "none" && !entryThere ? "removed" : "missing";
    }
    const there = entryThere && (how.kind === "appimage" || (await pathExists(how.folder)));
    return there ? "here" : placed ? "removed" : "missing";
};

const putBack = async (core: LinuxAppsCore, context: JobContext, [id, { name, how, entry }]: Kept): Promise<void> => {
    const file = core.system.kept.fileOf(id, how);
    if (how.kind === "deb") {
        const install = { targets: [file], name };
        await fetchPackage(context, install);
        await installPackage(context, install);
    } else if (how.kind === "appimage") {
        await installAppImage(context, core.system.appImages, file);
    } else {
        context.move({ phase: "install", detail: `Installing ${name}` });
        await context.hold(() => unpackKept(context, file, { folder: how.folder, entry: { file: entry ?? "", text: how.text } }));
    }
    await core.system.kept.place(id);
};

const start = (core: LinuxAppsCore, kept: Kept): string => {
    const [, install] = kept;
    const { name, mark, listing, key, how } = install;
    let made = false;
    return core.jobs.start({
        op: "install",
        name,
        mark,
        listing,
        key,
        work: async (context) => {
            made = how.kind === "deb" && !(await core.system.packages([how.package])).has(how.package);
            await putBack(core, context, kept);
            return { key };
        },
        // Stopped by a person: not in this container, and still kept for the next one.
        undo: async (context) => {
            if (made && how.kind === "deb") {
                await removePackages(context, [...(await core.system.packages([how.package])).keys()], name);
            }
        },
    }).id;
};

/** Starts installing every kept app this container lacks, or those of them in `only`; answers each one's job. */
const restoreKept = async (core: LinuxAppsCore, say: (problem: string) => void, only?: ReadonlySet<string>): Promise<ReadonlyMap<string, string>> => {
    const { kept, arch } = core.system;
    const [installs, placed] = await Promise.all([kept.list(), kept.placedHere()]);
    const jobs = new Map<string, string>();
    const over: string[] = [];
    for (const [id, install] of [...installs].filter(([each]) => only?.has(each) !== false)) {
        if (install.arch !== arch) {
            say(`${install.name} was made for ${install.arch}, and this sandbox runs on ${arch}`);
            continue;
        }
        try {
            const standing = await standingOf(core, install, placed.has(id));
            if (standing === "missing") {
                jobs.set(id, start(core, [id, install]));
            } else if (standing !== "here") {
                over.push(id);
            }
        } catch (error) {
            say(`${install.name}: ${errorMessage(error)}`);
        }
    }
    await kept.forget(over);
    return jobs;
};

// A sandbox that updates at night can be up before its network is.
const AGAIN_AFTER_MS = [60_000, 5 * 60_000, 30 * 60_000];

export interface RestoreInput {
    readonly say: (problem: string) => void;
    readonly wait: (ms: number) => Promise<void>;
}

/** Puts the kept apps back, and tries what failed a few times more. */
export const keepRestoring = async (core: LinuxAppsCore, { say, wait }: RestoreInput): Promise<void> => {
    let only: ReadonlySet<string> | undefined;
    for (const ms of [...AGAIN_AFTER_MS, undefined]) {
        const started = await restoreKept(core, say, only);
        const ended = await Promise.all([...started].map(async ([id, job]) => ({ id, job: await core.jobs.follow(job, () => undefined) })));
        const failed = ended.filter(({ job }) => job.phase === "failed");
        for (const { job } of failed) {
            say(`${job.name}: ${job.error ?? "its install failed"}`);
        }
        if (failed.length === 0 || ms === undefined) {
            return;
        }
        only = new Set(failed.map(({ id }) => id));
        await wait(ms);
    }
};
