import { basename } from "node:path";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { ARTIFACTS_DIR, SHOWN_DIR } from "@intentic/sandbox-contract/text/files/artifacts-dir";
import type { Logger } from "pino";
import { folderOf } from "../../sessions/conversation-purge.js";
import { keepArtifactCopy, readArtifact, sha256Of, withPicturesPlaced } from "../../workspace/files/stored/stored-artifacts.js";

/* THE PICTURES A TURN'S TOOLS SHOWED, KEPT FOR ITS TRANSCRIPT (2026-12-26). A card names its picture by path, and the
   artifacts folder is one every conversation tidies: agents `rm` their screenshots before they answer, often by a glob
   that takes a neighbour's too. Of 1,700 pictures shown in two and a half days, 638 were gone, so a finished turn ended
   on a strip of "No longer available" (rabbit-4zw7). Each card now names a copy of the conversation's own, taken before
   the card goes on, so before the agent can act on having seen it. The copy sits under its digest: the same file read
   twice is one copy, a screenshot retaken under its name is two, and both keep the name the agent gave them. The copies
   go with the conversation (sessions/conversation-purge.ts) or by the screenshots' own age (retention/). */

export interface ShownPicturesDeps {
    readonly workspace: { readonly root: string };
    readonly logger: Pick<Logger, "warn">;
}

// Folders whose files nobody tidies away: people's uploads, pages, copies already taken, and pictures a model was asked for.
const KEPT_ALREADY = [SHOWN_DIR, ...["attachments/", "pages/", "runner/", "imagegen/"].map((folder) => `${ARTIFACTS_DIR}${folder}`)];

const DIGEST_CHARS = 16;

// Where one picture's copy is filed; its own path where it needs none, or none could be taken.
const keepShown = async ({ workspace, logger }: ShownPicturesDeps, conversationId: string, path: string): Promise<string> => {
    if (!path.startsWith(ARTIFACTS_DIR) || KEPT_ALREADY.some((folder) => path.startsWith(folder))) {
        return path;
    }
    try {
        const read = await readArtifact(workspace.root, path);
        if (read.kind !== "file") {
            return path;
        }
        const copy = `${SHOWN_DIR}${folderOf(conversationId)}/${sha256Of(read.bytes).slice(0, DIGEST_CHARS)}/${basename(path)}`;
        return (await keepArtifactCopy(workspace.root, copy, read.bytes)) ?? path;
    } catch (error) {
        logger.warn({ err: error, conversationId, path }, "shown pictures: a picture could not be kept, so its card names the file itself");
        return path;
    }
};

/**
 * A turn's frames, each picture a card shows named by the conversation's own copy of it. `drawn`: this frame's card was
 * drawn before, its pictures kept with it (agent/run/held).
 */
export async function* withShownPicturesKept(
    deps: ShownPicturesDeps,
    conversationId: string,
    frames: AsyncIterable<AgentEvent>,
    drawn: () => boolean = () => false,
): AsyncGenerator<AgentEvent> {
    for await (const event of frames) {
        yield drawn() ? event : await withPicturesPlaced(event, (path) => keepShown(deps, conversationId, path));
    }
}
