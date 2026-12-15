import type { PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { pullFacts } from "../item.testing.js";
import type { RepoState } from "../wire.js";
import type { ForgeIssue, ForgePull } from "./daemon.js";
import { closedItem, failingRunOf, itemsOf, pullLane } from "./lanes.js";

/* Whose move an item is, read off the forge before any agent is joined in. */

const repo: RepoState = { repo: `intentic`, host: `github`, project: `intentic/intentic`, url: `https://github.com/intentic/intentic`, login: `radarsu`, truncated: false };

const issue = (over: Partial<ForgeIssue> = {}): ForgeIssue => ({
    number: 72,
    title: `Terminal scrollback lost on reconnect`,
    url: `https://github.com/intentic/intentic/issues/72`,
    author: `someone`,
    association: `NONE`,
    labels: [],
    assignees: [],
    createdAt: 1,
    updatedAt: 2,
    comments: 0,
    body: ``,
    ...over,
});

const pull = (over: Partial<ForgePull> = {}): ForgePull => ({
    ...issue({ number: 70, title: `chore(engines): bump`, url: `https://github.com/intentic/intentic/pull/70`, author: `radarsu`, association: `MEMBER` }),
    draft: false,
    head: `bump/engines`,
    base: `main`,
    headSha: `c`.repeat(40),
    mergeable: `mergeable`,
    review: `none`,
    reviewers: [],
    checks: `success`,
    ...over,
});

const run = (over: Partial<PipelineRun> = {}): PipelineRun =>
    ({ repo: `intentic`, host: `github`, project: `intentic/intentic`, runId: 9, workflow: `ci`, branch: `bump/engines`, sha: `c`.repeat(40), status: `failed`, url: `https://github.com/intentic/intentic/actions/runs/9`, ...over }) as PipelineRun;

describe(`pullLane`, () => {
    it(`reads what stands between a pull request and a merge, the loudest first`, () => {
        expect(pullLane(pullFacts({ checks: `failure` }), false)).toBe(`checks`);
        expect(pullLane(pullFacts({ checks: `failure` }), true)).toBe(`pipelines`);
        // A draft's failing checks are its author's business.
        expect(pullLane(pullFacts({ checks: `failure`, draft: true }), false)).toBe(`author`);
        expect(pullLane(pullFacts({ review: `changes-requested` }), false)).toBe(`author`);
        expect(pullLane(pullFacts({ mergeable: `conflicting` }), false)).toBe(`author`);
        expect(pullLane(pullFacts({ reviewRequested: true, reviewers: [`radarsu`] }), false)).toBe(`review`);
        expect(pullLane(pullFacts({ checks: `pending` }), false)).toBe(`others`);
        expect(pullLane(pullFacts({ review: `required` }), false)).toBe(`others`);
        expect(pullLane(pullFacts(), false)).toBe(`merge`);
        // GitHub had not worked out mergeability yet (as it answered for #70 and #71 on 2026-12-15): green still merges.
        expect(pullLane(pullFacts({ mergeable: `unknown` }), false)).toBe(`merge`);
    });
});

describe(`failingRunOf`, () => {
    it(`joins the failed run on the pull request's own branch and head commit only`, () => {
        const facts = pullFacts({ head: `bump/engines`, headSha: `c`.repeat(40) });
        expect(failingRunOf([run()], `intentic`, facts)?.runId).toBe(9);
        expect(failingRunOf([run({ sha: `d`.repeat(40) })], `intentic`, facts)).toBeUndefined();
        expect(failingRunOf([run({ status: `success` })], `intentic`, facts)).toBeUndefined();
        expect(failingRunOf([run()], `web`, facts)).toBeUndefined();
    });
});

describe(`itemsOf`, () => {
    it(`makes an issue anybody's unless it is assigned to somebody else, and marks the owner's own`, () => {
        const items = itemsOf({
            repo,
            issues: [issue(), issue({ number: 73, assignees: [`colleague`] }), issue({ number: 74, assignees: [`radarsu`], author: `radarsu` })],
            pulls: [],
            runs: [],
            fixedBy: new Map(),
        });
        expect(items.map((item) => [item.id, item.lane, item.own, item.actions])).toEqual([
            [`intentic:issue:72`, `fix`, false, [`fix`, `comment`, `close`]],
            [`intentic:issue:73`, `others`, false, [`fix`, `comment`, `close`]],
            [`intentic:issue:74`, `fix`, true, [`fix`, `comment`, `close`]],
        ]);
    });

    it(`joins a failing pull request to the Pipelines run that shows it, and offers a merge only where it is ready`, () => {
        const items = itemsOf({ repo, issues: [], pulls: [pull({ checks: `failure` }), pull({ number: 71, head: `bump/tools` })], runs: [run()], fixedBy: new Map() });
        expect(items.map((item) => [item.number, item.lane, item.pipelines?.runId, item.actions])).toEqual([
            [70, `pipelines`, 9, [`fix`, `comment`]],
            [71, `merge`, undefined, [`fix`, `merge`, `comment`]],
        ]);
        expect(items[1]?.pull?.reviewRequested).toBe(false);
    });

    it(`hears a review asked of the connected account`, () => {
        const [item] = itemsOf({ repo, issues: [], pulls: [pull({ reviewers: [`radarsu`] })], runs: [], fixedBy: new Map() });
        expect([item?.lane, item?.pull?.reviewRequested]).toEqual([`review`, true]);
    });

    it(`carries the commit that says it fixes an issue`, () => {
        const fixed = { sha: `e`.repeat(40), subject: `fix: keep scrollback`, pushed: true, url: `https://github.com/intentic/intentic/commit/${`e`.repeat(40)}` };
        const [item] = itemsOf({ repo, issues: [issue()], pulls: [], runs: [], fixedBy: new Map([[72, fixed]]) });
        expect(item?.fixedBy).toEqual(fixed);
    });
});

describe(`closedItem`, () => {
    it(`keeps an item closed from here with only Reopen`, () => {
        const [item] = itemsOf({ repo, issues: [issue()], pulls: [], runs: [], fixedBy: new Map() });
        expect(closedItem(item!, 5)).toMatchObject({ lane: `closed`, closedAt: 5, actions: [`reopen`] });
    });
});
