import type {
    ForgeAlertsResponse,
    ForgeFileParam,
    ForgeItemKind,
    ForgeItemResponse,
    ForgeItemsResponse,
    ForgeMergeResponse,
} from "@intentic/sandbox-contract/schemas/forge";
import type { FileDiff } from "@intentic/sandbox-contract/schemas/history";
import type { GitHost } from "../../capabilities/cli/git-access.js";
import { cooledItems } from "../forge-cooldown.js";
import type { FetchFn } from "../http.js";
import type { ForgeProject } from "../projects.js";
import { githubItems } from "./github-items.js";
import { gitlabItems } from "./gitlab-items.js";

/* THE ISSUES AND PULL REQUESTS OF A MAPPED REPOSITORY, through the connected account CI reads runs with: one read of
   what is open, one item whole, and the writes a person presses on the Issues & PRs board (the forge-inbox extension).
   The daemon decides nothing about them and writes only when asked; a forge's refusal is thrown in its own words
   (refusals.ts), a merge's refusal answered as one (`merged: false`), since a branch that moved or a check still
   failing is the forge's ordinary answer, not a fault. */

// How many of each one read lists, most recently moved first.
export const ITEMS_READ = 100;

export interface MergeAsk {
    // The head commit the person saw: the forge refuses the merge if the branch moved since.
    readonly sha?: string | undefined;
    readonly method?: "merge" | "squash" | "rebase" | undefined;
}

// One file of a pull request, at the two commits its changes run between.
export type FileAsk = Omit<ForgeFileParam, "repo">;

export interface ForgeItemsClient {
    // The connected account's own login on the forge.
    readonly login: (account: GitHost) => Promise<string>;
    readonly list: (project: ForgeProject) => Promise<ForgeItemsResponse>;
    readonly read: (project: ForgeProject, kind: ForgeItemKind, number: number) => Promise<ForgeItemResponse>;
    readonly file: (project: ForgeProject, ask: FileAsk) => Promise<FileDiff>;
    // The open security alerts, and Dependabot's switched on (github-alerts.ts); absent on GitLab, which keeps no such
    // lists here.
    readonly alerts?: (project: ForgeProject) => Promise<ForgeAlertsResponse>;
    readonly alertsOn?: (project: ForgeProject) => Promise<void>;
    readonly comment: (project: ForgeProject, kind: ForgeItemKind, number: number, body: string) => Promise<void>;
    // Posts `comment` first when one is given.
    readonly close: (project: ForgeProject, kind: ForgeItemKind, number: number, comment: string | undefined) => Promise<void>;
    readonly reopen: (project: ForgeProject, kind: ForgeItemKind, number: number) => Promise<void>;
    readonly merge: (project: ForgeProject, number: number, ask: MergeAsk) => Promise<ForgeMergeResponse>;
}

export const forgeItemsFor = (provider: GitHost["provider"], fetchFn: FetchFn = fetch): ForgeItemsClient =>
    provider === "github" ? cooledItems(githubItems(fetchFn), fetchFn, "graphql") : cooledItems(gitlabItems(fetchFn), fetchFn);
