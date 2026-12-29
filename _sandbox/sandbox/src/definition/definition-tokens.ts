import type { NeedsAction } from "@intentic/sandbox-contract/policy/needs-action";
import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { SandboxDefinition } from "@intentic/sandbox-contract/state/definition";
import { heldHeaders, publicAddress, publicHeaders } from "../endpoints/address-credentials.js";

// The credentials typed into a field that is not a credential's: a sign-in inside a git remote or a server's address, a
// key in its query, an auth header among a model endpoint's extra ones (endpoints/address-credentials.ts tells them). A
// definition is safe to publish, so each is left out of it and said; the sandbox itself keeps them where they are.

const publicConnection = (capability: Capability): { capability: Capability; omitted: NeedsAction[] } => {
    const config: Record<string, unknown> = { ...capability.config };
    const went: string[] = [];
    const headers = capability.kind === "endpoint" ? (capability.config.headers ?? "") : "";
    const held = heldHeaders(headers);
    if (held !== undefined) {
        const kept = publicHeaders(headers);
        if (kept === "") {
            delete config["headers"];
        } else {
            config["headers"] = kept;
        }
        went.push(held);
    }
    for (const [key, value] of Object.entries(config)) {
        if (key !== "headers" && typeof value === "string" && publicAddress(value) !== value) {
            config[key] = publicAddress(value);
            went.push(`the sign-in or key inside its ${key}`);
        }
    }
    if (went.length === 0) {
        return { capability, omitted: [] };
    }
    return {
        // SAFETY: the same kind's config, with an address still an address and the optional headers shorter or gone.
        capability: { ...capability, config } as Capability,
        omitted: [
            {
                subject: `Connection ${capability.id}`,
                detail: `It travels without ${went.join(" and ")}, which can hold a credential, and a definition never carries one. Enter that again on the Connections page.`,
            },
        ],
    };
};

const publicRemote = <Reference extends { readonly remote: string }>(subject: string, found: Reference): { found: Reference; omitted: NeedsAction[] } => {
    const remote = publicAddress(found.remote);
    return remote === found.remote
        ? { found, omitted: [] }
        : {
              found: { ...found, remote },
              omitted: [
                  {
                      subject,
                      detail: `Its remote held a sign-in, which a definition never carries. Sign in to ${URL.parse(remote)?.host || "its host"} on the target before bringing this in.`,
                  },
              ],
          };
};

/** A definition without the credentials its remotes, addresses and extra headers held, and a line for each entry that lost one. */
export const withoutTokens = (definition: SandboxDefinition): { definition: SandboxDefinition; omitted: NeedsAction[] } => {
    const workspace = definition.workspace === undefined ? undefined : publicRemote("The workspace itself", definition.workspace);
    const repositories = definition.repositories.map((repo) => publicRemote(`Repository ${repo.id}`, repo));
    const connections = definition.capabilities.map(publicConnection);
    return {
        definition: {
            ...definition,
            ...(workspace === undefined ? {} : { workspace: workspace.found }),
            repositories: repositories.map(({ found }) => found),
            capabilities: connections.map(({ capability }) => capability),
        },
        omitted: [...(workspace?.omitted ?? []), ...repositories.flatMap(({ omitted }) => omitted), ...connections.flatMap(({ omitted }) => omitted)],
    };
};
