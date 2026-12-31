import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { mapPool } from "@intentic/base/async";
import { errorMessage } from "@intentic/base/errors";
import { FILING_TRIED, type FiledDownload, type Filing, type FilingRule, type FilingTrial, type NewFolder } from "@intentic/sandbox-contract/schemas/filing";
import { type DownloadedFile, type DownloadOrigin, isPcFile } from "@intentic/sandbox-contract/schemas/sends";
import type { Logger } from "pino";
import type { RoleAsk } from "../engines/role-answer.js";
import { opt } from "../opt.js";
import { onRuntimeChange, publishRuntimeChange } from "../seams/runtime-feed.js";
import { RoleModelUnsetError } from "../seams/role-model-unset.js";
import { landedFiles } from "../sends/downloads-list.js";
import {
    arrivalPath,
    arrivalsMoved,
    DOWNLOADS_FOLDER,
    folderOfPath,
    isWorkspaceFolder,
    type LandingFile,
    moveArrival,
    type MovedArrival,
    type PlacedNow,
    type Placer,
    type Placing,
    suggestFor,
} from "../workspace/downloads/landing.js";
import { pictureOf } from "../workspace/downloads/originals.js";
import { conventionOf, planFor } from "./reformat.js";
import { extOf, isProgram } from "./file-kinds.js";
import type { FilingStore, StoredFiling, StoredRule } from "./filing-store.js";
import { askedOf, isPublished, placesIn, type PlaceFolder } from "./folders.js";
import { filingAsk, filingRequest, type JudgedFile, type Verdict } from "./judge.js";
import { openingOf } from "./opening.js";
import { createPcDesk, type PcDesk, type PcFile } from "./pc/pc-desk.js";
import { folderRenamed, learned, ruleFor, ruleKeyOf } from "./rules.js";
import { linesAsk, newFoldersAsk } from "./words.js";

/* DOWNLOADS FILED WHERE THEY BELONG (2026-12-29). A file that arrives is moved once, as it lands: to where the last such file was
   put, else where the model of the job `file-downloads` is sure it goes. Everything short of sure is a suggestion or nothing, a
   file somebody has seen is never moved again but by a person, and any failure here is a file in `downloads/`.

   What only suggests, however sure: a folder whose files are published, one that goes to a repository's remote until its owner
   says so, a file somebody else's message carried, and an answer that came after the file had landed. */

// How long a finished download is held back for its answer: a model that has to load first takes most of it.
const PATIENCE_MS = 12_000;
// And how long the answer may take after that, to be a suggestion.
const ANSWER_MS = 90_000;
const PLACES_MS = 30_000;
const MODEL_MS = 60 * 60_000;
// How many files a try-out asks about at once, where a provider answers: a sandbox's own model takes one.
const TRIED_AT_ONCE = 4;
// Nothing this big goes into a repository by itself: every copy of it carries the file for good.
const REPO_FILE_BYTES = 50 * 1024 * 1024;

export interface FilingModels {
    /** This sandbox's own decision model as it stands, or the one to get. */
    readonly state: () => Promise<Filing["model"]>;
    /** Whether that model is being downloaded now: somebody chose it, so until it is here no other is asked in its place. */
    readonly isComing: () => Promise<boolean>;
    /** Starts it where it is asleep; answers at once. */
    readonly wake: () => void;
    /** The models `decide` asks, in order, or would once filing is on. */
    readonly runsOn: (on: boolean) => Promise<Filing["runsOn"]>;
    /** Asks the job's models, in their order, which folder a file belongs in. */
    readonly decide: (ask: RoleAsk<Verdict | undefined>, signal: AbortSignal) => Promise<Verdict | undefined>;
    /** Whether a model that writes text is there to ask. */
    readonly writes: () => Promise<boolean>;
    readonly write: <T>(ask: RoleAsk<T>) => Promise<T>;
}

export interface FilingDeps {
    readonly root: string;
    readonly store: FilingStore;
    readonly models: FilingModels;
    readonly logger: Pick<Logger, "info" | "warn">;
    readonly patienceMs?: number;
}

