import { errorMessage } from "@intentic/base/errors";
import { defaultGit } from "@intentic/base/git";
import type { ApprovalMaker, ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { provenanceOf, visibleTo } from "../auth/fleet-scope.js";
import type { Services } from "../composition.js";
import { sharedTitleOf } from "../conversations/seal/seal-family.js";
import { CONVERSATION_TRAILER } from "../git-identity.js";
import { opt } from "../opt.js";
import { approvalsDocument } from "./approvals-store.js";

/* WHICH CONVERSATION PREPARED EACH ITEM (2026-12-30). An item reaches the queue with its conversation's work, in a commit that
   names it (git-identity.ts), so git already knows, for the items filed before anybody asked too. Read off there, never out
   of the item: an agent writes that file, and a name in it could be any conversation's. */

// Past anything still worth a look back, and what bounds the walk in a workspace with a long history.
const LOOK_BACK = "1 year ago";

// The conversation each item's file was last added by, by its path; undefined where the commit names none (the owner's own
// edit) or the file was removed since, so an earlier item of the same name never lends this one its maker.
const addedBy = async (dir: string): Promise<ReadonlyMap<string, { readonly added: boolean; readonly by: string | undefined }>> => {
    const { stdout } = await defaultGit(dir, [
        "log",
        `--since=${LOOK_BACK}`,
        "--no-renames",
        "--diff-filter=AD",
        "--name-status",
        `--format=%x1e%(trailers:key=${CONVERSATION_TRAILER},valueonly,separator=%x2c)`,
        "--",
        approvalsDocument.path,
    ]);
    const files = new Map<string, { added: boolean; by: string | undefined }>();
    for (const record of stdout.split("\x1e")) {
        const [ids = "", ...changes] = record.split("\n");
        const by = ids.split(",").findLast((id) => id.trim() !== "")?.trim();
        for (const change of changes) {
            const [status, path] = change.split("\t");
            // Newest first, so the first word on a file is the last.
            if (path !== undefined && !files.has(path)) {
                files.set(path, { added: status === "A", by });
            }
        }
    }
    return files;
};

/** The conversation that prepared each item, by the item's id: only where one did, still has a record, and is one `reader` may read. */
export const approvalMakers = async (
    { agentWorktrees, agentOrigins, agents, logger }: Pick<Services, "agentWorktrees" | "agentOrigins" | "agents" | "logger">,
    items: readonly ApprovalSummary[],
    reader: Parameters<typeof visibleTo>[0],
): Promise<Record<string, ApprovalMaker>> => {
    if (items.length === 0) {
        return {};
    }
    const pathOf = ({ id }: ApprovalSummary): string => `${approvalsDocument.path.replace(/\/$/, "")}/${id}.json`;
    const makerOf = new Map<string, string | undefined>();
    try {
        const dir = agentWorktrees.mainDir("root");
        const files = await addedBy(dir);
        const pending = items.filter((item) => files.get(pathOf(item))?.added !== true);
        // Landed and not committed yet: the land's own claim on the file, whose oldest is who brought it.
        const claims = pending.length === 0 ? {} : await agentOrigins.forRepo("root", dir);
        for (const item of items) {
            const path = pathOf(item);
            makerOf.set(item.id, pending.includes(item) ? claims[path]?.at(-1) : files.get(path)?.by);
        }
    } catch (error) {
        // A workspace git cannot read says nothing of who made what; the queue is listed all the same.
        logger.debug({ err: errorMessage(error) }, "approvals: who prepared the items could not be read");
    }
    return Object.fromEntries(
        items.flatMap((item): (readonly [string, ApprovalMaker])[] => {
            const id = makerOf.get(item.id);
            const entry = id === undefined ? undefined : agents.entry(id);
            return entry === undefined || !visibleTo(reader, provenanceOf(entry)) ? [] : [[item.id, { conversationId: entry.id, ...opt("title", sharedTitleOf(entry)) }]];
        }),
    );
};
