import { STATE_DIR } from "@intentic/constants";

// The artifacts folder: where agents leave what they made for a reader (reports, screenshots, pages). One folder for
// every copy of the workspace, so a path in it names the same file whichever copy it was written in.

/** Workspace-relative, with its trailing slash. */
export const ARTIFACTS_DIR = `${STATE_DIR}/records/artifacts/`;

/** The sandbox's own copies of the pictures each conversation's tools showed, a folder per conversation, with its slash. */
export const SHOWN_DIR = `${ARTIFACTS_DIR}shown/`;

// The folders in it the sandbox files things in by itself: what browsers it drives wrote down, people's uploads, the pages
// a chat already draws, its copies of pictures shown, subagents' reports to the agent that sent them, the runs of loops
// and acceptance checks, which have views of their own. Everything else there an agent made and named.
const FILED_BY_SANDBOX = [
    SHOWN_DIR,
    ...["browser/", "attachments/", "pages/", "subagents/", "runner/", "loops/", "acceptance/"].map((folder) => `${ARTIFACTS_DIR}${folder}`),
];

/** Whether a workspace path in the artifacts folder is one the sandbox filed there itself, rather than an agent. */
export const isFiledArtifact = (path: string): boolean => FILED_BY_SANDBOX.some((folder) => path.startsWith(folder));

/** Whether a workspace path is a file an agent left in the artifacts folder. */
export const isLeftArtifact = (path: string): boolean => path.startsWith(ARTIFACTS_DIR) && path.length > ARTIFACTS_DIR.length && !isFiledArtifact(path);

/**
 * The root-relative path of what a reference spells out in the artifacts folder, whichever copy's root it was written
 * from (`/work/…`, a conversation's own checkout, or none) and without a closing slash; undefined for one that does not
 * spell the folder out. Such a reference means that file and no other.
 */
export const artifactPathOf = (reference: string): string | undefined => {
    const written = reference.replaceAll("\\", "/").replace(/^\.\//, "");
    const at = `/${written}`.indexOf(`/${ARTIFACTS_DIR}`);
    // A relative path with a folder in front is a nested repo's own state, ordinary content.
    if (at === -1 || (at > 0 && !written.startsWith("/"))) {
        return undefined;
    }
    const segments = written.slice(at).split("/").filter((segment) => segment !== "" && segment !== ".");
    const path = segments.join("/");
    return segments.includes("..") || !path.startsWith(ARTIFACTS_DIR) ? undefined : path;
};

/**
 * What a reference names as a path from the artifacts folder, as an agent that has been working there writes it, however
 * much of the way there it says (`artifacts/blood-port/cut-over.md`, `blood-port/cut-over.md`).
 */
export const pathInArtifacts = (reference: string): string => {
    const spelled = artifactPathOf(reference);
    return spelled === undefined
        ? reference
              .replace(/^\.\//, "")
              .replace(/^(?:records\/)?artifacts\//, "")
              .replace(/\/+$/, "")
        : spelled.slice(ARTIFACTS_DIR.length);
};
