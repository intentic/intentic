import { copyFile, rm } from "node:fs/promises";
import { basename, extname } from "node:path";
import type { AppInstall, AppInstallFile, AppJob, AppMark } from "@intentic/sandbox-contract/schemas/native-apps";
import { SANDBOX_PLACE } from "@intentic/sandbox-contract/schemas/native-apps";
import { errorMessage } from "@intentic/base/errors";
import { debPath, vendorBuildsFor, vendorOf } from "../../../bin/vendor-packages.mjs";
import { opt } from "../../opt.js";
import { AppRefusal } from "../source.js";
import { installAppImage, packFolder, putUnpacked, removeAppImage, removeUnpacked } from "./appimage.js";
import { type CatalogApp, checkOf, packageHere } from "./linux-catalog.js";
import { archProblem, GPU_NOTE } from "./fits.js";
import type { HeldApp } from "./installed.js";
import { fetchPackage, fetchVendor, installPackage, removePackages } from "./install-work.js";
import { type JobContext, SOURCE } from "./jobs.js";
import type { KeptHow } from "./kept-installs.js";
import type { LinuxAppsCore } from "./linux-system.js";

/* THE INSTALL PRESSES (2026-12-21): a catalog listing by its Debian package or its maker's own, or a .deb or an AppImage the owner put
   in the workspace. Every one of them stays through an update of the sandbox: a package installed by name is declared in
   the environment once apt is done, as `environment install` declares one, and of one from a file the file is kept
   (kept-installs.ts). A .deb of a package Debian or its maker has is declared too: its name says where to get it again. */

const KEPT = "Kept with this sandbox: an update brings it back";
const NO_MARK: AppMark = { color: "#4F6D7A" };

interface FromFile {
    readonly id: string;
    readonly name: string;
    readonly how: KeptHow;
    readonly mark: AppMark;
    readonly listing?: string | undefined;
    // The app it made, where that has a window.
    readonly entry: { readonly id: string; readonly file: string } | undefined;
    readonly write: (file: string) => Promise<void>;
}

// Keeps what an app was installed from, and answers what its job says of that. The app works either way, so a file that
// could not be kept is no failure of its install.
const keepFile = async (core: LinuxAppsCore, context: JobContext, { id, name, how, mark, listing, entry, write }: FromFile): Promise<string> => {
    context.move({ phase: "install", progress: undefined, detail: `Keeping ${name} for the next update` });
    const app = { name, mark, ...opt("listing", listing), ...(entry === undefined ? {} : { key: `${SOURCE}:${entry.id}`, entry: entry.file }), arch: core.system.arch, how };
    const problem = await context.hold(() =>
        core.system.kept.keep(id, app, write).then(
            () => undefined,
            (error: unknown) => errorMessage(error),
        ),
    );
    context.check();
    return problem === undefined ? KEPT : `Installed, but an update of this sandbox leaves it out: ${problem}`.slice(0, 120);
};

interface AptInstall {
    readonly name: string;
    readonly listing: CatalogApp | undefined;
    readonly packageName: string;
    // The .deb to install it from; absent, it is installed by its name.
    readonly file?: string;
    // Whether its name is enough to install it again: Debian or its maker has it.
    readonly named: boolean;
    // Installed again though it is here, for the version its maker has now.
    readonly update?: true;
}

const keptPackage = async (core: LinuxAppsCore, context: JobContext, fields: AptInstall & { readonly file: string }, made: HeldApp | undefined): Promise<string> => {
    const { packageName, file, listing } = fields;
    const version = (await core.system.packages([packageName])).get(packageName)?.version ?? "";
    return await keepFile(core, context, {
        id: packageName,
        name: made?.app.name ?? fields.name,
        how: { kind: "deb", package: packageName, version },
        mark: made?.app.mark ?? listing?.mark ?? NO_MARK,
        listing: listing?.id,
        entry: made && { id: made.entry.id, file: made.file },
        write: (to) => copyFile(file, to),
    });
};

