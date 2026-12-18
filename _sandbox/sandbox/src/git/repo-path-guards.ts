import { isControlPlanePath, isReviewableStatePath, resolveRepoPath, resolveWithin, type WorkspacePath } from "../workspace/files/workspace-files-paths.js";

// The floors every route that names a file in a repository stands on (git.routes.ts, changes/diff-locate.ts): the path
// stays inside the repo dir and out of the control plane (asked of `root`, the repo dir unless named; for `root` that
// dir is the workspace). Anything read or written off disk is asked as it really lands too (resolveRepoPath), since an
// agent writes these folders and a folder link it left would otherwise lead the read or the write out of them. A side
// read out of git (a blob) never looks at the disk, so it is asked as spelled: a folder replaced by a link since that
// commit must not hide what the commit changed there. Each caller refuses in its own vocabulary.

export type Refusal = "outside" | "controlPlane";

export const repoPathGuards = (refuse: (why: Refusal) => never) => {
    const inside = (resolved: WorkspacePath): string => (resolved.kind === "inside" ? resolved.path : refuse(resolved.kind));
    return {
        // The file itself, read or written: a link at the name is followed, to somewhere inside as well.
        file: async (dir: string, path: string, root = dir): Promise<string> => inside(await resolveRepoPath(dir, path, { root })),
        // A diff's working side as text, which shows a link at the name as its own text and so leaves it unfollowed, with
        // the carve-out for a tracked, `versioned` control-plane entry (capabilities.json) so its diff isn't 404'd.
        diff: async (dir: string, path: string, root = dir): Promise<string> =>
            inside(await resolveRepoPath(dir, path, { root, entry: true, reviewable: true })),
        // A diff's working side as bytes, opened through a link at the name, with the same carve-out.
        diffBytes: async (dir: string, path: string, root = dir): Promise<string> => inside(await resolveRepoPath(dir, path, { root, reviewable: true })),
        // A side read out of git: as spelled, with the same carve-out.
        blob: (dir: string, path: string, root = dir): string => {
            const target = resolveWithin(dir, path);
            if (target === undefined) {
                return refuse("outside");
            }
            return isControlPlanePath(root, target) && !isReviewableStatePath(root, target) ? refuse("controlPlane") : target;
        },
    };
};
