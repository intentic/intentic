import { STATE_DIR } from "@intentic/constants";

// The artifacts folder: where agents leave what they made for a reader (reports, screenshots, pages). One folder for
// every copy of the workspace, so a path in it names the same file whichever copy it was written in.

/** Workspace-relative, with its trailing slash. */
export const ARTIFACTS_DIR = `${STATE_DIR}/records/artifacts/`;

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
