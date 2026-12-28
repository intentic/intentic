import { fenceAllows, type Fence, foldPath } from "@intentic/sandbox-contract/policy/fence-paths";
import { isLockedWorkspacePath, SEARCHABLE_STATE_PATHS } from "@intentic/sandbox-contract/state/workspace-state";
import { ARTIFACTS_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import { STATE_DIR } from "@intentic/constants";
import { REFERENCE_DIR } from "@intentic/workspace-ignore";
import { isPrivateFileName } from "../../workspace/layout/git-layout.js";
import { resolveRealWithin } from "../../workspace/files/workspace-files-paths.js";

/* WHAT A RUNNER'S TURN MAY BRING OVER, AND WHERE IT IS HERE (2026-12-28). A runner's copy of the workspace is what git
   carries; everything else stays on this sandbox: the reference shelf, the artifacts folder, files nobody committed,
   another conversation's checkout. A turn running here reads all of those from its own filesystem, so a turn of the same
   conversation placed on a runner may ask for them by the same paths, less what a runner is never given: this sandbox's
   keys and configuration (the state folder but for what a search here surfaces and the artifacts), a file that holds
   keys by its name, and a repository's own git dir outside the shelf, which the git door carries.

   A path is judged as it is spelled and again as it really lands on disk, so a link leads nowhere a spelling could not. */

export interface BringSource {
    // The entry on disk, links resolved.
    readonly real: string;
    // On the reference shelf, where a clone comes with its own `.git`.
    readonly shelf: boolean;
}

type SourceVerdict = { readonly ok: true; readonly source: BringSource } | { readonly ok: false; readonly status: 403 | 404; readonly why: string };

interface SourceDeps {
    readonly workspaceRoot: string;
    // Where conversations' checkouts are, one folder each, named as `agents show` prints them.
    readonly worktreesRoot: string;
    // The folders the asking conversation is held to; undefined for the whole workspace.
    readonly fence: Fence;
    // Whether the asking conversation may read this one's record.
    readonly reads: (conversationId: string) => boolean;
}

const GIT_DIR = ".git";

const inside = (folder: string, path: string): boolean => {
    const base = folder.replace(/\/$/, "");
    return path === base || path.startsWith(`${base}/`);
};

// The state folder's own files a turn may read here: what a search surfaces (staged documents, approvals, skills), and
// what turns left for a person.
const readableState = (path: string): boolean => inside(ARTIFACTS_DIR, path) || SEARCHABLE_STATE_PATHS.some((allowed) => inside(allowed, path));

const onShelf = (path: string): boolean => inside(REFERENCE_DIR, path);

// Why a workspace path is not handed over, or undefined when it is.
const refusedPath = (path: string, fence: Fence): string | undefined => {
    if (!fenceAllows(fence, path)) {
        return "it is outside the folders this conversation is limited to";
    }
    if (isLockedWorkspacePath(path) || (inside(STATE_DIR, path) && !readableState(path))) {
        return "it is the sandbox's own configuration or keys, which a runner is never given";
    }
    if (!onShelf(path) && path.split("/").includes(GIT_DIR)) {
        return "it is a repository's own git data, which a runner fetches through git";
    }
    if (isPrivateFileName(path.slice(path.lastIndexOf("/") + 1))) {
        return "a file of that name holds keys, and a runner is never given any: if the work needs a value of it, ask the owner";
    }
    return undefined;
};

const refuse = (asked: string, why: string): SourceVerdict => ({ ok: false, status: 403, why: `${asked} is not handed to a runner: ${why}.` });
const missing = (asked: string, why: string): SourceVerdict => ({ ok: false, status: 404, why: `${asked}: ${why}` });

const workspaceSource = async (deps: SourceDeps, asked: string): Promise<SourceVerdict> => {
    const path = foldPath(asked);
    if (path === undefined || path === "") {
        return refuse(asked, "name a file or folder inside the workspace");
    }
    const refused = refusedPath(path, deps.fence);
    if (refused !== undefined) {
        return refuse(asked, refused);
    }
    const found = await resolveRealWithin(deps.workspaceRoot, path);
    if (found === undefined) {
        return refuse(asked, "it leads outside the workspace");
    }
    const really = refusedPath(found.realRel, deps.fence);
    return really === undefined ? { ok: true, source: { real: found.real, shelf: onShelf(found.realRel) } } : refuse(asked, really);
};

// Another conversation's checkout, as `agents show` names it: read where that conversation's record is.
const checkoutSource = async (deps: SourceDeps, asked: string): Promise<SourceVerdict> => {
    const [conversation = "", ...rest] = (foldPath(asked.slice(deps.worktreesRoot.length + 1)) ?? "").split("/");
    const path = rest.join("/");
    if (conversation === "" || !deps.reads(conversation)) {
        return missing(asked, "no conversation this one may read has a checkout there");
    }
    if (path === "") {
        return refuse(asked, "that is a whole checkout, so name the file or folder you need in it");
    }
    const refused = refusedPath(path, deps.fence) ?? (inside(REFERENCE_DIR, path) ? `the shelf is one for every conversation, so ask for ${path}` : undefined);
    if (refused !== undefined) {
        return refuse(asked, refused);
    }
    const found = await resolveRealWithin(`${deps.worktreesRoot}/${conversation}`, path);
    if (found === undefined) {
        return refuse(asked, "it leads outside that checkout");
    }
    const really = refusedPath(found.realRel, deps.fence);
    return really === undefined ? { ok: true, source: { real: found.real, shelf: false } } : refuse(asked, really);
};

/** Where an asked path is on this sandbox, or why it is not handed over. Whether anything is there is the caller's. */
export const bringSource = (deps: SourceDeps, asked: string): Promise<SourceVerdict> => {
    if (asked.startsWith(`${deps.worktreesRoot}/`)) {
        return checkoutSource(deps, asked);
    }
    return asked.startsWith("/")
        ? Promise.resolve(refuse(asked, `only the workspace and conversations' checkouts (${deps.worktreesRoot}/<id>/…) are`))
        : workspaceSource(deps, asked);
};
