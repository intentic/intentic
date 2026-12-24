import { constants } from "node:fs";
import { mkdir, open, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { insideRel } from "@intentic/base/contained";
import { stateRelPath } from "../../../state-paths.js";

// Where a picture a model made is filed, whoever made it: Codex's own tool (runtimes/codex/codex-image-artifacts.ts) or
// a model on a connection (connected-picture.ts). One folder under the workspace root, so a picture outlives the worktree
// it was asked from and every conversation reads it at the same path.

/** The folder every picture is filed in, workspace-relative. */
export const IMAGEGEN = stateRelPath(".intentic/records/artifacts/", "imagegen");

/** The most one picture may weigh. */
export const MAX_IMAGE_BYTES = 32 * 1024 * 1024;

/** Files a picture as `filename` in the imagegen folder, over one of that name; answers its workspace-relative path. */
export const savePicture = async (workspaceRoot: string, filename: string, bytes: Uint8Array): Promise<string> => {
    const outputDir = join(workspaceRoot, IMAGEGEN);
    await mkdir(outputDir, { recursive: true });
    const realOutputDir = await realpath(outputDir);
    if ((insideRel(await realpath(workspaceRoot), realOutputDir) ?? "") === "") {
        throw new Error("The picture output directory is outside the workspace");
    }
    const file = await open(`${realOutputDir}${sep}${filename}`, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
    try {
        await file.writeFile(bytes);
    } finally {
        await file.close();
    }
    return relative(workspaceRoot, `${outputDir}${sep}${filename}`).split(sep).join("/");
};