export interface FilingService extends Placer {
    readonly state: () => Promise<Filing>;
    readonly set: (change: {
        readonly on?: boolean | undefined;
        readonly reformat?: boolean | undefined;
        readonly dismissed?: boolean | undefined;
    }) => Promise<void>;
    readonly setFolder: (change: {
        readonly path: string;
        readonly line?: string | undefined;
        readonly auto?: boolean | undefined;
    }) => Promise<boolean>;
    readonly forgetRule: (id: string) => Promise<void>;
    /** Where this sandbox has the Downloads of the PC it came with, from now on; nowhere on any other computer (pc/pc-desk.ts). */
    readonly pcAt: PcDesk["at"];
    /** What that PC downloaded and still has there. */
    readonly pcFiles: () => Promise<readonly PcFile[]>;
    /** Moves a file that arrived where somebody said, and learns from it; undefined where there is no such file or folder. */
    readonly file: (path: string, folder: string) => Promise<FiledDownload | undefined>;
    /** Somebody moved or renamed something in the workspace. */
    readonly moved: (from: string, to: string) => Promise<void>;
    /** Judges what is in `downloads/` already and moves none of it. */
    readonly tryOut: () => Promise<void>;
    /** Moves the files whose folder it is sure of; `sees` cuts them to what the caller may write to. */
    readonly fileSuggested: (sees: (folder: string) => boolean) => Promise<number>;
    readonly writeLines: () => Promise<void>;
    readonly suggestFolders: () => Promise<readonly NewFolder[]>;
    /** Makes a folder and moves files into it; undefined where something of that name is no folder. */
    readonly makeFolder: (folder: NewFolder) => Promise<number | undefined>;
}

// A file about to land, or one that landed long ago, which nothing may say the origin of.
type WeighedFile = Omit<LandingFile, "from"> & { readonly from?: DownloadOrigin | undefined };

const wireRule = ({ id, host, ext, folder }: StoredRule): FilingRule => ({ id, host, ext, folder });

const suggestionOnly = ({ folder, suggested = folder, sure }: Placing): Placing => ({ ...opt("suggested", suggested), ...opt("sure", sure) });

// A verdict as what is done with the file: moved where it is sure and nothing asks first.
const placingOf = (verdict: Verdict | undefined, mayMove: boolean): Placing => {
    if (verdict === undefined) {
        return {};
    }
    return verdict.sure && mayMove ? { folder: verdict.folder, sure: true } : { suggested: verdict.folder };
};

const countedBy = (folders: readonly string[]): FilingTrial["filed"] =>
    [...Map.groupBy(folders, (folder) => folder)].map(([folder, held]) => ({ folder, count: held.length })).toSorted((a, b) => b.count - a.count);

