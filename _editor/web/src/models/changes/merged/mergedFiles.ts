import type { ChangeStatus, GitChange, WorkspaceModule } from "@intentic/sandbox-contract/schemas/git/git";
import type { FileDiff } from "@intentic/sandbox-contract/schemas/history";
import { moduleOf } from "@intentic/sandbox-contract/models/module-of";
import { isGeneratedPath } from "@intentic/sandbox-contract/text/path-refs";
import { basename } from "@intentic/ui/path";

// WHAT AN OPENED HISTORY ROW LISTS: the files a session changed, each once however many merges reached it, under the
// module each lives in. Until 2026-12-25 a row listed every merge under its own title with full paths beneath, so a
// session of seven merges opened to a screen of sentences and a file it kept coming back to stood in it seven times.

/** One line of a list grouped by module: a merged file, or one a restore point holds. */
export interface ListedFile {
    readonly key: string;
    readonly repo: string;
    /** Relative to its repository. */
    readonly path: string;
    readonly status: ChangeStatus;
    readonly additions?: number;
    readonly deletions?: number;
}

/** One merge's hand in a file, with its own counts. */
export interface FileTouch {
    readonly sha: string;
    readonly at: number;
    readonly change: GitChange;
}

export interface MergedFile extends ListedFile {
    /** The merges that changed it, oldest first. */
    readonly touches: readonly FileTouch[];
}

// What became of a file over several merges: one that was made and taken out again was never there.
const statusOver = (touches: readonly FileTouch[]): ChangeStatus | undefined => {
    const first = touches[0]!.change.status;
    const last = touches.at(-1)!.change.status;
    if (first === `added`) {
        return last === `deleted` ? undefined : `added`;
    }
    return first === `deleted` && last === `added` ? `modified` : last;
};

const summed = (touches: readonly FileTouch[], side: "additions" | "deletions"): { readonly [side]?: number } => {
    const counts = touches.flatMap(({ change }) => change[side] ?? []);
    return counts.length === 0 ? {} : { [side]: counts.reduce((sum, count) => sum + count, 0) };
};

/** The merges' files as one list, each file once. Merges come newest first, as a row holds them. */
export const mergedFiles = (merges: readonly { readonly repo: string; readonly sha: string; readonly at: number; readonly files: readonly GitChange[] }[]): MergedFile[] => {
    const touched = new Map<string, { repo: string; path: string; touches: FileTouch[] }>();
    for (const { repo, sha, at, files } of merges.toReversed()) {
        for (const change of files) {
            const key = `${repo}/${change.path}`;
            const file = touched.get(key) ?? { repo, path: change.path, touches: [] };
            file.touches.push({ sha, at, change });
            touched.set(key, file);
        }
    }
    return [...touched].flatMap(([key, { repo, path, touches }]) => {
        const status = statusOver(touches);
        return status === undefined ? [] : [{ key, repo, path, status, ...summed(touches, `additions`), ...summed(touches, `deletions`), touches }];
    });
};

/**
 * What a file's merges did to it, as one diff: from before the first to after the last. Undefined where somebody else's
 * change stands between two of them, which that diff would show as this session's, and where a side is not whole text.
 */
export const joinedDiff = (diffs: readonly FileDiff[]): FileDiff | undefined => {
    const [first] = diffs;
    const last = diffs.at(-1);
    const whole = diffs.every((diff) => diff.partial === undefined && diff.binary !== true);
    if (first === undefined || last === undefined || !whole || diffs.some((diff, index) => index > 0 && diff.before !== diffs[index - 1]?.after)) {
        return undefined;
    }
    return { ...(first.before === undefined ? {} : { before: first.before }), ...(last.after === undefined ? {} : { after: last.after }) };
};

export interface FileGroup<T extends ListedFile> {
    readonly key: string;
    /** What it is called here: a package without its scope, else the folder. */
    readonly name: string;
    /** Where it is, the repository first unless that is the workspace itself; empty for the workspace's own files. */
    readonly where: string;
    /** A package that names itself, as against a folder no package claims. */
    readonly packaged: boolean;
    readonly files: readonly T[];
    readonly additions: number;
    readonly deletions: number;
}

/** The workspace's own repository, by the id every change list knows it under. */
const ROOT_REPO = `root`;

/** A path as the workspace writes it: under its repository's folder. */
export const inWorkspace = (repo: string, path: string): string => (repo === ROOT_REPO ? path : path === `` ? repo : `${repo}/${path}`);

// Where a file no package claims stands: the first folder on its way down that holds no package, which is the packages'
// own neighbour (`_devices/android` beside `_devices/desktop`), or the repository for a file above them all.
const folderOf = (path: string, modules: readonly WorkspaceModule[]): string => {
    const parents = path.split(`/`).slice(0, -1);
    for (let depth = 1; depth <= parents.length; depth += 1) {
        const dir = parents.slice(0, depth).join(`/`);
        if (!modules.some((module) => module.dir.startsWith(`${dir}/`))) {
            return dir;
        }
    }
    return ``;
};

const SCOPE = /^@[^/]+\//u;

// A lockfile is thousands of lines nobody wrote: it neither ranks its module nor counts towards it.
const linesOf = (file: ListedFile): number => (isGeneratedPath(file.path) ? -1 : (file.additions ?? 0) + (file.deletions ?? 0));

/** The names a module holds more than once (`mod.rs`), which say which file is meant only with the folder it is in. */
export const twinNames = (files: readonly ListedFile[]): ReadonlySet<string> =>
    new Set([...Map.groupBy(files, (file) => basename(file.path))].filter(([, held]) => held.length > 1).map(([name]) => name));

/** The files by module, the module and the file most of the work went into first. */
export const fileGroups = <T extends ListedFile>(files: readonly T[], modulesOf: (repo: string) => readonly WorkspaceModule[], rootName: string): FileGroup<T>[] => {
    const grouped = new Map<string, { name: string; where: string; packaged: boolean; files: T[] }>();
    for (const file of files) {
        const modules = modulesOf(file.repo);
        const found = moduleOf(file.path, modules);
        const dir = found?.dir ?? folderOf(file.path, modules);
        const where = inWorkspace(file.repo, dir);
        const group = grouped.get(where);
        if (group === undefined) {
            const name = found?.name.replace(SCOPE, ``) ?? (where === `` ? rootName : basename(where));
            grouped.set(where, { name, where, packaged: found !== undefined, files: [file] });
        } else {
            group.files.push(file);
        }
    }
    const written = (group: { readonly files: readonly T[] }): readonly T[] => group.files.filter((file) => !isGeneratedPath(file.path));
    return [...grouped.values()]
        .map((group) => ({
            ...group,
            key: `in:${group.where}`,
            files: group.files.toSorted((one, other) => linesOf(other) - linesOf(one)),
            additions: written(group).reduce((sum, file) => sum + (file.additions ?? 0), 0),
            deletions: written(group).reduce((sum, file) => sum + (file.deletions ?? 0), 0),
        }))
        .toSorted((one, other) => other.additions + other.deletions - one.additions - one.deletions || other.files.length - one.files.length);
};
