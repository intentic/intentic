import type { PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import type { FixedBy, Item, ItemAction, ItemLane, PullFacts, RepoState } from "../wire.js";
import type { ForgeIssue, ForgePull } from "./daemon.js";

/* WHAT A ROUND READ, AS ITEMS AND THEIR LANES: an issue or pull request as the forge holds it now, read for whose move it
   is before any agent is joined in (snapshot.ts does that). Pure, so the rule that decides what a reader is asked to do
   is tested without a forge. */

// An item's id: GitLab numbers issues and merge requests apart, so the kind is part of it.
const itemIdOf = (repo: string, kind: Item[`kind`], number: number): string => `${repo}:${kind}:${number}`;

// An issue is anybody's to start on unless it is assigned to somebody who is not the connected account.
const issueLane = (issue: ForgeIssue, login: string | undefined): ItemLane =>
    issue.assignees.length > 0 && !issue.assignees.some((assignee) => assignee === login) ? `others` : `fix`;

/** A pull request's lane, by what stands between it and a merge, the loudest first. A failing check the Pipelines board
 *  shows with its own Fix is that board's (`pipelines`); a draft or a request for changes waits on its author; a review
 *  asked of the connected account is theirs; green, mergeable and not waiting on a required review is ready to merge. */
export const pullLane = (pull: PullFacts, onPipelines: boolean): ItemLane => {
    if (pull.checks === `failure` && !pull.draft) {
        return onPipelines ? `pipelines` : `checks`;
    }
    if (pull.draft || pull.review === `changes-requested` || pull.mergeable === `conflicting`) {
        return `author`;
    }
    if (pull.reviewRequested) {
        return `review`;
    }
    if (pull.checks === `pending` || pull.review === `required`) {
        return `others`;
    }
    return `merge`;
};

const actionsOf = (kind: Item[`kind`], lane: ItemLane): ItemAction[] => {
    if (lane === `closed`) {
        return [`reopen`];
    }
    if (kind === `issue`) {
        return [`fix`, `comment`, `close`];
    }
    return lane === `merge` ? [`fix`, `merge`, `comment`] : [`fix`, `comment`];
};

const pullFactsOf = (pull: ForgePull, login: string | undefined): PullFacts => {
    const facts: PullFacts = {
        draft: pull.draft,
        head: pull.head,
        base: pull.base,
        headSha: pull.headSha,
        mergeable: pull.mergeable,
        review: pull.review,
        reviewers: pull.reviewers,
        checks: pull.checks,
        reviewRequested: login !== undefined && pull.reviewers.includes(login),
    };
    if (pull.mergeState !== undefined) {
        facts.mergeState = pull.mergeState;
    }
    return facts;
};

/** The failing run the Pipelines board shows for a pull request's head: the same branch, the same commit, failed. */
export const failingRunOf = (runs: readonly PipelineRun[], repo: string, pull: Pick<PullFacts, `head` | `headSha`>): PipelineRun | undefined =>
    runs.find((run) => run.repo === repo && run.branch === pull.head && run.sha === pull.headSha && run.status === `failed`);

export interface RoundRead {
    readonly repo: RepoState;
    readonly issues: readonly ForgeIssue[];
    readonly pulls: readonly ForgePull[];
    // The runs the Pipelines board shows (GET /ci/runs).
    readonly runs: readonly PipelineRun[];
    // The commit that says it fixes an issue, by its number (fixed-by.ts).
    readonly fixedBy: ReadonlyMap<number, FixedBy>;
}

/** Every open issue and pull request of one repository, as items. */
export const itemsOf = ({ repo, issues, pulls, runs, fixedBy }: RoundRead): Item[] => {
    const itemOf = (kind: Item[`kind`], from: ForgeIssue, lane: ItemLane): Item => {
        const item: Item = {
            id: itemIdOf(repo.repo, kind, from.number),
            repo: repo.repo,
            host: repo.host,
            project: repo.project,
            kind,
            number: from.number,
            title: from.title,
            url: from.url,
            own: from.author !== undefined && from.author === repo.login,
            labels: from.labels,
            assignees: from.assignees,
            createdAt: from.createdAt,
            updatedAt: from.updatedAt,
            comments: from.comments,
            lane,
            actions: actionsOf(kind, lane),
        };
        if (from.author !== undefined) {
            item.author = from.author;
        }
        if (from.association !== undefined) {
            item.association = from.association;
        }
        if (from.parameters !== undefined) {
            item.parameters = from.parameters;
        }
        return item;
    };
    const issueItems = issues.map((issue): Item => {
        const item = itemOf(`issue`, issue, issueLane(issue, repo.login));
        const fixed = fixedBy.get(issue.number);
        if (fixed !== undefined) {
            item.fixedBy = fixed;
        }
        return item;
    });
    const pullItems = pulls.map((pull): Item => {
        const facts = pullFactsOf(pull, repo.login);
        const run = facts.checks === `failure` ? failingRunOf(runs, repo.repo, facts) : undefined;
        const item = itemOf(`pull`, pull, pullLane(facts, run !== undefined));
        item.pull = facts;
        if (run !== undefined && item.lane === `pipelines`) {
            item.pipelines = { runId: run.runId, url: run.url };
        }
        return item;
    });
    return [...issueItems, ...pullItems];
};

/** An item closed from here, as the board keeps it for a day. */
export const closedItem = (item: Item, at: number): Item => ({ ...item, lane: `closed`, closedAt: at, actions: actionsOf(item.kind, `closed`) });
