import { defaultGit, type GitRunner } from "@intentic/base/git";

// WHAT ONE FULL CHECKOUT OF A COMMIT COSTS: the sum of its blobs' sizes. Asked as type and size only, never the paths
// (2026-10-18): the runner keeps at most 16 MiB of a command's output (base/git MAX_GIT_OUTPUT), and `ls-tree -r -l`
// prints every path, which past ~150k files ran over it and read as "size unknown" for exactly the big repositories this
// estimate exists for. A record here is a dozen bytes, so the same cap holds over a million entries. No path is printed,
// so a newline can only end a record. Gitlinks (`commit -`) and trees have no blob size and count as nothing.
const LS_TREE_ARGS = ["ls-tree", "-r", "--full-tree", "--format=%(objecttype) %(objectsize)"] as const;

const blobBytes = (listing: string): number =>
    listing.split("\n").reduce((total, record) => {
        const size = /^blob (\d+)$/.exec(record)?.[1];
        return total + (size === undefined ? 0 : Number(size));
    }, 0);

// One answer per repository and commit, whichever runner asks: the turn sizing a first checkout and the Storage card
// reading beside it share the walk, in flight or done. Bounded, the one asked for longest ago going first, since every
// landed commit is a new HEAD and the daemon lives for weeks. A read that failed (a repo mid-clone, a lock) is not kept.
const CACHE_LIMIT = 256;
const sharedReads = <T>() => {
    const cache = new Map<string, Promise<T>>();
    return (key: string, read: () => Promise<T>): Promise<T> => {
        const reading = cache.get(key) ?? read();
        cache.delete(key);
        cache.set(key, reading);
        reading.catch(() => {
            if (cache.get(key) === reading) {
                cache.delete(key);
            }
        });
        for (const oldest of [...cache.keys()].slice(0, Math.max(0, cache.size - CACHE_LIMIT))) {
            cache.delete(oldest);
        }
        return reading;
    };
};
const costs = sharedReads<number>();
const folders = sharedReads<readonly { readonly path: string; readonly bytes: number }[]>();

export const checkoutCost = (dir: string, sha: string, git: GitRunner = defaultGit, cone?: readonly string[]): Promise<number> => {
    const normalizedCone = cone === undefined ? undefined : [...new Set(cone)].sort();
    const key = `${dir}\0${sha}\0${normalizedCone === undefined ? "*" : normalizedCone.join("\0")}`;
    return costs(key, async () => {
        if (normalizedCone === undefined) {
            return blobBytes((await git(dir, [...LS_TREE_ARGS, sha])).stdout);
        }
        const root = blobBytes((await git(dir, ["ls-tree", "--full-tree", "--format=%(objecttype) %(objectsize)", sha])).stdout);
        const scoped = normalizedCone.length === 0 ? 0 : blobBytes((await git(dir, [...LS_TREE_ARGS, sha, "--", ...normalizedCone])).stdout);
        return root + scoped;
    });
};

const treeEntries = async (dir: string, tree: string, git: GitRunner): Promise<readonly { readonly type: string; readonly name: string }[]> => {
    const { stdout } = await git(dir, ["ls-tree", "-z", tree]);
    return stdout.split("\0").filter(Boolean).flatMap((row) => {
        const match = /^\d+ (\w+) [0-9a-f]+\t([\s\S]*)$/.exec(row);
        return match === null ? [] : [{ type: match[1] ?? "", name: match[2] ?? "" }];
    });
};

const pathBytes = async (dir: string, sha: string, path: string, git: GitRunner): Promise<number> =>
    blobBytes((await git(dir, [...LS_TREE_ARGS, sha, "--", path])).stdout);

/** Largest top-level folders, plus their immediate children under the largest one; tree listings are shallow. */
export const largestCheckoutFolders = (dir: string, sha: string, git: GitRunner = defaultGit): Promise<readonly { readonly path: string; readonly bytes: number }[]> =>
    folders(`${dir}\0${sha}`, async () => {
        const sized = async (tree: string, prefix: string) =>
            Promise.all(
                (await treeEntries(dir, tree, git)).filter(({ type }) => type === "tree").map(async ({ name }) => {
                    const path = `${prefix}${name}`;
                    return { path, bytes: await pathBytes(dir, sha, path, git) };
                }),
            );
        const [largest, ...others] = (await sized(sha, "")).toSorted((left, right) => right.bytes - left.bytes);
        if (largest === undefined) {
            return [];
        }
        const deeper = await sized(`${sha}:${largest.path}`, `${largest.path}/`);
        return [...(deeper.length === 0 ? [largest] : deeper), ...others].toSorted((left, right) => right.bytes - left.bytes).slice(0, 3);
    });
