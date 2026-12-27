import { join, relative } from "node:path";
import type { AppJob } from "@intentic/sandbox-contract/schemas/native-apps";
import { SANDBOX_PLACE } from "@intentic/sandbox-contract/schemas/native-apps";
import { z } from "zod";
import { vendorBuildsFor, vendorOf } from "../../../../bin/vendor-packages.mjs";
import { APPIMAGE_PLACES } from "../../../native-apps/debian/appimage.js";
import type { HeldApp } from "../../../native-apps/debian/installed.js";
import type { LinuxApps } from "../../../native-apps/debian/linux-apps.js";
import { debianArchitecture } from "../../../native-apps/debian/repack.js";
import { knownProgram } from "../../../native-apps/debian/system.js";
import { opt } from "../../../opt.js";
import type { PackedTree, Placing } from "../../kind.js";

/* HOW ONE LINUX APP'S PROGRAM GETS HERE, each through the Apps view's own source, so it is listed, opened, updated and
 * removed as one installed by hand:
 * - a package Debian has, or one its maker publishes at a known place (Discord, Slack), goes by its name however it got
 *   onto the other sandbox: nothing of it travels, it is the current one, and this sandbox's environment keeps it;
 * - any other package goes as the .deb it was installed from, made again there (repack.ts) where that was not kept;
 * - an AppImage, or a folder under /opt, goes as that folder and its entry;
 * - anything else has to be here already.
 * What came as a file is kept here as any app installed from one is (native-apps/debian/kept-installs.ts). */

const packageName = z.string().regex(/^[a-z0-9][a-z0-9+.-]+$/u);
const processor = z.string().max(20);
const version = z.string().max(200);

export const LinuxProgramSchema = z.discriminatedUnion("how", [
    z.object({ how: z.literal("package"), name: packageName, version: version.optional() }),
    z.object({ how: z.literal("deb"), name: packageName, version, architecture: processor }),
    z.object({
        how: z.literal("folder"),
        // One folder of its own, never a place other things live in.
        folder: z.string().regex(/^\/opt\/(?:intentic-appimages\/)?(?!intentic)[A-Za-z0-9][A-Za-z0-9 ._+-]*$/u),
        entry: z.string().max(100_000),
        architecture: processor,
    }),
    z.object({ how: z.literal("here") }),
]);
export type LinuxProgram = z.infer<typeof LinuxProgramSchema>;

// The tree a program travels in. A .deb by its name, which is how the source knows what it is handed.
const TREES = { deb: "program.deb", folder: "program" } as const;

const OPT_FOLDER = /^\/opt\/[^/]+/u;

/** The program of an installed app, as it would travel. */
export const linuxProgramOf = (held: HeldApp, entry: string, declared: ReadonlySet<string>): LinuxProgram => {
    const { owner, listing, app } = held;
    if (owner !== undefined) {
        // The catalog names a package only when Debian has it, and the environment declares only what a name installs.
        const maker = vendorOf(owner) !== undefined && vendorBuildsFor(owner, debianArchitecture());
        const named = maker || listing?.packages.debian === owner || declared.has(owner);
        return named
            ? { how: "package", name: owner, ...opt("version", app.version) }
            : { how: "deb", name: owner, version: app.version ?? "", architecture: debianArchitecture() };
    }
    const folder = held.appImage ?? OPT_FOLDER.exec(knownProgram(held.entry.argv) ?? "")?.[0];
    const program = LinuxProgramSchema.safeParse({ how: "folder", folder, entry, architecture: debianArchitecture() });
    return program.success ? program.data : { how: "here" };
};

/** Writes an installed package to a file as a .deb (native-apps/debian/repack.ts). */
export type Repack = (name: string, file: string, scratch: string, signal: AbortSignal) => Promise<void>;

