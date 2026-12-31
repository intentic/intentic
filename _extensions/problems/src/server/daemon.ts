import type { ExtensionServerApi } from "@intentic/extension-api";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { PostHogConnection } from "./posthog/client.js";

/* WHAT THE BACKEND ASKS THE DAEMON, each route declared in the manifest's `permissions.daemon`: the connections of this
   extension's own cards and their credentials (served to it alone), the workspace's repositories, and the conversations
   its agents run in. Everything else reads the daemon through this alone, save the agents it puts on findings
   (`api.problems`), so a test stands one in. */

// The provider the PostHog card and this extension's listener share.
export const POSTHOG_PROVIDER = `posthog`;
const FEED_PROVIDER = `problem-feed`;

export interface FeedConnection {
    readonly id: string;
    readonly url: string;
    readonly key: string;
}

export interface ProblemsDaemon {
    // The ids of the PostHog connections on the Connections page.
    readonly postHogConnections: () => Promise<readonly string[]>;
    readonly postHogConnection: (id: string) => Promise<PostHogConnection>;
    // The problem feeds on the Connections page.
    readonly feeds: () => Promise<readonly FeedConnection[]>;
    readonly repos: () => Promise<readonly string[]>;
    readonly roster: () => Promise<readonly AgentSummary[]>;
}

export const daemonOf = ({ rpc }: Pick<ExtensionServerApi["daemon"], "rpc">): ProblemsDaemon => {
    const connected = async (provider: string): Promise<string[]> =>
        (await rpc.capabilities.list()).capabilities.filter(({ kind, config }) => kind === `cli` && config[`provider`] === provider).map(({ id }) => id);
    // One card's fields as text, absent as empty.
    const fieldsOf = async (id: string): Promise<(key: string) => string> => {
        const { config } = await rpc.capabilities.connection({ id });
        return (key) => String(config[key] ?? ``);
    };
    return {
        postHogConnections: () => connected(POSTHOG_PROVIDER),
        postHogConnection: async (id) => {
            const field = await fieldsOf(id);
            return { id, host: field(`host`), apiKey: field(`apiKey`), projectId: field(`projectId`) };
        },
        feeds: async () =>
            Promise.all(
                (await connected(FEED_PROVIDER)).map(async (id) => {
                    const field = await fieldsOf(id);
                    return { id, url: field(`url`), key: field(`key`) };
                }),
            ),
        repos: async () => (await rpc.workspace.repos()).repos,
        roster: async () => (await rpc.agents.list()).agents,
    };
};
