import type { GitHost } from "../capabilities/cli/git-access.js";

// A refusal the person publishing the workspace can act on, said in words.
export class WorkspaceRemoteError extends Error {}

export interface ForgeProject {
    // Workspace repo dir ("root" for the workspace repo itself); the id triggers and the view join on.
    readonly repo: string;
    // owner/name (github) or the full namespaced path (gitlab); what the provider API addresses.
    readonly project: string;
    // The connected account serving this repo's host: provider, hostname, REST base, token.
    readonly account: GitHost;
}

// Where people read an account's forge: a GitLab's own address with its scheme, port and any path it is served under.
export const webBase = (account: Pick<GitHost, "provider" | "host" | "apiBase">): string =>
    account.provider === "github" ? `https://${account.host}` : account.apiBase.replace(/\/api\/v4$/u, "");

export const projectPage = (project: Pick<ForgeProject, "account" | "project">): string => `${webBase(project.account)}/${project.project}`;
