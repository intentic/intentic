import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { RecipeData } from "@intentic/sandbox-contract/schemas/app-recipe";
import type { CopyNext } from "@intentic/sandbox-contract/schemas/sandbox-copies";
import { z } from "zod";
import { APPIMAGE_PLACES, removeUnpacked } from "../../../native-apps/debian/appimage.js";
import type { HeldApp } from "../../../native-apps/debian/installed.js";
import { knownProgram } from "../../../native-apps/debian/system.js";
import { opt } from "../../../opt.js";
import type { ListedItem, Placed, Placing } from "../../kind.js";
import type { Kept } from "../kept.js";
import { appFolders, type AppNames } from "./app-folders.js";
import { type AppFamily, UNTOLD } from "./family.js";
import {
    HomePieceSchema,
    type HomePiece,
    type HomePlaces,
    homeBase,
    packPieces,
    pathsOf,
    PiecesBeforeSchema,
    piecesBefore,
    piecesOf,
    placePieces,
    rootsOf,
    standingIn,
    unplacePieces,
} from "./home-pieces.js";
import { keyringLocked } from "./keyring.js";
import {
    jobDone,
    type LinuxInstaller,
    linuxProgramOf,
    LinuxProgramSchema,
    packLinuxProgram,
    placeLinuxProgram,
    type Repack,
} from "./linux-program.js";
import { refuseUnasked } from "./parts.js";
import { inUse, measured, programsIn } from "./travelling.js";

/* THE SANDBOX'S LINUX APPS, each with its part of the home. What it needs to be there first is its program (linux-program.ts);
 * its settings, data and sign-ins are then moved in while it is closed, so its first start here is its next one, not its
 * first. */

export interface LinuxAppsDeps {
    readonly places: HomePlaces;
    readonly workspaceRoot: string;
    readonly linux: LinuxInstaller;
    // The packages this sandbox's environment installs by name.
    readonly declared: () => Promise<ReadonlySet<string>>;
    // The steps somebody wrote for it in the environment, which install it at every rebuild, and what adds and takes out
    // such steps here: approved, or for the owner to answer. `keep` says why it could not.
    readonly steps: {
        readonly of: (names: readonly string[]) => Promise<AppSteps | undefined>;
        readonly keep: (steps: AppSteps, approved: boolean) => Promise<string | undefined>;
        readonly drop: (name: string) => Promise<void>;
    };
    // Makes an installed package into its .deb again, and whether one version of a package is newer than another.
    readonly repack: Repack;
    readonly newer: (one: string, other: string) => Promise<boolean>;
    // Whether a build that goes in live here ends by putting its own list of packages in place of this sandbox's.
    readonly buildDropsPackages: () => Promise<boolean>;
    readonly kept: Kept<LinuxBefore>;
}

const AppStepsSchema = z.object({ name: z.string().min(1).max(64), steps: z.string().min(1).max(50_000) });
export type AppSteps = z.infer<typeof AppStepsSchema>;

const DocumentSchema = z.object({
    name: z.string().min(1).max(200),
    // Its desktop entry's id, which its key is made of.
    entry: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9._+ -]{0,200}$/u),
    listing: z.string().optional(),
    program: LinuxProgramSchema,
    steps: AppStepsSchema.optional(),
    pieces: z.array(HomePieceSchema).max(100),
    // Folders of the home that are this app's altogether.
    whole: z.array(z.string()).default([]),
    // What is left for the person: it holds sign-ins that did not come, or that work on one machine alone.
    signIn: z.object({ note: z.string().max(300).optional() }).optional(),
});
type LinuxDocument = z.infer<typeof DocumentSchema>;

export const LinuxBeforeSchema = z.object({
    // Its key, when it was installed here already.
    key: z.string().optional(),
    pieces: PiecesBeforeSchema,
    // Whether the environment already had steps under the name the copy brings.
    steps: z.boolean(),
});
export type LinuxBefore = z.infer<typeof LinuxBeforeSchema>;

// Programs the image brings for itself, which happen to come with a launcher entry.
const IMAGE_TOOLS = /^(python3?|vim|gvim|openbox|xfreerdp|freerdp|wine|winetricks|debian-|lstopo|display-im)/u;

