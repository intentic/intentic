import { type TopRanked, topByFuzzy } from "@intentic/base/fuzzy";
import type { WorkspaceSearchGroup } from "@intentic/sandbox-contract/schemas/workspace/workspace-search";
import { globToRegExp } from "./glob.js";
import { admitterOf, normalized, prefixesOf, runOver, targetsOf, walkArgs, type WalkScope } from "./walk.js";

// A search box's name search: every file the walk admits (the same walk as text search, walk.ts), ranked against the
// query by the scorer the editor's own quick-open ranks with (@intentic/base/fuzzy), so a file comes first the same way
// whichever side answered. The editor asks for it only when its copy of the tree cannot answer: ignored files wanted,
// or a tree too large to send whole.

// Paths listed before the listing stops: past this a tree is a dump, and a name search over it is answered from what
// came first. node_modules across a monorepo runs to a few hundred thousand files.
export const FILES_MAX_LISTED = 500_000;

// A query holding one of these is a glob, matched as a pattern rather than ranked by letters.
const GLOB_CHARS = /[*?[]/u;

export interface FileSearchOptions extends WalkScope {
    readonly query: string;
    // Best matches returned; the rest are only counted.
    readonly limit: number;
    // A folder the query is matched from (its closing slash on), so its own name matches nothing: every file in it holds it.
    readonly below?: string | undefined;
    // Files shown only once every other match has been: the many a machine wrote beside the few a person looks for.
    readonly last?: ((path: string) => boolean) | undefined;
}

export interface FileFind {
    // Best first, at most `limit` of them, each a file with no lines.
    readonly groups: readonly WorkspaceSearchGroup[];
    // Every file the query matched, shown or not.
    readonly files: number;
    // The listing stopped at FILES_MAX_LISTED, so a match past it was never seen.
    readonly ceiling: boolean;
}

// Every admitted file under the scope, root-relative, in the order rg found them, and whether the listing was cut short
// at `max`. Also what a sandbox sharing folders with a contact lists them by (the daemon's s2s/files), so the files it
// shares are the ones its own search box finds there.
export const listFiles = async (options: WalkScope, max = FILES_MAX_LISTED): Promise<{ readonly paths: readonly string[]; readonly ceiling: boolean }> => {
    const prefixes = prefixesOf(options);
    const targets = await targetsOf(options, prefixes);
    if (targets.paths.length === 0) {
        return { paths: [], ceiling: false };
    }
    const admits = admitterOf(options, prefixes);
    const paths: string[] = [];
    let listed = false;
    const run = await runOver(options, ["--files", ...walkArgs(options), ...targets.args, "--", ...targets.paths], (line) => {
        listed = true;
        const path = normalized(line);
        if (admits(path)) {
            paths.push(path);
        }
        return paths.length < max;
    });
    // 2 is a file or folder rg could not read, the rest listed; only a listing that found nothing at all is a failure, and
    // one whose files the caller wanted none of is not.
    if (!run.stopped && run.code === 2 && !listed) {
        throw new Error(`ripgrep could not list the files: ${run.stderr.trim()}`);
    }
    return { paths, ceiling: run.stopped };
};

// Paths a glob matches, in path order, keeping only the first `limit` without sorting the rest.
const globbed = (paths: readonly string[], glob: RegExp, limit: number): TopRanked => {
    const top: string[] = [];
    let matched = 0;
    for (const path of paths) {
        if (!glob.test(path)) {
            continue;
        }
        matched += 1;
        if (limit <= 0) {
            continue;
        }
        if (top.length < limit) {
            top.push(path);
            if (top.length === limit) {
                top.sort();
            }
        } else if (path < top[limit - 1]!) {
            let low = 0;
            let high = limit - 1;
            while (low < high) {
                const mid = (low + high) >> 1;
                if (top[mid]! < path) {
                    low = mid + 1;
                } else {
                    high = mid;
                }
            }
            top.splice(low, 0, path);
            top.pop();
        }
    }
    if (top.length < limit) {
        top.sort();
    }
    return { ranked: top.map((path) => ({ path, score: 1 })), matched };
};

// Files whose path matches the query: a glob as a pattern (in path order), anything else by fuzzy score, best first.
export const findFiles = async (options: FileSearchOptions): Promise<FileFind> => {
    const listed = await listFiles(options);
    const query = options.query.trim();
    const glob = GLOB_CHARS.test(query) ? globToRegExp(query) : undefined;
    const below = options.below ?? "";
    const { last } = options;
    const primary: string[] = [];
    const deferred: string[] = [];
    if (below === "" && last === undefined) {
        const only = glob === undefined ? topByFuzzy(query, listed.paths, options.limit) : globbed(listed.paths, glob, options.limit);
        return {
            groups: only.ranked.map(({ path, score }) => ({ path, score, hits: [] })),
            files: only.matched,
            ceiling: listed.ceiling,
        };
    }
    for (const path of listed.paths) {
        if (below !== "" && !path.startsWith(below)) {
            continue;
        }
        const stripped = below === "" ? path : path.slice(below.length);
        if (last !== undefined && last(path)) {
            deferred.push(stripped);
        } else {
            primary.push(stripped);
        }
    }
    // Only the shown matches are put in order; the rest are only counted.
    const best = (paths: readonly string[], limit: number): TopRanked =>
        glob === undefined ? topByFuzzy(query, paths, limit) : globbed(paths, glob, limit);
    const first = best(primary, options.limit);
    const rest = deferred.length === 0 ? { ranked: [], matched: 0 } : best(deferred, options.limit - first.ranked.length);
    return {
        groups: [...first.ranked, ...rest.ranked].map(({ path, score }) => ({ path: `${below}${path}`, score, hits: [] })),
        files: first.matched + rest.matched,
        ceiling: listed.ceiling,
    };
};
