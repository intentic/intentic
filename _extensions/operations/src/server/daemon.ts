import type { ExtensionServerApi } from "@intentic/extension-api";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";

/* WHAT THE BACKEND ASKS THE DAEMON, each route declared in the manifest's `permissions.daemon`. */

const FEED_PROVIDER = `problem-feed`;

export interface FeedConnection {
    readonly id: string;
    readonly url: string;
    readonly key: string;
}

export interface OperationsDaemon {
    // The problem feeds on the Connections page.
    readonly feeds: () => Promise<readonly FeedConnection[]>;
    readonly repos: () => Promise<readonly string[]>;
    readonly roster: () => Promise<readonly AgentSummary[]>;
}

export const daemonOf = ({ rpc }: Pick<ExtensionServerApi["daemon"], "rpc">): OperationsDaemon => ({
    feeds: async () => {
        const { capabilities } = await rpc.capabilities.list();
        const ids = capabilities.filter(({ kind, config }) => kind === `cli` && config[`provider`] === FEED_PROVIDER).map(({ id }) => id);
        return Promise.all(
            ids.map(async (id) => {
                const { config } = await rpc.capabilities.connection({ id });
                return { id, url: String(config[`url`] ?? ``), key: String(config[`key`] ?? ``) };
            }),
        );
    },
    repos: async () => (await rpc.workspace.repos()).repos,
    roster: async () => (await rpc.agents.list()).agents,
});
