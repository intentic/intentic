import type { ExtensionServerApi } from "@intentic/extension-api";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { PostHogConnection } from "./posthog.js";

/* WHAT THE BACKEND ASKS THE DAEMON, each route declared in the manifest's `permissions.daemon`: which PostHog
   connections exist and their credentials (served only to the extension contributing the PostHog card), the workspace's
   repositories and the conversations its fix agents run in. Everything else reads the daemon through this alone, save
   the agents it puts on findings (`api.problems`), so a test stands one in. */

export interface HealthDaemon {
    // The ids of the PostHog connections on the Connections page.
    readonly postHogConnections: () => Promise<readonly string[]>;
    readonly connection: (id: string) => Promise<PostHogConnection>;
    readonly repos: () => Promise<readonly string[]>;
    readonly roster: () => Promise<readonly AgentSummary[]>;
}

// The provider this extension's listener and the PostHog card share.
export const POSTHOG_PROVIDER = `posthog`;

const stringOf = (config: Readonly<Record<string, string | number | boolean>>, key: string): string => {
    const value = config[key];
    return value === undefined ? `` : String(value);
};

export const daemonOf = ({ rpc }: Pick<ExtensionServerApi["daemon"], "rpc">): HealthDaemon => ({
    postHogConnections: async () =>
        (await rpc.capabilities.list()).capabilities
            .filter((capability) => capability.kind === `cli` && capability.config[`provider`] === POSTHOG_PROVIDER)
            .map((capability) => capability.id),
    connection: async (id) => {
        const { config } = await rpc.capabilities.connection({ id });
        return { id, host: stringOf(config, `host`), apiKey: stringOf(config, `apiKey`), projectId: stringOf(config, `projectId`) };
    },
    repos: async () => (await rpc.workspace.repos()).repos,
    roster: async () => (await rpc.agents.list()).agents,
});
