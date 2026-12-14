import { errorMessage } from "@intentic/base/errors";
import type { PullRequestRef } from "@intentic/sandbox-contract/schemas/git/backup";
import { z } from "zod";
import type { GitHost } from "../capabilities/cli/git-access.js";
import { compareRef, type PullRequestAsk } from "../git/remote/backup/backup-review.js";
import { parseRemote } from "../git/remote/remote-urls.js";
import { type FetchFn, githubHeaders, gitlabHeaders, json, posted } from "./http.js";
import { CiRefused } from "./refusals.js";

// THE PULL REQUEST A BACKUP OPENS (git/remote/backup/backup-pull-request.ts): from the review branch into the branch it
// tracks, opened with the owner's connected GitHub or GitLab account, or the one already open found. The account is the
// one CI reads runs with (capabilities/cli/git-access.ts forgeAccounts): its token, served to the daemon itself the way
// its git credential is, never through the credential gateway's turn-scoped rules. With no account for the remote's
// host, or a host that refused, the answer is the host's own page that opens one (`opened: false`), so a person still
// has one press to make it.

export type { PullRequestAsk } from "../git/remote/backup/backup-review.js";

/** What a host's refusal to open one is logged with. */
export interface PullRequestRefusal {
    readonly err: string;
    readonly host: string;
    readonly branch: string;
}

export interface PullRequestDeps {
    // Every connected GitHub and GitLab account.
    readonly accounts: () => Promise<readonly GitHost[]>;
    readonly fetchFn?: FetchFn;
    // Where a host's refusal is told; absent, nowhere.
    readonly warn?: (fields: PullRequestRefusal, message: string) => void;
}

// What both hosts answer for one, narrowed to what the status shows.
const GithubPullSchema = z.object({ number: z.number().int().positive(), html_url: z.string() });
const GitlabMergeRequestSchema = z.object({ iid: z.number().int().positive(), web_url: z.string() });

const opened = (url: string, number: number, ask: PullRequestAsk): PullRequestRef => ({ url, number, branch: ask.branch, base: ask.base, opened: true });

// A host's account, the project on it, and how to reach its API.
interface Asked {
    readonly fetchFn: FetchFn;
    readonly account: GitHost;
    // owner/name on GitHub, the namespaced path on GitLab.
    readonly project: string;
}

const github = async ({ fetchFn, account, project }: Asked, ask: PullRequestAsk): Promise<PullRequestRef | undefined> => {
    const api = `${account.apiBase}/repos/${project}/pulls`;
    const headers = githubHeaders(account.token);
    const owner = project.split("/")[0] ?? "";
    const find = async (): Promise<PullRequestRef | undefined> => {
        const query = new URLSearchParams({ state: "open", head: `${owner}:${ask.branch}`, base: ask.base, per_page: "1" });
        const [found] = z.array(GithubPullSchema).parse(await json(await fetchFn(`${api}?${query.toString()}`, { headers }), "GitHub's list of pull requests"));
        return found === undefined ? undefined : opened(found.html_url, found.number, ask);
    };
    const found = await find();
    if (found !== undefined) {
        return found;
    }
    const response = await fetchFn(api, posted(headers, { title: ask.title, head: ask.branch, base: ask.base, body: ask.body }));
    if (response.status === 422) {
        // One opened meanwhile (another round, a person), or nothing between the two branches to ask about.
        // allow(silent-catch): an unreadable refusal body still has its status, which is thrown below.
        const said = await response.text().catch(() => "");
        const again = await find();
        // allow(dependency-text): GitHub's 422 message for a head with nothing its base lacks.
        if (again !== undefined || /No commits between/iu.test(said)) {
            return again;
        }
        throw new CiRefused("GitHub refused to open the pull request", 422, said.slice(0, 300));
    }
    const created = GithubPullSchema.parse(await json(response, "GitHub refused to open the pull request"));
    return opened(created.html_url, created.number, ask);
};

const gitlab = async ({ fetchFn, account, project }: Asked, ask: PullRequestAsk): Promise<PullRequestRef | undefined> => {
    const api = `${account.apiBase}/projects/${encodeURIComponent(project)}/merge_requests`;
    const headers = gitlabHeaders(account.token);
    const find = async (): Promise<PullRequestRef | undefined> => {
        const query = new URLSearchParams({ state: "opened", source_branch: ask.branch, target_branch: ask.base, per_page: "1" });
        const [found] = z.array(GitlabMergeRequestSchema).parse(await json(await fetchFn(`${api}?${query.toString()}`, { headers }), "GitLab's list of merge requests"));
        return found === undefined ? undefined : opened(found.web_url, found.iid, ask);
    };
    const found = await find();
    if (found !== undefined) {
        return found;
    }
    const response = await fetchFn(api, posted(headers, { source_branch: ask.branch, target_branch: ask.base, title: ask.title, description: ask.body }));
    if (response.status === 409) {
        // GitLab's word for one already open between the two branches.
        const again = await find();
        if (again !== undefined) {
            return again;
        }
    }
    const created = GitlabMergeRequestSchema.parse(await json(response, "GitLab refused to open the merge request"));
    return opened(created.web_url, created.iid, ask);
};

/**
 * The pull request from `ask.branch` into `ask.base`: the one open, else a new one, else (no account for the host, or the
 * host refused) its page that opens one. Undefined when the remote has no web page, or the host says there is nothing
 * between the two branches to ask about.
 */
export const pullRequestFor = async (deps: PullRequestDeps, ask: PullRequestAsk): Promise<PullRequestRef | undefined> => {
    const remote = parseRemote(ask.remoteUrl);
    if (remote === undefined) {
        return undefined;
    }
    const account = (await deps.accounts()).find((candidate) => candidate.host === remote.host);
    if (account === undefined) {
        return compareRef(ask);
    }
    const page = compareRef(ask, account.provider, `${account.scheme}://${account.host}`);
    const asked: Asked = { fetchFn: deps.fetchFn ?? fetch, account, project: remote.project };
    try {
        return account.provider === "github" ? await github(asked, ask) : await gitlab(asked, ask);
    } catch (error) {
        deps.warn?.({ err: errorMessage(error), host: account.host, branch: ask.branch }, "backup: the host would not open the pull request, so its page to open one is shown");
        return page;
    }
};