// Makes an installed package stay through an update, and answers what its job says of that: nothing when its name does.
const keptThrough = async (core: LinuxAppsCore, context: JobContext, fields: AptInstall, made: HeldApp | undefined): Promise<string | undefined> => {
    const { file, packageName } = fields;
    if (fields.named) {
        context.move({ phase: "install", progress: undefined, detail: "Keeping it in this sandbox's environment" });
        const problem = await core.system.declarations.declare(packageName).catch(errorMessage);
        if (problem === undefined) {
            await core.system.kept.forget([packageName]);
            return undefined;
        }
        if (file === undefined) {
            return `Installed, but a rebuild will not bring it back: ${problem}`.slice(0, 120);
        }
    }
    return file === undefined ? undefined : await keptPackage(core, context, { ...fields, file }, made);
};

// An install by name or from a .deb: fetched, installed, and kept for the next container; undone by a cancel that came
// while dpkg was at work, unless the package was here before.
const aptJob = (core: LinuxAppsCore, fields: AptInstall): AppJob => {
    let touched = false;
    let hadIt = false;
    return core.jobs.start({
        op: "install",
        name: fields.name,
        mark: fields.listing?.mark ?? NO_MARK,
        listing: fields.listing?.id,
        work: async (context) => {
            hadIt = (await core.system.packages([fields.packageName])).has(fields.packageName);
            if (!hadIt || fields.file !== undefined || fields.update === true) {
                const vendor = fields.file === undefined && vendorOf(fields.packageName) !== undefined;
                const targets = vendor ? await fetchVendor(context, fields.packageName, fields.name) : [fields.file ?? fields.packageName];
                try {
                    await fetchPackage(context, { targets, name: fields.name });
                    touched = true;
                    await installPackage(context, { targets, name: fields.name });
                } finally {
                    if (vendor) {
                        await rm(debPath(fields.packageName), { force: true });
                    }
                }
            }
            context.check();
            const made = await core.dock.madeBy(fields.listing, fields.packageName);
            const detail = await keptThrough(core, context, fields, made);
            return { key: made?.app.key, detail };
        },
        undo: async (context) => {
            if (touched && !hadIt) {
                await removePackages(context, [fields.packageName], fields.name);
                await core.system.kept.forget([fields.packageName]);
            }
        },
    });
};

const sandboxOnly = (place: string): void => {
    if (place !== SANDBOX_PLACE) {
        throw new AppRefusal("invalid", "Linux apps from this catalog install in this sandbox; a computer's own apps come from the computer.");
    }
};

// The listing's package, Debian's or its maker's, or refused with why it does not install here.
const packageOf = async (core: LinuxAppsCore, input: AppInstall): Promise<{ readonly listing: CatalogApp; readonly name: string }> => {
    sandboxOnly(input.place);
    if (input.build !== "linux") {
        throw new AppRefusal("invalid", "This sandbox installs Linux builds from this source; Windows builds come from the Windows apps source.");
    }
    const listing = core.catalog.find((entry) => entry.id === input.listing) ?? (await core.archive.resolve(input.listing));
    if (listing === undefined) {
        throw new AppRefusal("unknown", `The Linux catalog has no app called "${input.listing}".`);
    }
    const name = packageHere(listing);
    if (name === undefined) {
        throw new AppRefusal("invalid", `${listing.name} has no Debian package to install in this sandbox, from Debian or from its maker.`);
    }
    const wrongArch = archProblem(listing, core.system.arch);
    if (wrongArch !== undefined) {
        throw new AppRefusal("refused", wrongArch);
    }
    if (listing.sandbox?.needs?.includes("gpu") === true && !core.system.gpu()) {
        throw new AppRefusal("refused", GPU_NOTE);
    }
    const check = checkOf(listing);
    if (check?.verdict === "broken") {
        throw new AppRefusal("refused", check.note ?? `${listing.name} does not start in a sandbox.`);
    }
    return { listing, name };
};

/** Installs a listing's package; a second press while it is under way answers the same job. */
export const install = async (core: LinuxAppsCore, input: AppInstall): Promise<AppJob> => {
    const { listing, name } = await packageOf(core, input);
    const under = core.jobs
        .list()
        .find((job) => job.listing === listing.id && job.op === "install" && (job.phase === "queued" || job.phase === "download" || job.phase === "install"));
    return under ?? aptJob(core, { name: listing.name, listing, packageName: name, named: true });
};

const forOtherProcessors = (packageName: string, arch: string): boolean => vendorOf(packageName) !== undefined && !vendorBuildsFor(packageName, arch);

/** Installs a package by its name, Debian's or its maker's, whether or not the catalog lists it, and declares it as an
 *  Install press does. `update` fetches it though it is here. */