/** The tree the program travels in, made in `scratch` where it has to be made. */
export const packLinuxProgram = async (
    program: LinuxProgram,
    {
        linux,
        repack,
        scratch,
        signal,
    }: { readonly linux: LinuxInstaller; readonly repack: Repack; readonly scratch: string; readonly signal: AbortSignal },
): Promise<readonly PackedTree[]> => {
    if (program.how === "deb") {
        const kept = await linux.keptDeb(program.name, program.version);
        const file = kept ?? join(scratch, TREES.deb);
        if (kept === undefined) {
            await repack(program.name, file, scratch, signal);
        }
        // Installed from the workspace, as a file the owner puts there is.
        return [{ name: TREES.deb, from: file, onto: "workspace" }];
    }
    return program.how === "folder" ? [{ name: TREES.folder, from: program.folder, onto: "workspace" }] : [];
};

export type LinuxInstaller = Pick<
    LinuxApps,
    "held" | "keptDeb" | "installNamed" | "installFile" | "installUnpacked" | "follow" | "stop" | "quitPrograms" | "remove" | "cancel"
>;

// In a word or two of its own: which of apt's forty steps it is at says nothing to who is copying an app.
const phaseWords = ({ phase }: AppJob, name: string): string => {
    switch (phase) {
        case "queued":
            return "Waiting for another install to end";
        case "download":
            return `Downloading what ${name} needs`;
        default:
            return `Installing ${name}`;
    }
};

/** Follows an install or a removal to its end, saying how it goes; ended with the copy, it is taken back first. */
export const jobDone = async (
    linux: LinuxInstaller,
    job: AppJob,
    name: string,
    { say, signal }: Pick<Placing, "say" | "signal">,
): Promise<AppJob> => {
    const cancel = (): void => void linux.cancel({ id: job.id, source: job.source }).catch(() => undefined);
    signal.addEventListener("abort", cancel, { once: true });
    try {
        const ended = await linux.follow(job.id, (now) => {
            const { progress } = now;
            say({
                detail: phaseWords(now, name),
                ...(progress === undefined
                    ? {}
                    : {
                          progress: {
                              done: Math.round(progress.done),
                              ...(progress.total === undefined ? {} : { total: Math.round(progress.total) }),
                          },
                      }),
            });
        });
        signal.throwIfAborted();
        if (ended.phase !== "done") {
            throw new Error(ended.error ?? (ended.phase === "cancelled" ? `Someone stopped installing ${name}.` : `${name} could not be installed.`));
        }
        return ended;
    } finally {
        signal.removeEventListener("abort", cancel);
    }
};

const refuseOther = (name: string, architecture: string): void => {
    if (architecture !== debianArchitecture()) {
        throw new Error(`${name} was made for another kind of processor (${architecture}), and this sandbox runs on ${debianArchitecture()}.`);
    }
};

/** Installs the program here and answers its key. */
export const placeLinuxProgram = async (
    linux: LinuxInstaller,
    program: LinuxProgram,
    app: { readonly name: string; readonly entry: string; readonly older: boolean },
    placing: Pick<Placing, "tree" | "say" | "signal"> & { readonly workspaceRoot: string },
): Promise<string | undefined> => {
    const { name } = app;
    const arrived = (tree: string): string => {
        const staged = placing.tree(tree);
        if (staged === undefined) {
            throw new Error(`${name} did not arrive whole. Copy it again.`);
        }
        return staged;
    };
    const started = async (): Promise<AppJob> => {
        switch (program.how) {
            case "package":
                return linux.installNamed(program.name, name, app.older ? true : undefined);
            case "deb":
                refuseOther(name, program.architecture);
                return await linux.installFile({ place: SANDBOX_PLACE, path: relative(placing.workspaceRoot, arrived(TREES.deb)) });
            case "folder":
                refuseOther(name, program.architecture);
                return linux.installUnpacked({
                    name,
                    from: arrived(TREES.folder),
                    folder: program.folder,
                    entry: { file: join(APPIMAGE_PLACES.entries, `${app.entry}.desktop`), text: program.entry },
                });
            case "here":
                throw new Error(
                    `${name} is not installed here, and nothing says where it came from. Install it here first, then copy it again for its settings.`,
                );
        }
    };
    placing.say({ detail: `Installing ${name}` });
    return (await jobDone(linux, await started(), name, placing)).key;
};
