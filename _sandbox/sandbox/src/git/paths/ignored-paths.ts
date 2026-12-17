import { exitCodeOf, stdoutOf } from "@intentic/base/errors";
import { defaultGit, type GitRunner } from "@intentic/base/git";
import { chunkPaths } from "../changes/changes-index.js";
import { parseNameStatusZ } from "../changes/changes-porcelain.js";

// `check-ignore -v -n` answers each path on its own line, in order: `source:line:pattern<TAB>path`, or `::<TAB>path`
// when nothing matched. A matched `!pattern` re-includes. Read by position, so a quoted name needs no unquoting.
const ignoredLine = (line: string): boolean => {
    const pattern = /^.*?:\d+:(.*)\t/u.exec(line)?.[1];
    return pattern !== undefined && !pattern.startsWith("!");
};

// Which of `paths` the rules of the checkout at `dir` ignore as they stand now; a path need not exist. A path its index
// tracks is never reported (no `--no-index`). A chunk whose answer does not read line for line counts as not ignored.
export const ignoredByRepo = async (dir: string, paths: readonly string[], git: GitRunner = defaultGit): Promise<ReadonlySet<string>> => {
    const ignored = new Set<string>();
    for (const chunk of chunkPaths(paths)) {
        let stdout: string;
        try {
            stdout = (await git(dir, ["check-ignore", "--verbose", "--non-matching", "--", ...chunk])).stdout;
        } catch (error) {
            // Exit 1 is check-ignore's "none of these is ignored", its answer still on stdout.
            if (exitCodeOf(error) !== 1) {
                throw error;
            }
            stdout = stdoutOf(error) ?? "";
        }
        const lines = stdout.split("\n").filter((line) => line !== "");
        if (lines.length === chunk.length) {
            lines.forEach((line, index) => ignoredLine(line) && ignored.add(chunk[index] ?? ""));
        }
    }
    return ignored;
};

// Whether every difference in `from..tip` is a newly added file (`A`) that `dir` ignores and does not track: build
// output a branch captured while an ignore file was absent, never an edit or deletion of a tracked file.
export const onlyIgnoredAdditions = async (
    dir: string,
    from: string,
    tip: string,
    excludeArgs: readonly string[] = [],
    git: GitRunner = defaultGit,
): Promise<boolean> => {
    const rows = parseNameStatusZ((await git(dir, ["diff", "--name-status", "--no-renames", "-z", from, tip, ...excludeArgs])).stdout);
    if (rows.length === 0 || rows.some((row) => row.status !== "added")) {
        return false;
    }
    const paths = rows.map((row) => row.path);
    const ignored = await ignoredByRepo(dir, paths, git);
    return paths.every((path) => ignored.has(path));
};