export const installNamed = (core: LinuxAppsCore, packageName: string, name: string, update?: true): AppJob => {
    const listing = core.catalog.find((entry) => packageHere(entry) === packageName);
    if (forOtherProcessors(packageName, core.system.arch)) {
        throw new AppRefusal("refused", `${listing?.name ?? name} is built for Intel and AMD processors only, and this sandbox runs on ${core.system.arch}.`);
    }
    return aptJob(core, { name: listing?.name ?? name, listing, packageName, named: true, ...opt("update", update) });
};

/** An app that is a folder of its own rather than a package, as another sandbox had it. */
export interface UnpackedApp {
    readonly name: string;
    // Where it was found here, to copy it from.
    readonly from: string;
    // Where it goes, under /opt, the path its entry starts it by.
    readonly folder: string;
    readonly entry: { readonly file: string; readonly text: string };
}

const madeEntry = async (core: LinuxAppsCore, id: string): Promise<HeldApp | undefined> => (await core.dock.read()).find((held) => held.entry.id === id);

/** Puts an unpacked app where its entry says it is, and the entry where the launchers read it. */
export const installUnpacked = (core: LinuxAppsCore, app: UnpackedApp): AppJob => {
    const id = basename(app.entry.file, ".desktop");
    return core.jobs.start({
        op: "install",
        name: app.name,
        mark: NO_MARK,
        work: async (context) => {
            context.move({ phase: "install", detail: `Installing ${app.name}` });
            await context.hold(() => putUnpacked(context, app));
            context.check();
            const made = await madeEntry(core, id);
            const detail = await keepFile(core, context, {
                id,
                name: app.name,
                how: { kind: "folder", folder: app.folder, text: app.entry.text },
                mark: made?.app.mark ?? NO_MARK,
                listing: made?.listing?.id,
                entry: { id, file: app.entry.file },
                write: (file) => packFolder(context, app.folder, file),
            });
            return { key: `${SOURCE}:${id}`, detail };
        },
        undo: async () => {
            await removeUnpacked(app);
            await core.system.kept.forget([id]);
        },
    });
};

const appImageJob = (core: LinuxAppsCore, file: string): AppJob => {
    let undone: { readonly id: string; readonly folder: string } | undefined;
    return core.jobs.start({
        op: "install",
        name: basename(file),
        mark: NO_MARK,
        work: async (context) => {
            const { id, name, folder, entry, replaced } = await installAppImage(context, core.system.appImages, file);
            undone = replaced ? undefined : { id, folder };
            const made = await madeEntry(core, id);
            const detail = await keepFile(core, context, {
                id,
                name: made?.app.name ?? name,
                how: { kind: "appimage" },
                mark: made?.app.mark ?? NO_MARK,
                listing: made?.listing?.id,
                entry: { id, file: entry },
                write: (to) => copyFile(file, to),
            });
            return { key: `${SOURCE}:${id}`, detail };
        },
        undo: async () => {
            if (undone !== undefined) {
                await removeAppImage(core.system.appImages, undone.folder);
                await core.system.kept.forget([undone.id]);
            }
        },
    });
};

/** Installs a .deb or an AppImage from the workspace. */
export const installFile = async (core: LinuxAppsCore, input: AppInstallFile): Promise<AppJob> => {
    sandboxOnly(input.place);
    const file = await core.system.workspaceFile(input.path);
    if (file === undefined) {
        throw new AppRefusal("unknown", `There is no file at ${input.path} in the workspace.`);
    }
    const type = extname(file).toLowerCase();
    if (type === ".deb") {
        const packageName = await core.system.debField(file, "Package");
        if (packageName === undefined) {
            throw new AppRefusal("invalid", `${input.path} is not a Debian package.`);
        }
        const listing = core.catalog.find((entry) => packageHere(entry) === packageName || entry.sandbox?.desktop?.includes(packageName) === true);
        const named = listing?.packages.debian === packageName || (vendorOf(packageName) !== undefined && !forOtherProcessors(packageName, core.system.arch));
        return aptJob(core, { name: listing?.name ?? packageName, listing, packageName, file, named });
    }
    if (type === ".appimage") {
        return appImageJob(core, file);
    }
    throw new AppRefusal("invalid", "Linux apps install here from a .deb or an .AppImage file.");
};