const idOf = (held: HeldApp): string => `app:${held.listing?.id ?? held.entry.id}`;

const namesOf = (held: HeldApp): AppNames => {
    const program = knownProgram(held.entry.argv);
    return {
        listing: held.listing?.id,
        name: held.app.name,
        entry: held.entry.id,
        package: held.owner,
        program: program === undefined ? undefined : basename(program),
    };
};

interface Found {
    readonly held: HeldApp;
    // What its recipe says of its settings and its sign-in.
    readonly known: RecipeData | undefined;
    readonly pieces: readonly HomePiece[];
    readonly whole: readonly string[];
}

const signsIn = ({ known, pieces }: Found): boolean => known?.signIn !== "none" && pieces.length > 0;
// Why its sign-in belongs to one computer, where it does.
const onePlaceOf = ({ known }: Found): string | undefined => (typeof known?.signIn === "object" ? known.signIn.onePlace : undefined);
// What the app downloads again by itself.
const fetchedOf = ({ known }: Found): RegExp | undefined => (known?.fetched === undefined ? undefined : new RegExp(known.fetched, "u"));

const GONE = "This app is no longer installed there.";

export const linuxApps = (deps: LinuxAppsDeps): AppFamily => {
    const { places, linux } = deps;

    const found = async (): Promise<Map<string, Found>> => {
        const [held, standing] = await Promise.all([linux.held(), standingIn(places)]);
        const apps = held.map((app): readonly [string, Found] => {
            const known = app.listing?.sandbox?.data;
            const folders = appFolders(namesOf(app), known, standing);
            return [
                idOf(app),
                {
                    held: app,
                    known,
                    pieces: piecesOf(folders, standing),
                    whole: folders.filter(({ names }) => names === "all").map(({ home }) => home),
                },
            ];
        });
        const byId = new Map<string, Found>();
        for (const [id, app] of apps) {
            const worth = app.held.app.removable || app.held.listing !== undefined || app.pieces.length > 0;
            // Of two entries that open one app, the first.
            if (worth && !IMAGE_TOOLS.test(app.held.entry.id) && !byId.has(id)) {
                byId.set(id, app);
            }
        }
        return byId;
    };

    // Whether its sign-in is locked with a key only the other machine's keyring has.
    const locked = async ({ pieces }: Found): Promise<boolean> => {
        const dirs = await Promise.all(pieces.map(async ({ home, name }) => join(await homeBase(places, home), name)));
        return await keyringLocked(places.home, dirs);
    };

    const again = async (app: Found): Promise<boolean> =>
        signsIn(app) && (onePlaceOf(app) !== undefined || app.known?.signIn === "again" || (await locked(app)));

    const stepsFor = async ({ owner, listing, entry }: HeldApp): Promise<AppSteps | undefined> =>
        await deps.steps.of([owner, listing?.id, entry.id].filter((name) => name !== undefined));

    const listed = async (
        id: string,
        app: Found,
        declared: ReadonlySet<string>,
        fingerprint: (...parts: string[]) => string,
    ): Promise<ListedItem> => {
        const { held, pieces } = app;
        const { how } = linuxProgramOf(held, "", declared);
        const built = how === "here" && (await stepsFor(held)) !== undefined;
        return {
            id,
            label: held.app.name,
            mark: held.app.mark,
            credentials: signsIn(app),
            ...((await again(app)) ? { signInAgain: true } : {}),
            // Nothing of it to weigh: it is installed, and that is all there is to it.
            ...(pieces.length === 0 ? { fingerprint: fingerprint(id), ...(how === "package" ? { bytes: 0 } : {}) } : {}),
            // One that has to be here already would only fail for most.
            ...(built ? { buildSteps: true } : how === "here" ? { recommended: false } : {}),
        };
    };

    const wanted = async (id: string): Promise<Found> => {
        const app = (await found()).get(id);
        if (app === undefined) {
            throw new Error(GONE);
        }
        return app;
    };

    const documentOf = async (app: Found, credentials: boolean): Promise<LinuxDocument> => {
        const { held, pieces, whole } = app;
        const secret = signsIn(app);
        const alone = secret ? onePlaceOf(app) : undefined;
        const stays = secret && (!credentials || alone !== undefined);
        const program = linuxProgramOf(held, await readFile(held.file, "utf8"), await deps.declared());
        // Only where nothing else brings it: what goes by its name or as its file is installed here, and stays.
        const steps = program.how === "here" ? await stepsFor(held) : undefined;
        const signIn = stays || (await again(app));
        return DocumentSchema.parse({
            name: held.app.name,
            entry: held.entry.id,
            ...opt("listing", held.listing?.id),
            program,
            ...opt("steps", steps),
            pieces: stays ? [] : [...pieces],
            whole: stays ? [] : [...whole],
            ...(signIn ? { signIn: opt("note", alone) } : {}),
        } satisfies LinuxDocument);
    };

    const here = async (id: string): Promise<HeldApp | undefined> => (await linux.held()).find((held) => idOf(held) === id);

    // Asked first, as its close button asks, so what it has unsaved is saved; ended when it does not.
    const closed = async (held: HeldApp | undefined, name: string, pieces: readonly HomePiece[], { say }: Pick<Placing, "say">): Promise<void> => {
        const paths = await pathsOf(places, pieces);
        if (held?.app.running === true) {
            const { key } = held.app;
            say({ detail: `Closing ${name}` });
            if ((await linux.stop({ key })).running) {
                await linux.stop({ key, force: true });
            }
        }
        // What has its settings open is the app as well, and not always the program its entry starts: Discord's starts one
        // it keeps among its settings.
        const programs = await programsIn(paths);
        if (programs.length > 0) {
            say({ detail: `Closing ${name}` });
            if ((await linux.quitPrograms(programs)).running) {
                await linux.quitPrograms(programs, true);
            }
        }
        if (await inUse(paths)) {
            throw new Error(`${name} is still open here. Close it, then copy it again.`);
        }
    };

    // Here already, unless the other sandbox has a newer one: settings a newer app wrote can be more than an older one reads.
    const installed = async (placing: Placing, { program, name, entry }: LinuxDocument): Promise<string | undefined> => {
        const standing = await here(placing.id);
        const theirs = program.how === "deb" || program.how === "package" ? program.version : undefined;
        const older = theirs !== undefined && standing?.app.version !== undefined && (await deps.newer(theirs, standing.app.version));
        return standing !== undefined && !older
            ? standing.app.key
            : await placeLinuxProgram(linux, program, { name, entry, older }, { ...placing, workspaceRoot: deps.workspaceRoot });
    };

    const takenOut = async (key: string, name: string): Promise<void> => {
        const held = (await linux.held()).find(({ app }) => app.key === key);
        if (held?.app.removable === true) {
            await jobDone(linux, await linux.remove({ key }), name, UNTOLD);
        } else if (held !== undefined && held.owner === undefined) {
            const program = linuxProgramOf(held, "", new Set());
            if (program.how === "folder" && held.file.startsWith(`${APPIMAGE_PLACES.entries}/`)) {
                await removeUnpacked({ folder: program.folder, entry: { file: held.file } });
            }
        }
    };

    // Nothing installs it but the steps that came with it, which run at the next build of this sandbox.
    const comesWithBuild = ({ program, steps }: LinuxDocument, was: LinuxBefore): boolean =>
        program.how === "here" && steps !== undefined && was.key === undefined;

    const nextOf = ({ signIn, name }: LinuxDocument, comes: boolean, approved: boolean): CopyNext | undefined => {
        if (comes) {
            const when = approved
                ? "comes with the next rebuild of this sandbox"
                : "comes with a rebuild, once its build steps are approved in Environment";
            return {
                kind: "rebuild",
                note: `Its settings are here. ${name} itself ${when}${signIn === undefined ? "" : ", and is signed in then"}.`.slice(0, 300),
            };
        }
        return signIn === undefined ? undefined : { kind: "sign-in", ...opt("note", signIn.note) };
    };

    return {
        owns: () => true,
        list: async ({ fingerprint }) => {
            const [apps, declared] = await Promise.all([found(), deps.declared()]);
            return await Promise.all([...apps].map(async ([id, app]) => await listed(id, app, declared, fingerprint)));
        },
        measure: async (id, { fingerprint }) => {
            const app = await wanted(id);
            const travels = onePlaceOf(app) === undefined ? app.pieces : [];
            const state = await measured(await rootsOf(places, travels, fetchedOf(app)), fingerprint, id);
            const program = linuxProgramOf(app.held, "", await deps.declared());
            // A package made again is a little under half of what it is unpacked: Discord's is, and an Electron app's.
            const kept = program.how === "deb" ? await linux.keptDeb(program.name, program.version) : undefined;
            const carried =
                program.how !== "deb" ? 0 : kept === undefined ? Math.round((app.held.app.sizeBytes ?? 0) * 0.45) : (await stat(kept)).size;
            return {
                fingerprint: state.fingerprint,
                bytes: state.bytes + carried,
                ...opt("changedAt", state.changedAt === 0 ? undefined : state.changedAt),
            };
        },
        pack: async (id, { credentials, scratch, signal }) => {
            const app = await wanted(id);
            const document = await documentOf(app, credentials);
            const program = await packLinuxProgram(document.program, { linux, repack: deps.repack, scratch, signal });
            const state = await packPieces(places, document.pieces, { scratch, fetched: fetchedOf(app), signal });
            return { document, trees: [...program, ...state] };
        },
        // The end of a live build puts dpkg's list of the build in place of this sandbox's, and an app installed by then is
        // no longer on it. A folder is on no list.
        after: async (document) => {
            // One that does not read is refused by `place`, in words.
            const { data } = DocumentSchema.safeParse(document);
            const onDpkgsList = data?.program.how === "package" || data?.program.how === "deb";
            return onDpkgsList && (await deps.buildDropsPackages()) ? ["environment"] : [];
        },
        place: async (placing): Promise<Placed> => {
            const document = DocumentSchema.parse(placing.document);
            const { name, pieces, whole } = document;
            const { was, undo } = await deps.kept.before(placing, async () => {
                const [held, before, steps] = await Promise.all([
                    here(placing.id),
                    piecesBefore(places, pieces, whole),
                    document.steps === undefined ? undefined : deps.steps.of([document.steps.name]),
                ]);
                return { ...opt("key", held?.app.key), pieces: before, steps: steps !== undefined };
            });
            // Settings left behind by an app that was taken out are nobody's now, and kept for the undo all the same.
            refuseUnasked(name, was.key !== undefined, placing.replaces);
            const comes = comesWithBuild(document, was) && (await here(placing.id)) === undefined;
            const approved = placing.buildSteps === true;
            let key: string | undefined;
            try {
                if (comes) {
                    const refused = document.steps === undefined || was.steps ? undefined : await deps.steps.keep(document.steps, approved);
                    if (refused !== undefined) {
                        throw new Error(`${name} is made by steps in the other sandbox's environment, and they could not be added here: ${refused}`);
                    }
                } else {
                    key = await installed(placing, document);
                }
                placing.signal.throwIfAborted();
                if (pieces.length > 0) {
                    await closed(await here(placing.id), name, was.pieces, placing);
                }
                placing.say({ detail: `Putting ${name}'s settings in place` });
                await placePieces(places, pieces, was.pieces, placing);
            } catch (error) {
                if (comes && !was.steps && document.steps !== undefined) {
                    await deps.steps.drop(document.steps.name);
                }
                const made = was.key === undefined ? await here(placing.id) : undefined;
                if (made !== undefined) {
                    await takenOut(made.app.key, name);
                }
                throw error;
            }
            const made = {
                ...opt("key", was.key === undefined ? key : undefined),
                ...opt("steps", comes && !was.steps ? document.steps?.name : undefined),
            };
            return { undo: { ...undo, name, ...made }, ...opt("next", nextOf(document, comes, approved || was.steps)), ...opt("app", key) };
        },
        undo: async (id, payload) => {
            const { name, key, steps, kept } = UndoSchema.parse(payload);
            const was = await deps.kept.open(id, payload);
            await closed(await here(id), name, was.pieces, UNTOLD);
            await unplacePieces(places, was.pieces, dirname(kept));
            if (steps !== undefined) {
                await deps.steps.drop(steps);
            }
            if (key !== undefined) {
                await takenOut(key, name);
            }
        },
    };
};

const UndoSchema = z.object({ name: z.string(), kept: z.string(), key: z.string().optional(), steps: z.string().optional() });
