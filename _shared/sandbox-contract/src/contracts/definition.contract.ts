import { procedure } from "../protocol/route-meta.js";
import { DefinitionExportSchema, WorkspacePublishResultSchema, WorkspacePublishSchema, WorkspaceRemoteSchema } from "../state/definition.js";

// The definition, outbound: `sandbox.toml` derived, and the workspace repo it names. The diff takes the document itself as
// its body and stays a raw route (`POST /definition/diff`).
export const definitionContract = {
    view: procedure
        .route({
            method: "GET",
            path: "/definition",
            summary: "This sandbox written down as a file",
            description:
                "The `sandbox.toml` another sandbox can be made from: the repositories, the image's additions, the settings and what is connected, by name. It never holds a secret, and says what it had to leave out.",
        })
        .output(DefinitionExportSchema),
    workspace: procedure
        .route({
            method: "GET",
            path: "/definition/workspace",
            summary: "Where the workspace itself is kept",
            description: "The git remote the workspace's own files are pushed to, or that there is none, and the git hosts connected here one could be made on.",
        })
        .output(WorkspaceRemoteSchema),
    publishWorkspace: procedure
        .meta({ agent: "card" })
        .route({
            method: "POST",
            path: "/definition/workspace/publish",
            summary: "Push the workspace to a git remote",
            description: "Creates a private repository on a connected git host, or takes the remote you name, and pushes the workspace to it.",
        })
        .input(WorkspacePublishSchema)
        .output(WorkspacePublishResultSchema),
};
