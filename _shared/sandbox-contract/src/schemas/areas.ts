import { z } from "zod";
import { foldPath, isSandboxPath } from "../policy/fence-paths.js";
import { entryId } from "./internal.js";
import { RevisionSchema, STALE_WRITE } from "./revisions.js";

// A named part of the workspace: the unit a person's reach is granted in. Named rather than listed per member because
// a folder list on every row makes each new folder an edit per member, and two rows meant to see the same thing drift
// apart the first time one is updated and the other isn't.
// An area is not a credential and holds none; what it holds is a decision about who sees which folders, which is why
// the file is tracked and a change to it shows up in review.

// Workspace-relative, forward-slash, no climb. Checked rather than rewritten: a transform here would make the route's
// wire shape inexpressible, and two builds compare surfaces by that shape. The route folds what it writes instead, so
// two spellings of one folder still cannot make two entries.
export const AreaFolderSchema = z
    .string()
    .min(1)
    .max(200)
    .refine((raw) => (foldPath(raw) ?? "") !== "", {
        message: "a folder is workspace-relative and inside the workspace; the workspace root is what naming no area already means",
    })
    // A fence is what a writer's every file route refuses on, so an area naming the control plane would be the one way
    // a grant below maintainer could reach the config that decides what agents may do, or publish to the internet.
    .refine((raw) => !isSandboxPath(raw), {
        message: "an area cannot name the sandbox's own configuration or its public outbox",
    });

export const AreaSchema = z.object({
    id: entryId.describe("The area's id, the name a member row points at."),
    label: z.string().max(60).optional().describe("What to call it on screen. Absent falls back to the id, which somebody chose anyway."),
    brief: z
        .string()
        .max(200)
        .optional()
        .describe("What this part of the workspace is, in one line, so whoever grants it can tell what they are handing over."),
    folders: z
        .array(AreaFolderSchema)
        .min(1)
        .max(50)
        .describe(
            "The folders it admits, workspace-relative. At least one: an area naming nothing would be a grant with no reader, and the way to grant everything is to name no area at all.",
        ),
});
export type Area = z.infer<typeof AreaSchema>;

export const AreasListSchema = z.object({
    areas: z
        .array(
            AreaSchema.extend({
                revision: RevisionSchema.optional().describe("The revision the area is stored at: a save made from this copy names it. Absent from a sandbox that keeps none."),
            }),
        )
        .describe("Every named part of the workspace this sandbox grants access in."),
});
export type AreasList = z.infer<typeof AreasListSchema>;

// A save of the whole area (schemas/revisions.ts): the area, and the revision of it the save was made from.
export const AreaWriteSchema = AreaSchema.extend({
    revision: RevisionSchema.optional().describe(
        "The revision of the area this save was made from (`areas.list`). When the area has moved since, nothing is written and the refusal carries it as it now stands. Leave it out to write the area whatever it holds, as a save always did.",
    ),
});
export type AreaWrite = z.infer<typeof AreaWriteSchema>;
// What a save made from an area that has moved since is refused with (409): the area now, or none once it was removed.
export const AreaConflictSchema = z.object({
    reason: z.literal(STALE_WRITE),
    current: AreaSchema.extend({ revision: RevisionSchema })
        .optional()
        .describe("The area as it is stored now, at its revision: move the change onto it and save again. Absent when the area has been removed since."),
});
export type AreaConflict = z.infer<typeof AreaConflictSchema>;

export const AreaIdParamSchema = z.object({ id: entryId.describe("Which area.") });