export const createFiling = ({ root, store, models, logger, patienceMs = PATIENCE_MS }: FilingDeps): FilingService => {
    const changed = (): void => publishRuntimeChange("downloads");
    let trial: FilingTrial | undefined;

    // The folders as they were read last, for a run of files that lands together.
    let held: { readonly at: number; readonly places: Promise<readonly PlaceFolder[]> } | undefined;
    const places = async (): Promise<readonly PlaceFolder[]> => {
        if (held === undefined || Date.now() - held.at > PLACES_MS) {
            held = { at: Date.now(), places: store.read().then(({ folders }) => placesIn(root, folders)) };
            held.places.catch(() => {
                held = undefined;
            });
        }
        return held.places;
    };
    const change = async (next: (held: StoredFiling) => StoredFiling): Promise<void> => {
        await store.update(next);
        held = undefined;
        changed();
    };

    const judged = (file: JudgedFile, folders: readonly PlaceFolder[], signal: AbortSignal): Promise<Verdict | undefined> =>
        models.decide(filingAsk(filingRequest(file, folders)), signal);

    // Whether a file of that size may go into that folder with nobody asked.
    const mayMoveInto = (asks: PlaceFolder["asks"], isAllowed: boolean, size: number): boolean =>
        asks === undefined || (asks === "backed-up" && isAllowed && size <= REPO_FILE_BYTES);

    // A trial uses the same plan, but stops before encoding or changing a filename.
    const planned = async (file: WeighedFile, place: Placing, verdict: Verdict | undefined): Promise<Placing> => {
        if (place.folder === undefined || place.folder !== verdict?.folder || !verdict.sure || !verdict.changes || file.from?.kind === "contact") {
            return place;
        }
        const { changes } = verdict;
        const picture =
            changes.format || changes.width || changes.strip ? await pictureOf(file.file, extOf(file.name)).catch(() => undefined) : undefined;
        const reformat = planFor(file.name, file.at ?? Date.now(), changes, picture);
        return { ...place, ...opt("reformat", reformat) };
    };

    // Where one file goes: by a rule somebody's own move left, else by the model.
    const placingFor = async (file: WeighedFile, signal: AbortSignal, learnedPlace?: (placement: Placing) => void): Promise<Placing> => {
        if (isProgram(file.name)) {
            return {};
        }
        const said = await store.read();
        const reformat = said.reformat === true && file.from?.kind !== "contact";
        const rule = ruleFor(said.rules, ruleKeyOf(file.from, file.name));
        if (rule !== undefined && (rule.folder === DOWNLOADS_FOLDER || (await isWorkspaceFolder(root, rule.folder)))) {
            const asks = rule.folder === DOWNLOADS_FOLDER ? undefined : (await askedOf(root, [rule.folder])).get(rule.folder);
            const fixed = rule.folder === DOWNLOADS_FOLDER ? {} : placingOf({ folder: rule.folder, sure: true }, mayMoveInto(asks, true, file.size));
            learnedPlace?.(fixed);
            if (!reformat || fixed.folder === undefined || (await models.isComing())) {
                return fixed;
            }
            // A learned destination is final. Only its conventions can be at issue and no document text is needed.
            const known = (await places()).find(({ path }) => path === fixed.folder);
            if (!known || !conventionOf(file.name, known)) {
                return fixed;
            }
            const answer = await judged({ name: file.name, page: file.page, from: file.from, reformat }, [known], signal).catch(() => undefined);
            return planned(file, fixed, answer);
        }
        const folders = await places();
        if (folders.length === 0 || (await models.isComing())) {
            return {};
        }
        const verdict = await judged(
            { name: file.name, from: file.from, page: file.page, reformat, opening: await openingOf(file, { signal }) },
            folders,
            signal,
        );
        const folder = folders.find(({ path }) => path === verdict?.folder);
        // A picture is put with a site's pictures too easily, and there everybody sees it: that is said only when it is sure.
        if (folder === undefined || (folder.asks === "published" && verdict?.sure !== true)) {
            return {};
        }
        const place = placingOf(verdict, mayMoveInto(folder.asks, folder.auto === true, file.size));
        return reformat && (folder.line || folder.holds.length > 0) ? planned(file, place, verdict) : place;
    };

    const learnFrom = async ({ before, after }: MovedArrival): Promise<StoredRule | undefined> => {
        const key = ruleKeyOf(before.from, before.original?.name ?? before.name);
        const to = after.folder ?? DOWNLOADS_FOLDER;
        if (key === undefined || arrivalPath(before) === arrivalPath(after) || to === "" || isPublished(to)) {
            return undefined;
        }
        let rule: StoredRule | undefined;
        await change((current) => {
            const next = learned(current, { key, at: before.at, to, filed: before.filed === true }, randomUUID);
            rule = next.rule;
            return next.held;
        });
        return rule;
    };

    const place = async (file: LandingFile): Promise<PlacedNow> => {
        if (!(await store.read()).on) {
            return {};
        }
        // An optional formatting choice must not hold up an already learned move.
        let fixed: Placing | undefined;
        const answer = placingFor(file, AbortSignal.timeout(patienceMs + ANSWER_MS), (placement) => {
            fixed = placement;
        }).catch((error: unknown): Placing => {
            if (!(error instanceof RoleModelUnsetError)) {
                logger.info({ err: error }, "filing: a file was not judged and stays in downloads/");
            }
            return fixed ?? {};
        });
        const { promise: patience, resolve: spent } = Promise.withResolvers<undefined>();
        const timer = setTimeout(() => spent(undefined), patienceMs);
        const now = await Promise.race([answer, patience]);
        clearTimeout(timer);
        if (now === undefined) {
            return fixed ?? { late: answer.then(suggestionOnly) };
        }
        // Somebody else chose this one's name and what is in it, so it is one to look at, never one of a batch.
        return file.from.kind === "contact" ? opt("suggested", now.folder ?? now.suggested) : now;
    };

    const desk = createPcDesk({ root, logger, place, learn: learnFrom, said: store.read });
    const lookAtPc = (): void => void desk.look().catch(() => undefined);

    // What is in no folder yet, newest first: here, and on the PC this sandbox came with, each by what the list names it.
    interface LooseFile extends Pick<DownloadedFile, "name" | "at" | "suggested" | "sure" | "from" | "size"> {
        readonly path: string;
        readonly file: string;
        readonly page?: string | undefined;
    }
    const loose = async (): Promise<LooseFile[]> => {
        const [here, onPc] = await Promise.all([landedFiles(root), desk.files()]);
        return [
            ...here.files.flatMap(({ path, folder, ...file }): LooseFile[] =>
                path !== undefined && folder === undefined ? [{ ...file, path, file: join(root, path) }] : [],
            ),
            ...onPc.map(({ id, ...file }): LooseFile => ({ ...file, path: id })),
        ].toSorted((a, b) => b.at - a.at);
    };
    const suggest = (path: string, placing: Placing): Promise<void> =>
        isPcFile(path) ? desk.suggest(path, placing) : suggestFor(root, path, placing);
    const moveTo = (path: string, folder: string): Promise<MovedArrival | undefined> =>
        isPcFile(path) ? desk.take(path, folder) : moveArrival(root, path, folder);

    // A try-out started with the press that gets the model waits for its download, which is minutes long.
    const modelHere = async (): Promise<void> => {
        const { promise: come, resolve, reject } = Promise.withResolvers<void>();
        const look = async (): Promise<void> => ((await models.isComing()) ? undefined : resolve());
        const unhear = onRuntimeChange((domains) => {
            if (domains.includes("local-models") || domains.includes("capabilities")) {
                look().catch(reject);
            }
        });
        const timer = setTimeout(resolve, MODEL_MS);
        try {
            await Promise.all([look(), come]);
        } finally {
            clearTimeout(timer);
            unhear();
        }
    };

    const runTrial = async (): Promise<void> => {
        const files = (await loose()).slice(0, FILING_TRIED);
        const placings: Placing[] = [];
        const changes: NonNullable<FilingTrial["changes"]> = [];
        const tell = (state: FilingTrial["state"], error?: string): void => {
            const sure = placings.flatMap((one) => (one.folder === undefined ? [] : [one.folder]));
            const suggested = placings.filter((one) => one.suggested !== undefined).length;
            trial = {
                state,
                of: files.length,
                looked: placings.length,
                filed: countedBy(sure),
                ...opt("changes", changes.length === 0 ? undefined : [...changes]),
                suggested,
                left: placings.length - sure.length - suggested,
                ...opt("error", error),
            };
            changed();
        };
        tell("running");
        try {
            await modelHere();
            const atOnce = (await models.state()).state === "missing" ? TRIED_AT_ONCE : 1;
            // One file nobody answered for stays where it is. Where that is every file so far, there is no model to try.
            let answered = 0;
            const failures: unknown[] = [];
            await mapPool(files, atOnce, async ({ path, file, name, size = 0, from, page, at }) => {
                if (answered === 0 && failures.length >= TRIED_AT_ONCE) {
                    return;
                }
                const placing = await placingFor({ file, name, size, from, page, at }, AbortSignal.timeout(ANSWER_MS)).then(
                    (one) => {
                        answered += isProgram(name) ? 0 : 1;
                        return one;
                    },
                    (error: unknown): Placing => {
                        failures.push(error);
                        return {};
                    },
                );
                if (placing.folder !== undefined && placing.reformat) {
                    const { image, name: after } = placing.reformat;
                    changes.push({ folder: placing.folder, before: name, after, ...opt("width", image?.width), ...opt("strip", image?.strip) });
                }
                placings.push(placing);
                await suggest(path, suggestionOnly(placing));
                tell("running");
            });
            if (answered === 0 && failures.length > 0) {
                throw failures[0];
            }
            tell("done");
        } catch (error) {
            logger.warn({ err: error }, "filing: the try-out stopped");
            tell("failed", errorMessage(error));
        }
    };

    const moveAll = async (moves: readonly { readonly path: string; readonly folder: string }[]): Promise<number> => {
        let count = 0;
        for (const { path, folder } of moves) {
            if ((await moveTo(path, folder)) !== undefined) {
                count += 1;
            }
        }
        return count;
    };

    /** The model and the folders are read now, for a file that is on its way to be weighed the moment it is whole. */
    const readied = async (): Promise<void> => {
        if ((await store.read()).on) {
            models.wake();
            await places();
        }
    };

    const isTrying = (): boolean => trial?.state === "running";

    return {
        coming: () => void readied().catch(() => undefined),
        place,
        state: async () => {
            const said = await store.read();
            const [model, runsOn, folders, writes] = await Promise.all([models.state(), models.runsOn(said.on), places(), models.writes()]);
            return {
                on: said.on,
                reformat: said.reformat === true,
                dismissed: said.dismissed === true,
                model,
                runsOn,
                folders: folders.map(({ exts: _exts, ...folder }) => folder),
                rules: said.rules.map(wireRule),
                writes,
                ...opt("trial", trial),
            };
        },
        set: async ({ on, dismissed, reformat }) => {
            if (reformat !== undefined && !isTrying()) {
                trial = undefined;
            }
            await change((current) => ({ ...current, ...opt("on", on), ...opt("reformat", reformat), ...opt("dismissed", dismissed) }));
            if (on === true) {
                models.wake();
            }
            lookAtPc();
        },
        pcAt: desk.at,
        pcFiles: desk.files,
        setFolder: async ({ path, line, auto }) => {
            if (!(await isWorkspaceFolder(root, path))) {
                return false;
            }
            if (trial?.changes && !isTrying()) {
                trial = undefined;
            }
            await change((current) => {
                const { line: _line, auto: _auto, ...rest } = current.folders[path] ?? {};
                const next = {
                    ...rest,
                    ...opt("line", (line ?? current.folders[path]?.line) || undefined),
                    ...opt("auto", (auto ?? current.folders[path]?.auto) || undefined),
                };
                const { [path]: _before, ...others } = current.folders;
                return { ...current, folders: Object.keys(next).length === 0 ? others : { ...others, [path]: next } };
            });
            return true;
        },
        forgetRule: (id) => change((current) => ({ ...current, rules: current.rules.filter((rule) => rule.id !== id) })),
        file: async (path, folder) => {
            const moved = await moveTo(path, folder);
            if (moved === undefined) {
                return undefined;
            }
            held = undefined;
            const rule = await learnFrom(moved);
            return { path: arrivalPath(moved.after), ...opt("rule", rule === undefined ? undefined : wireRule(rule)) };
        },
        moved: async (from, to) => {
            const [moved, said] = await Promise.all([arrivalsMoved(root, from, to), store.read()]);
            if (folderRenamed(said, from, to) !== said) {
                await change((current) => folderRenamed(current, from, to));
            }
            held = undefined;
            // the file itself, and to another folder: a renamed folder teaches nothing, and nor does a renamed file.
            const chosen = moved.find(({ before }) => arrivalPath(before) === from && folderOfPath(from) !== folderOfPath(to));
            if (chosen !== undefined && said.on) {
                await learnFrom(chosen);
            }
        },
        tryOut: async () => {
            if (!isTrying()) {
                trial = { state: "running", of: 0, looked: 0, filed: [], suggested: 0, left: 0 };
                changed();
                void runTrial();
            }
        },
        fileSuggested: async (sees) => {
            const sure = (await loose()).flatMap(({ path, suggested, sure: isSure }) =>
                isSure === true && suggested !== undefined && sees(suggested) ? [{ path, folder: suggested }] : [],
            );
            const count = await moveAll(sure);
            held = undefined;
            trial = undefined;
            changed();
            return count;
        },
        writeLines: async () => {
            const folders = await places();
            if (folders.every(({ line }) => line !== undefined)) {
                return;
            }
            const lines = await models.write(linesAsk(folders));
            await change((current) => ({
                ...current,
                folders: {
                    ...current.folders,
                    ...Object.fromEntries(
                        Object.entries(lines).flatMap(([path, line]) =>
                            current.folders[path]?.line === undefined ? [[path, { ...current.folders[path], line }]] : [],
                        ),
                    ),
                },
            }));
        },
        suggestFolders: async () => {
            const homeless = (await loose()).filter(({ suggested, name }) => suggested === undefined && !isProgram(name));
            if (homeless.length < 2) {
                return [];
            }
            return models.write(
                newFoldersAsk(
                    homeless.map(({ path, from }) => ({ path, name: basename(path), ...opt("site", from?.kind === "web" ? from.host : undefined) })),
                    await places(),
                ),
            );
        },
        makeFolder: async ({ folder, line, files }) => {
            const made = await mkdir(join(root, folder), { recursive: true }).then(
                () => isWorkspaceFolder(root, folder),
                () => false,
            );
            if (!made) {
                return undefined;
            }
            await change((current) => ({ ...current, folders: { ...current.folders, [folder]: { ...current.folders[folder], line } } }));
            return moveAll(files.map((path) => ({ path, folder })));
        },
    };
};
