import { rm } from "node:fs/promises";
import { extname } from "node:path";
import type { AppInstall, AppInstallFile, AppJob } from "@intentic/sandbox-contract/schemas/native-apps";
import { SANDBOX_PLACE } from "@intentic/sandbox-contract/schemas/native-apps";
import { errorMessage } from "@intentic/base/errors";
import { debPath, vendorOf } from "../../../bin/vendor-packages.mjs";
import { AppRefusal } from "../source.js";
import { installAppImage } from "./appimage.js";
import { type CatalogApp, packageHere } from "./linux-catalog.js";
import { SANDBOX_CHECKS } from "./checked.js";
import { archProblem, GPU_NOTE } from "./fits.js";
import { fetchPackage, fetchVendor, installPackage, removePackages } from "./install-work.js";
import { type JobContext, SOURCE } from "./jobs.js";
import type { LinuxAppsCore } from "./linux-system.js";

/* THE INSTALL PRESSES (2026-12-21): a catalog listing by its Debian package or its maker's own, or a .deb or an AppImage the owner put
   in the workspace. A package installed by name is declared in the environment once apt is done, as `environment
   install` declares one; one from a file is not, since a rebuild has no file to install it from. */

const FROM_A_FILE = "Installed from a file: a rebuild of this sandbox leaves it out";

interface AptInstall {
    readonly name: string;
    readonly listing: CatalogApp | undefined;
    // What apt-get install is given: the package's name, or the .deb's path.
    readonly target: string;
    readonly packageName: string;
    readonly declare: boolean;
}

// What a job says once installed: undefined when it is declared, else why a rebuild will not bring it back.
const declared = async (core: LinuxAppsCore, fields: AptInstall, context: JobContext): Promise<string | undefined> => {
    if (!fields.declare) {
        return FROM_A_FILE;
    }
    context.move({ phase: "install", progress: undefined, detail: "Keeping it in this sandbox's environment" });
    const problem = await core.system.declarations.declare(fields.packageName).catch(errorMessage);
    return problem === undefined ? undefined : `Installed, but a rebuild will not bring it back: ${problem}`.slice(0, 120);
};

// An install by name or from a .deb: fetched, installed, and (by name) declared; undone by a cancel that came while
// dpkg was at work, unless the package was here before.
const aptJob = (core: LinuxAppsCore, fields: AptInstall): AppJob => {
    let touched = false;
    let hadIt = false;
    return core.jobs.start({
        op: "install",
        name: fields.name,
        mark: fields.listing?.mark ?? { color: "#4F6D7A" },
        listing: fields.listing?.id,
        work: async (context) => {
            hadIt = (await core.system.packages([fields.packageName])).has(fields.packageName);
            if (!hadIt || !fields.declare) {
                const vendor = fields.declare && vendorOf(fields.packageName) !== undefined;
                const targets = vendor ? await fetchVendor(context, fields.packageName, fields.name) : [fields.target];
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
            const detail = await declared(core, fields, context);
            return { key: await core.dock.keyAfter(fields.listing, fields.packageName), detail };
        },
        undo: async (context) => {
            if (touched && !hadIt) {
                await removePackages(context, [fields.packageName], fields.name);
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
const packageOf = (core: LinuxAppsCore, input: AppInstall): { readonly listing: CatalogApp; readonly name: string } => {
    sandboxOnly(input.place);
    if (input.build !== "linux") {
        throw new AppRefusal("invalid", "This sandbox installs Linux builds from this source; Windows builds come from the Windows apps source.");
    }
    const listing = core.catalog.find((entry) => entry.id === input.listing);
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
    if (listing.sandbox?.gpu === true && !core.system.gpu()) {
        throw new AppRefusal("refused", GPU_NOTE);
    }
    const check = SANDBOX_CHECKS[listing.id];
    if (check?.verdict === "blocked") {
        throw new AppRefusal("refused", check.note ?? `${listing.name} does not start in a sandbox.`);
    }
    return { listing, name };
};

/** Installs a listing's package; a second press while it is under way answers the same job. */
export const install = async (core: LinuxAppsCore, input: AppInstall): Promise<AppJob> => {
    const { listing, name } = packageOf(core, input);
    const under = core.jobs
        .list()
        .find((job) => job.listing === listing.id && job.op === "install" && (job.phase === "queued" || job.phase === "download" || job.phase === "install"));
    return under ?? aptJob(core, { name: listing.name, listing, target: name, packageName: name, declare: true });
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
        return aptJob(core, { name: listing?.name ?? packageName, listing, target: file, packageName, declare: false });
    }
    if (type === ".appimage") {
        return core.jobs.start({
            op: "install",
            name: input.path.split("/").at(-1) ?? input.path,
            mark: { color: "#4F6D7A" },
            work: async (context) => {
                const made = await installAppImage(context, core.system.appImages, file);
                return { key: `${SOURCE}:${made.id}`, detail: FROM_A_FILE };
            },
        });
    }
    throw new AppRefusal("invalid", "Linux apps install here from a .deb or an .AppImage file.");
};
