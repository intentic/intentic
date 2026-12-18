import { cp, lstat, mkdir, readdir, readFile, rename, rm, rmdir, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { insideRel, isInside } from "@intentic/base/contained";
import { errorMessage, undefinedIfMissing } from "@intentic/base/errors";
import { writeFileAtomic } from "@intentic/base/fs";
import type { Logger } from "pino";
import { z } from "zod";
import { stateRelPath } from "../../state-paths.js";
import { convertDocument } from "./conversions.js";
import { conversionDigest, defineDocument, type DocumentRoot, type DocumentSpec, engineEpoch } from "./documents.js";
import { openEntries } from "../open-document.js";
import { type ManifestProblem, recordStandingProblem } from "../manifest/manifest-problems.js";
import { isDowngrade, newestRunVersion, recordNewestRun } from "../newest-run.js";
import { commitEpisode, type Episode, GRACE_MS, type Journal, openEpisode, pruneEpisodes, readJournal, restoreEpisode, writeJournal } from "./state-journal.js";
import type { StructuralStep } from "./state-steps.js";
import { version as buildVersion } from "../../version.js";
import { type PlanFailure, type PlanStep, PlanStepSchema, type StateStatus } from "@intentic/sandbox-contract/schemas/state-plan";
import { parseJsonOr } from "@intentic/base/json";

// The boot step that does, before any store opens, what a store's read cannot: moves documents that changed address
// and runs structural steps (a regroup, a database's schema, an import), under a journal (state-journal.ts) that keeps
// the pre-images until the build has booted all the way. A document's conversions are not written back here: every
// read runs them, and a store's next write persists the converted shape with what it does not know carried along. The
// plan still runs each document's conversions over its file, without writing, so a conversion that would fail on this
// sandbox's data is named (and refuses the update in the pre-flight) before anything is touched. Planning is
// separate from applying and reads only, so the pre-flight (state-plan.ts) runs the very same plan inside the target
// image over read-only mounts before an update touches anything. Both take every document and step from their caller,
// which reads them from state-registry.ts: nothing here depends on which modules a process loaded.

export type StateRoots = Readonly<Record<DocumentRoot, string>>;

// The wire shapes the host reads (@intentic/sandbox-contract, StatePlanSchema).
export type { PlanFailure, PlanStep } from "@intentic/sandbox-contract/schemas/state-plan";

export interface StatePlan {
    // The conversion count builds before the digest compared (documents.ts, engineEpoch); reported, never decided by.
    readonly engine: number;
    // What identifies this build's conversion episode (documents.ts, conversionDigest).
    readonly digest: string;
    // A newer release than this build ran here (a rollback): its files may hold what this build cannot read.
    readonly downgrade: boolean;
    // What the boot changes: documents moved, structural steps.
    readonly steps: readonly PlanStep[];
    // What this build's conversions change in these files as its stores read them; written by each store's next save.
    readonly converts: readonly PlanStep[];
    readonly failures: readonly PlanFailure[];
    // The stored files among those failures, by absolute path, for the problem the boot puts in front of the owner.
    readonly failedFiles: readonly FailedFile[];
    // Every file the plan writes, to its new text (undefined deletes it), in the order they apply.
    readonly writes: ReadonlyMap<string, string | undefined>;
    // Trees copied and renamed, source to destination; applied before the writes, which may land inside them.
    readonly copies: ReadonlyMap<string, string>;
    readonly renames: ReadonlyMap<string, string>;
    readonly touches: readonly string[];
    readonly effects: readonly (() => Promise<void>)[];
    // Earlier addresses seen beside their current one for the first time; the journal starts their grace window.
    readonly seen: readonly string[];
    // Where a planned write's current bytes live before the copies and renames (its pre-image's source).
    readonly sourceOf: (path: string) => string;
}

// Past this a document's conversions are not tried at plan time: reading a large ledger would cost the boot, not the
// reader, whose own read converts and reports what it cannot.
const PLAN_LIMIT = 5 * 1024 * 1024;

// A stored file whose conversions would fail. `whole`: the store's read of it fails outright (and it reads its
// defaults); otherwise only its failing entries are skipped and the rest stands.
export interface FailedFile {
    readonly path: string;
    readonly detail: string;
    readonly whole: boolean;
}

export const documentPath = (roots: StateRoots, spec: Pick<DocumentSpec, "root" | "path">): string => join(roots[spec.root], spec.path);

// How a plan names a document: the workspace-relative path people see in the tree, or the volume and its path.
const displayOf = (spec: Pick<DocumentSpec, "root" | "path">): string => (spec.root === "workspace" ? spec.path : `${spec.root}:${spec.path}`);


// The volumes as the plan will leave them: reads see the writes, copies and renames planned so far, and nothing
// touches the disk.
interface Overlay {
    readonly writes: Map<string, string | undefined>;
    readonly copies: Map<string, string>;
    readonly renames: Map<string, string>;
    readonly read: (path: string) => Promise<string | undefined>;
    readonly list: (dir: string) => Promise<string[]>;
    // Where a path's bytes are on disk now, before the planned copies and renames move them there.
    readonly sourceOf: (path: string) => string;
    readonly kind: (path: string) => Promise<"file" | "directory" | undefined>;
}

const createOverlay = (): Overlay => {
    const writes = new Map<string, string | undefined>();
    const copies = new Map<string, string>();
    const renames = new Map<string, string>();
    const sourceOf = (path: string): string => {
        let current = path;
        // Bounded: each hop moves to a source, and a plan holds finitely many; a cycle would be a planning bug.
        for (let hop = 0; hop <= copies.size + renames.size; hop++) {
            const at = current;
            const match = [...copies, ...renames]
                .map(([from, to]) => ({ from, rel: insideRel(to, at) }))
                .find((candidate) => candidate.rel !== undefined);
            if (match?.rel === undefined) {
                return current;
            }
            current = join(match.from, match.rel);
        }
        return current;
    };
    const movedAway = (path: string): boolean => [...renames.keys()].some((from) => isInside(from, path));
    const read = async (path: string): Promise<string | undefined> => {
        if (writes.has(path)) {
            return writes.get(path);
        }
        if (movedAway(path)) {
            return undefined;
        }
        return readFile(sourceOf(path), "utf8").catch(undefinedIfMissing);
    };
    const list = async (dir: string): Promise<string[]> => {
        const names = new Set(movedAway(dir) ? [] : ((await readdir(sourceOf(dir)).catch(undefinedIfMissing)) ?? []));
        for (const to of [...copies.values(), ...renames.values()].filter((destination) => dirname(destination) === dir)) {
            names.add(basename(to));
        }
        for (const from of [...renames.keys()].filter((source) => dirname(source) === dir)) {
            names.delete(basename(from));
        }
        for (const [path, content] of writes) {
            if (dirname(path) !== dir) {
                continue;
            }
            if (content === undefined) {
                names.delete(basename(path));
            } else {
                names.add(basename(path));
            }
        }
        return [...names].toSorted();
    };
    const kind = async (path: string): Promise<"file" | "directory" | undefined> => {
        if (writes.has(path)) {
            return writes.get(path) === undefined ? undefined : "file";
        }
        if (movedAway(path)) {
            return undefined;
        }
        const found = await lstat(sourceOf(path)).catch(undefinedIfMissing);
        return found === undefined ? undefined : found.isDirectory() ? "directory" : found.isFile() ? "file" : undefined;
    };
    return { writes, copies, renames, read, list, sourceOf, kind };
};

interface PlanDraft {
    readonly overlay: Overlay;
    readonly steps: PlanStep[];
    readonly converts: PlanStep[];
    readonly failures: PlanFailure[];
    readonly failedFiles: FailedFile[];
    readonly touches: string[];
    readonly effects: (() => Promise<void>)[];
    readonly seen: string[];
}

// One file per entry for a directory document; only its `.json` files are entries.
const entryFiles = async (overlay: Overlay, dir: string): Promise<string[]> =>
    (await overlay.list(dir)).filter((name) => name.endsWith(".json")).map((name) => join(dir, name));

const present = async (overlay: Overlay, spec: DocumentSpec, path: string): Promise<boolean> =>
    spec.directory ? (await entryFiles(overlay, path)).length > 0 : (await overlay.read(path)) !== undefined;

// Copies the newest earlier address that exists into place when the current one is absent. The earlier copy stays for
// the grace window, so a rollback to a build that still reads it finds it; after that it is removed, journaled.
const planMove = async (spec: DocumentSpec, roots: StateRoots, journal: Journal, now: number, draft: PlanDraft): Promise<void> => {
    const { overlay } = draft;
    const current = documentPath(roots, spec);
    const earlier = spec.movedFrom.map((path) => ({ path, absolute: join(roots[spec.root], path) }));
    if (!(await present(overlay, spec, current))) {
        for (const source of earlier.toReversed()) {
            if (await present(overlay, spec, source.absolute)) {
                await copyDocument(overlay, spec, source.absolute, current);
                draft.steps.push({ document: displayOf(spec), change: `moves it from ${source.path}` });
                break;
            }
        }
    }
    for (const old of earlier) {
        if (!(await present(overlay, spec, old.absolute))) {
            continue;
        }
        const firstSeen = journal.moved[old.absolute];
        if (firstSeen === undefined) {
            draft.seen.push(old.absolute);
        } else if (now - firstSeen > GRACE_MS) {
            for (const file of spec.directory ? await entryFiles(overlay, old.absolute) : [old.absolute]) {
                overlay.writes.set(file, undefined);
            }
            draft.steps.push({ document: displayOf(spec), change: `removes the copy left at ${old.path}` });
        }
    }
};

const copyDocument = async (overlay: Overlay, spec: DocumentSpec, from: string, to: string): Promise<void> => {
    const pairs = spec.directory ? (await entryFiles(overlay, from)).map((file) => [file, join(to, basename(file))] as const) : [[from, to] as const];
    for (const [source, target] of pairs) {
        overlay.writes.set(target, await overlay.read(source));
    }
};

// Runs one file's conversions without writing: what they change is reported, what would fail is a failure. A file that
// is not JSON, or too large to read at boot, is left to the store, which converts on read and reports what it cannot.
const planConversion = async (spec: DocumentSpec, path: string, draft: PlanDraft): Promise<void> => {
    const text = await draft.overlay.read(path);
    if (text === undefined || text.length > PLAN_LIMIT) {
        return;
    }
    const raw = parseJsonOr(text, undefined);
    if (raw === undefined) {
        // The store reports a file that is not JSON on its first read; there is nothing to convert.
        return;
    }
    try {
        const converted = convertDocument(spec.history, spec.directory ? "object" : spec.granularity, raw);
        if (converted.changes.length === 0) {
            return;
        }
        const document = spec.directory ? `${displayOf(spec)}/${basename(path)}` : displayOf(spec);
        // One line per conversion that plainly applied, and one per change with something particular to say.
        const plain = new Set(converted.changes.filter((one) => one.detail === undefined).map((one) => one.conversion));
        for (const change of plain) {
            draft.converts.push({ document, change });
        }
        for (const one of converted.changes.filter((candidate) => candidate.detail !== undefined)) {
            draft.converts.push({ document, change: one.conversion, ...(one.detail === undefined ? {} : { detail: one.detail }) });
        }
    } catch (error) {
        draft.failures.push({ document: displayOf(spec), detail: errorMessage(error) });
        draft.failedFiles.push({ path, detail: errorMessage(error), whole: spec.directory || spec.granularity !== "entries" });
    }
};

const planStep = async (step: StructuralStep, roots: StateRoots, draft: PlanDraft): Promise<void> => {
    try {
        const planned = await step.plan({ roots, read: draft.overlay.read, list: draft.overlay.list, kind: draft.overlay.kind });
        if (planned === undefined) {
            return;
        }
        for (const [from, to] of planned.copies ?? []) {
            draft.overlay.copies.set(from, to);
        }
        for (const [from, to] of planned.renames ?? []) {
            draft.overlay.renames.set(from, to);
        }
        for (const [path, content] of planned.writes) {
            draft.overlay.writes.set(path, content);
        }
        draft.touches.push(...(planned.touches ?? []));
        if (planned.effect !== undefined) {
            draft.effects.push(planned.effect);
        }
        draft.steps.push(...planned.changes.map((change) => ({ document: step.id, change })));
    } catch (error) {
        draft.failures.push({ document: step.id, detail: errorMessage(error) });
    }
};

export interface PlanOptions {
    readonly roots: StateRoots;
    // Every document and step this build knows: state-registry.ts, or a test's own.
    readonly documents: readonly DocumentSpec[];
    readonly steps: readonly StructuralStep[];
    // The release this plan is for, which a stamp naming a newer one makes a downgrade; the running build's by default.
    readonly version?: string;
    readonly journal?: Journal;
    readonly now?: number;
}

// What converging would do, computed without writing anything: layout steps, then document moves, then content steps,
// then per-document conversions, each reading what the ones before it planned.
export const planState = async ({ roots, documents, steps, version = buildVersion, journal, now = Date.now() }: PlanOptions): Promise<StatePlan> => {
    const standing = journal ?? (await readJournal(roots.history));
    const onDisk = documents.filter((spec) => spec.boot);
    const draft: PlanDraft = { overlay: createOverlay(), steps: [], converts: [], failures: [], failedFiles: [], touches: [], effects: [], seen: [] };
    for (const step of steps.filter((candidate) => candidate.phase === "layout")) {
        await planStep(step, roots, draft);
    }
    for (const spec of onDisk.filter((candidate) => candidate.movedFrom.length > 0)) {
        await planMove(spec, roots, standing, now, draft);
    }
    for (const step of steps.filter((candidate) => candidate.phase !== "layout")) {
        await planStep(step, roots, draft);
    }
    for (const spec of onDisk.filter((candidate) => candidate.history.length > 0)) {
        const path = documentPath(roots, spec);
        for (const file of spec.directory ? await entryFiles(draft.overlay, path) : [path]) {
            await planConversion(spec, file, draft);
        }
    }
    return {
        engine: engineEpoch(documents, steps),
        digest: conversionDigest(documents, steps),
        downgrade: isDowngrade(version),
        steps: draft.steps,
        converts: draft.converts,
        failures: draft.failures,
        failedFiles: draft.failedFiles,
        writes: draft.overlay.writes,
        copies: draft.overlay.copies,
        renames: draft.overlay.renames,
        touches: draft.touches,
        effects: draft.effects,
        seen: draft.seen,
        sourceOf: draft.overlay.sourceOf,
    };
};

// Keeps a file's mode (a vault is 0600) when its content is replaced.
const applyWrite = async (path: string, content: string | undefined): Promise<void> => {
    if (content === undefined) {
        await rm(path, { force: true });
        return;
    }
    const mode = (await stat(path).catch(undefinedIfMissing))?.mode;
    await writeFileAtomic(path, content, mode === undefined ? undefined : mode & 0o777);
};

// A directory emptied by removing an earlier address goes too; one still holding anything stays.
const pruneEmptied = async (deleted: readonly string[]): Promise<void> => {
    for (const dir of new Set(deleted.map((path) => dirname(path)))) {
        // allow(silent-catch): a directory still holding something (or already gone) is exactly the one to leave alone
        await rmdir(dir).catch(() => undefined);
    }
};

// What each update converted, newest last; a record for the owner, never read back to decide anything.
const LedgerEntrySchema = z.object({
    at: z.number(),
    version: z.string(),
    engine: z.number(),
    digest: z.string().optional(),
    steps: z.array(PlanStepSchema),
});
export const conversionsDocument = defineDocument({ path: stateRelPath(".intentic/records/conversions.json"), schema: LedgerEntrySchema, granularity: "entries" });
const LEDGER_KEPT = 50;

const appendLedger = async (workspaceRoot: string, entry: z.infer<typeof LedgerEntrySchema>): Promise<void> => {
    const ledger = openEntries(conversionsDocument, join(workspaceRoot, conversionsDocument.path));
    await ledger.update((entries) => [...entries, entry].slice(-LEDGER_KEPT));
};

// Module state the /health route reads: whether a conversion episode is open, whether converging threw during this
// boot, and this build's conversion count.
let journalOpen = false;
let convergeFailed = false;
let runningEngine = 0;
// What this boot converged and so may commit once it has booted all the way. Set only when converging finished, so a
// build never commits an episode, or stamps itself the newest run, on a convergence it did not see through.
let vouched: { readonly version: string; readonly engine: number; readonly digest: string } | undefined;

// `failed` outlives everything after it in this boot: the files were put back, and nothing this boot does commits.
export const stateStatus = (): StateStatus => ({
    journal: convergeFailed ? "failed" : journalOpen ? "open" : "none",
    engine: runningEngine,
});

export interface ConvergeOptions extends Omit<PlanOptions, "journal" | "now"> {
    readonly version: string;
    readonly logger: Logger;
    // Only the daemon that owns these volumes converts them; a guest learns the stamp and converts on read like anyone.
    readonly mayWrite: boolean;
    readonly now?: () => number;
    // The update drill's fault (INTENTIC_FAULT=fail-conversion, system/boot/fault.ts): an episode is opened even with
    // nothing to convert, and converging throws once the plan is applied, so the put-back and the host's rollback run
    // for real.
    readonly failConversion?: boolean;
}

export interface ConvergeOutcome {
    readonly plan: StatePlan | undefined;
    // Files put back from a newer build's open episode.
    readonly restored: number;
}

const withSeen = (journal: Journal, seen: readonly string[], now: number): Journal =>
    seen.length === 0 ? journal : { ...journal, moved: { ...journal.moved, ...Object.fromEntries(seen.map((path) => [path, now])) } };

// A newer build's open episode is undone before anything else: those files are the previous version's to read. An
// older one's is undone too, since this build plans from the files as they were before it began. Only an interrupted
// episode of this same conversion set is resumed, its pre-images being the true originals; one opened before the digest
// existed names none, and is undone.
const recoverEpisodes = async (roots: StateRoots, journal: Journal, digest: string, logger: Logger): Promise<{ journal: Journal; restored: number }> => {
    let current = journal;
    let restored = 0;
    for (const episode of journal.episodes.filter((candidate) => candidate.state === "open" && candidate.digest !== digest)) {
        current = await restoreEpisode(roots, current, episode);
        restored += episode.entries.length;
        logger.warn(
            { episode: episode.id, from: episode.version, files: episode.entries.length },
            "state: put back the files an update had started converting and never committed",
        );
    }
    return { journal: current, restored };
};

const hasWork = (plan: StatePlan): boolean => plan.writes.size > 0 || plan.effects.length > 0 || plan.copies.size > 0 || plan.renames.size > 0;

// The plan's copies, renames, writes and effects, in that order, under an episode already opened for them.
const applyPlan = async (plan: StatePlan): Promise<void> => {
    for (const [from, to] of plan.copies) {
        await mkdir(dirname(to), { recursive: true });
        await cp(from, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
    }
    for (const [from, to] of plan.renames) {
        await mkdir(dirname(to), { recursive: true });
        await rename(from, to);
    }
    for (const [path, content] of plan.writes) {
        await applyWrite(path, content);
    }
    await pruneEmptied([...plan.writes].filter(([, content]) => content === undefined).map(([path]) => path));
    for (const effect of plan.effects) {
        await effect();
    }
};

// A conversion that failed partway is put back at once rather than left for a later boot: this build goes on reading
// the files as they were, and the host's rollback lands on them unchanged. Read from disk, since the episode may be
// one this build resumed or one it had only started to open. A put-back that fails too leaves the episode open, which
// the next boot of any other build restores and one of this build resumes.
const putBack = async (roots: StateRoots, digest: string, logger: Logger): Promise<void> => {
    try {
        const journal = await readJournal(roots.history, logger);
        const episode = journal.episodes.find((candidate) => candidate.state === "open" && candidate.digest === digest);
        if (episode !== undefined) {
            await restoreEpisode(roots, journal, episode);
            logger.warn({ episode: episode.id, files: episode.entries.length }, "state: put back the files this boot had started converting");
        }
    } catch (error) {
        logger.error({ err: error }, "state: the files this boot had started converting could not all be put back; the journal keeps them for the next boot");
    }
};

// What the owner is shown for a stored file this build could not convert as it started, on the card that shows the
// conversation database's own (store/manifest/manifest-problems.ts). Kept for the process's life: every read of the
// file fails the same way, and only another build, or a hand on the file and a restart, changes that.
const convergenceProblem = (failed: FailedFile, version: string, downgrade: boolean): ManifestProblem => ({
    kind: failed.whole ? "unreadable" : "invalidEntry",
    reason: "conversion-failed",
    detail: failed.whole
        ? `intentic ${version} could not convert it to its own shape when it started (${failed.detail})`
        : `intentic ${version} could not convert an entry in it to its own shape when it started (${failed.detail}); that entry is skipped and kept as written`,
    fix: downgrade
        ? "A newer version ran this sandbox and wrote it: update the sandbox again, since the file itself is probably fine."
        : "Roll the sandbox back to the version before, or update it once a newer version is out: the file is probably fine, and it is this version's conversion that failed.",
});

interface Converging extends ConvergeOptions {
    readonly digest: string;
    readonly now: () => number;
}

const converge = async ({ roots, documents, steps, version, logger, now, digest, failConversion }: Converging): Promise<ConvergeOutcome> => {
    const recovered = await recoverEpisodes(roots, await readJournal(roots.history, logger), digest, logger);
    let journal = await pruneEpisodes(roots, recovered.journal, now());
    journalOpen = journal.episodes.some((episode) => episode.state === "open");
    const plan = await planState({ roots, documents, steps, version, journal, now: now() });
    for (const failure of plan.failures) {
        logger.warn(failure, "state: a conversion failed; the store reads that file as it stands and reports it");
    }
    for (const failed of plan.failedFiles) {
        recordStandingProblem(failed.path, convergenceProblem(failed, version, plan.downgrade));
    }
    if (plan.downgrade) {
        logger.warn({ version, newest: newestRunVersion() }, "state: a newer build converted these files; this one keeps its hands off what it cannot read");
    }
    try {
        if (hasWork(plan) || failConversion === true) {
            journal = await openEpisode(
                roots,
                journal,
                { writes: [...plan.writes.keys(), ...plan.touches], copies: [...plan.copies.values()], renames: plan.renames, sourceOf: plan.sourceOf },
                { engine: plan.engine, digest, version, now: now() },
            );
            journalOpen = true;
            await applyPlan(plan);
            if (failConversion === true) {
                throw new Error("INTENTIC_FAULT=fail-conversion: converging fails on purpose once the plan is applied");
            }
            await appendLedger(roots.workspace, { at: now(), version, engine: plan.engine, digest, steps: [...plan.steps] });
            logger.info({ files: plan.writes.size, steps: plan.steps.length }, "state: converted this workspace's files; the journal stays open until boot finishes");
        }
        const settled = withSeen(journal, plan.seen, now());
        if (JSON.stringify(settled) !== JSON.stringify(recovered.journal)) {
            await writeJournal(roots.history, settled);
        }
    } catch (error) {
        await putBack(roots, digest, logger);
        throw error;
    }
    return { plan, restored: recovered.restored };
};

// Throws when converging fails partway; what this boot had changed is put back first, and `stateStatus` reports the
// journal failed for the rest of the boot. The caller logs it and boots on, its stores converting on read.
export const convergeState = async (options: ConvergeOptions): Promise<ConvergeOutcome> => {
    const { roots, version, mayWrite, documents, steps } = options;
    const digest = conversionDigest(documents, steps);
    runningEngine = engineEpoch(documents, steps);
    journalOpen = false;
    convergeFailed = false;
    vouched = undefined;
    // Read here, written only by commitState: the stamp moves forward once this build has booted all the way, so one
    // whose boot fails never leaves the workspace looking downgraded to the version the host puts back.
    await recordNewestRun(roots.workspace, version, { write: false });
    if (!mayWrite) {
        return { plan: undefined, restored: 0 };
    }
    try {
        const outcome = await converge({ ...options, digest, now: options.now ?? Date.now });
        vouched = { version, engine: runningEngine, digest };
        return outcome;
    } catch (error) {
        journalOpen = false;
        convergeFailed = true;
        throw error;
    }
};

// Called once the build has booted all the way: nothing it converted needs undoing any more, so its episode commits
// and the newest-run stamp moves to it. Only what this boot's own convergence finished: an episode another build
// opened, or one a failed convergence left behind, is never committed here.
// The reported status flips first: a daemon this far along is healthy, and a journal write that fails leaves the episode
// open on disk for the next boot of this same build to resume, never a reason to roll this one back.
export const commitState = async (roots: StateRoots, now: number = Date.now()): Promise<Episode | undefined> => {
    const converged = vouched;
    if (converged === undefined) {
        return undefined;
    }
    journalOpen = false;
    // Before the journal, which may fail to write: the build has run here all the same, and never throws for it.
    await recordNewestRun(roots.workspace, converged.version, { engine: converged.engine, digest: converged.digest });
    const journal = await readJournal(roots.history);
    const open = journal.episodes.find((episode) => episode.state === "open" && episode.digest === converged.digest);
    if (open !== undefined) {
        await writeJournal(roots.history, commitEpisode(journal, open.id, now));
    }
    return open;
};

// Test seam: the module state the /health route and the stores read.
export const resetStateStatus = (): void => {
    journalOpen = false;
    convergeFailed = false;
    runningEngine = 0;
    vouched = undefined;
};
