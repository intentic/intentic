import type { PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { pullFacts } from "../item.testing.js";
import type { ItemLane, PullFacts, RepoState } from "../wire.js";
import type { ForgeIssue, ForgePull } from "./daemon.js";
import { itemsOf, pullLane } from "./lanes.js";

/* Whose move an item is, read off the forge before any agent is joined in. */

const repo: RepoState = { repo: `intentic`, host: `github`, project: `intentic/intentic`, url: `https://github.com/intentic/intentic`, login: `radarsu`, truncated: false };

const issue = (over: Partial<ForgeIssue> = {}): ForgeIssue => ({
    number: 72,
    title: `Terminal scrollback lost on reconnect`,
    url: `https://github.com/intentic/intentic/issues/72`,
    author: `someone`,
    labels: [],
    assignees: [],
    createdAt: 1,
    updatedAt: 2,
    comments: 0,
    body: ``,
    ...over,
});
const HEAD = { head: `bump/engines`, headSha: `c`.repeat(40) };
const pull = (over: Partial<ForgePull> = {}): ForgePull => ({ ...issue({ number: 70 }), ...pullFacts(HEAD), ...over });
const run = (over: Partial<PipelineRun> = {}): PipelineRun =>
    ({ repo: `intentic`, runId: 9, branch: HEAD.head, sha: HEAD.headSha, status: `failed`, url: `https://runs/9`, ...over }) as PipelineRun;
const itemsFrom = (over: Partial<Parameters<typeof itemsOf>[0]>) => itemsOf({ repo, issues: [], pulls: [], runs: [], fixedBy: new Map(), ...over });

test.each<[Partial<PullFacts>, ItemLane]>([
    [{ checks: `failure` }, `checks`],
    // A draft's failing checks are its author's business.
    [{ checks: `failure`, draft: true }, `author`],
    [{ review: `changes-requested` }, `author`],
    [{ mergeable: `conflicting` }, `author`],
    [{ reviewRequested: true, reviewers: [`radarsu`] }, `review`],
    [{ checks: `pending` }, `others`],
    [{ review: `required` }, `others`],
    [{}, `merge`],
    // GitHub had not worked out mergeability yet: green still merges.
    [{ mergeable: `unknown` }, `merge`],
])(`a pull request with %j is in %s`, (facts, lane) => {
    expect(pullLane(pullFacts(facts), false)).toBe(lane);
});

test(`an issue is anybody's unless it is assigned to somebody else`, () => {
    const issues = [issue(), issue({ number: 73, assignees: [`colleague`] }), issue({ number: 74, assignees: [`radarsu`], author: `radarsu` })];
    expect(itemsFrom({ issues }).map((item) => [item.id, item.lane, item.own])).toEqual([
        [`intentic:issue:72`, `fix`, false],
        [`intentic:issue:73`, `others`, false],
        [`intentic:issue:74`, `fix`, true],
    ]);
});

test(`an issue an app opened says so`, () => {
    expect(itemsFrom({ issues: [issue({ bot: true }), issue({ number: 73 })] }).map(({ bot }) => bot)).toEqual([true, undefined]);
});

test(`a failing pull request is left to the Pipelines run on its own branch and commit, and a merge is offered only where it is ready`, () => {
    const failing = pull({ checks: `failure` });
    const others = [run({ sha: `d`.repeat(40) }), run({ status: `success` }), run({ repo: `web` })];
    expect(itemsFrom({ pulls: [failing], runs: others })[0]).toMatchObject({ lane: `checks`, actions: [`fix`, `comment`] });
    expect(itemsFrom({ pulls: [failing], runs: [...others, run()] })[0]).toMatchObject({ lane: `pipelines`, pipelines: { runId: 9 } });
    expect(itemsFrom({ pulls: [pull()] })[0]).toMatchObject({ lane: `merge`, actions: [`fix`, `merge`, `comment`] });
    expect(itemsFrom({ pulls: [pull({ reviewers: [`radarsu`] })] })[0]).toMatchObject({ lane: `review` });
});
