import { definitionContract } from "@intentic/sandbox-contract/contracts/definition.contract";
import { implement, ORPCError } from "@orpc/server";
import { ensureMaintainer, ownerDenied } from "../auth/owner-gates.js";
import type { Services } from "../composition.js";
import type { OrpcContext } from "../app-env.js";
import { createDefinitions } from "./apply-definition.js";
import { DefinitionFormatError } from "./definition.js";
import { publishWorkspace, workspaceRemote } from "./workspace-repo.js";
import { GitlabProjectError, WorkspaceRemoteError } from "../forge/projects.js";
import { defineRawRoutes } from "../http/raw-route-server.js";

// Outbound definition (sandbox.toml); definition.ts covers the bundle half. Owner-gated: derive and diff only read;
// publish creates a private repo on a connected git host and pushes /work to it.

export const createDefinitionRoutes = (services: Services) => {
    const i = implement(definitionContract).$context<OrpcContext>();
    return {
        view: i.view.handler(async ({ context }) => {
            await ensureMaintainer(services, context.headers);
            return createDefinitions(services).derive();
        }),
        workspace: i.workspace.handler(async ({ context }) => {
            await ensureMaintainer(services, context.headers);
            return workspaceRemote(services);
        }),
        publishWorkspace: i.publishWorkspace.handler(async ({ input, context }) => {
            await ensureMaintainer(services, context.headers);
            try {
                return await publishWorkspace(services, input);
            } catch (error) {
                // Owner-actionable failures (already published, no host, refused create, rejected push), not breakage.
                if (error instanceof WorkspaceRemoteError || error instanceof GitlabProjectError) {
                    throw new ORPCError("CONFLICT", { message: error.message });
                }
                throw error;
            }
        }),
    };
};

// Where this sandbox stands against a definition, which is the request's body as written: a document, not JSON.
export const definitionRawRoutes = defineRawRoutes((services: Services) => ({
    "POST /definition/diff": async (c) => {
        const denied = await ownerDenied(services, c);
        if (denied !== undefined) {
            return denied;
        }
        try {
            return c.json(await createDefinitions(services).diff(await c.req.text()));
        } catch (error) {
            if (error instanceof DefinitionFormatError) {
                return c.json({ error: error.message }, 400);
            }
            throw error;
        }
    },
}));
