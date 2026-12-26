import { alertBatches, type DemoAlert } from "./forge-inbox.alerts";

// The open issues and pull requests the demo's Issues & PRs board lists (forge-inbox.backend.ts), of acme-shop's two
// repositories: web on GitHub and api on GitLab.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const WEB = { repo: `web`, host: `github`, project: `acme/shop-web`, url: `https://github.com/acme/shop-web`, login: `ada-lovelace` } as const;
export const API = { repo: `api`, host: `gitlab`, project: `acme/shop-api`, url: `https://gitlab.com/acme/shop-api`, login: `ada` } as const;
type DemoRepo = typeof WEB | typeof API;

interface DemoPull {
    readonly draft: boolean;
    readonly head: string;
    readonly base: string;
    readonly headSha: string;
    readonly mergeable: string;
    readonly review: string;
    readonly reviewers: readonly string[];
    readonly checks: string;
    readonly reviewRequested: boolean;
}

interface DemoAgent {
    readonly conversationId: string;
    readonly attempt: number;
    readonly stance: string;
    readonly label: string;
    readonly hint: string;
    readonly said?: string;
}

export interface DemoItem {
    readonly id: string;
    readonly repo: string;
    readonly host: string;
    readonly project: string;
    readonly kind: `issue` | `pull` | DemoAlert[`kind`];
    readonly number: number;
    readonly title: string;
    readonly url: string;
    readonly author?: string;
    readonly association?: string;
    readonly own: boolean;
    readonly labels: readonly string[];
    readonly assignees: readonly string[];
    readonly createdAt: number;
    readonly updatedAt: number;
    readonly comments: number;
    readonly lane: string;
    readonly actions: readonly string[];
    readonly pull?: DemoPull;
    readonly pipelines?: { readonly runId: number; readonly url: string };
    readonly fixedBy?: { readonly sha: string; readonly subject: string; readonly pushed: boolean; readonly url?: string };
    readonly agent?: DemoAgent;
    readonly closedAt?: number;
    readonly alerts?: readonly DemoAlert[];
    readonly batchAt?: number;
    // The block on whoever opened it (fixture/automations/blocks.ts): no agent is started on it by itself.
    readonly blocked?: string;
}

type Rest = Omit<DemoItem, `id` | `repo` | `host` | `project` | `kind` | `number` | `url` | `own`>;

const itemOf = (repo: DemoRepo, kind: DemoItem[`kind`], number: number, rest: Rest): DemoItem => ({
    id: `${repo.repo}:${kind}:${number}`,
    repo: repo.repo,
    host: repo.host,
    project: repo.project,
    kind,
    number,
    url:
        repo.host === `github`
            ? `${repo.url}/${kind === `issue` ? `issues` : `pull`}/${number}`
            : `${repo.url}/-/${kind === `issue` ? `issues` : `merge_requests`}/${number}`,
    own: rest.author === repo.login,
    ...rest,
});

const ISSUE = [`fix`, `comment`, `close`];
const PULL = [`fix`, `comment`];

const pullOf = (head: string, headSha: string, facts: Partial<DemoPull>): DemoPull => ({
    draft: false,
    head,
    base: `main`,
    headSha,
    mergeable: `mergeable`,
    review: `none`,
    reviewers: [],
    checks: `success`,
    reviewRequested: false,
    ...facts,
});

// What owes the reader, in the order the board shows it: a failing pull request nobody is on, the agent asking a
// question, an issue fixed and pushed but still open, issues nobody is on, a review asked of Ada, one ready to merge.
const owedSeed = (now: number): DemoItem[] => [
    itemOf(WEB, `pull`, 219, {
        title: `Bump vite from 6.2.4 to 6.3.1`,
        author: `dependabot[bot]`,
        association: `NONE`,
        labels: [`dependencies`],
        assignees: [],
        createdAt: now - 1 * DAY,
        updatedAt: now - 3 * HOUR,
        comments: 1,
        lane: `checks`,
        actions: PULL,
        pull: pullOf(`dependabot/npm_and_yarn/vite-6.3.1`, `e7d0a42`, { checks: `failure` }),
    }),
    itemOf(API, `issue`, 88, {
        title: `Rate limit on /v2/orders answers 500 instead of 429`,
        author: `support-bot`,
        labels: [`bug`],
        assignees: [],
        createdAt: now - 2 * DAY,
        updatedAt: now - 40 * MINUTE,
        comments: 2,
        lane: `fix`,
        actions: ISSUE,
        agent: {
            conversationId: `forge-api-issue-88`,
            attempt: 1,
            stance: `needs-you`,
            label: `Question for you`,
            said: `question`,
            hint: `it has asked you something`,
        },
    }),
    itemOf(WEB, `issue`, 205, {
        title: `Order emails ignore the dark theme`,
        author: `jnowak`,
        association: `CONTRIBUTOR`,
        labels: [`bug`, `email`],
        assignees: [],
        createdAt: now - 6 * DAY,
        updatedAt: now - 1 * DAY,
        comments: 1,
        lane: `fix`,
        actions: ISSUE,
        fixedBy: {
            sha: `a93c0de`,
            subject: `Give the order emails the dark palette`,
            pushed: true,
            url: `https://github.com/acme/shop-web/commit/a93c0de`,
        },
    }),
    itemOf(WEB, `issue`, 212, {
        title: `Checkout total shows NaN when a coupon empties the cart`,
        author: `mkowalski`,
        association: `NONE`,
        labels: [`bug`, `checkout`],
        assignees: [],
        createdAt: now - 5 * HOUR,
        updatedAt: now - 2 * HOUR,
        comments: 3,
        lane: `fix`,
        actions: ISSUE,
    }),
    itemOf(API, `issue`, 85, {
        title: `Document the webhook retry policy`,
        author: `ada`,
        labels: [`docs`],
        assignees: [],
        createdAt: now - 9 * DAY,
        updatedAt: now - 9 * DAY,
        comments: 0,
        lane: `fix`,
        actions: ISSUE,
    }),
    itemOf(WEB, `pull`, 214, {
        title: `Translate checkout into Polish`,
        author: `jnowak`,
        association: `CONTRIBUTOR`,
        labels: [`i18n`],
        assignees: [],
        createdAt: now - 2 * DAY,
        updatedAt: now - 6 * HOUR,
        comments: 2,
        lane: `review`,
        actions: PULL,
        pull: pullOf(`jnowak:checkout-pl`, `5a1e2f9`, { review: `required`, reviewers: [`ada-lovelace`], reviewRequested: true }),
    }),
    itemOf(WEB, `pull`, 215, {
        title: `Fix the flaky signup e2e test`,
        author: `ada-lovelace`,
        association: `OWNER`,
        labels: [],
        assignees: [],
        createdAt: now - 1 * DAY,
        updatedAt: now - 48 * MINUTE,
        comments: 1,
        lane: `merge`,
        actions: [`fix`, `merge`, `comment`],
        pull: pullOf(`agent/flaky-signup`, `19a7e55`, { review: `approved`, reviewers: [`gracehopper`] }),
    }),
];

// The rest: an agent at work, a failing run the Pipelines board owns, pull requests waiting on their author or on other
// people, an issue assigned to somebody else.
const quietSeed = (now: number): DemoItem[] => [
    itemOf(WEB, `issue`, 208, {
        title: `Apple Pay button does nothing on Safari 17`,
        author: `gracehopper`,
        association: `MEMBER`,
        labels: [`bug`, `payments`],
        assignees: [],
        createdAt: now - 1 * DAY,
        updatedAt: now - 30 * MINUTE,
        comments: 4,
        lane: `fix`,
        actions: ISSUE,
        agent: {
            conversationId: `forge-web-issue-208`,
            attempt: 1,
            stance: `working`,
            label: `Agent working`,
            said: `working`,
            hint: `An agent is working on this. Open the conversation to watch it.`,
        },
    }),
    itemOf(API, `pull`, 41, {
        title: `Soft-delete the users table`,
        author: `ada`,
        labels: [],
        assignees: [],
        createdAt: now - 3 * HOUR,
        updatedAt: now - 26 * MINUTE,
        comments: 0,
        lane: `pipelines`,
        actions: PULL,
        pull: pullOf(`agent/soft-deletes`, `7bd2c04`, { checks: `failure` }),
        pipelines: { runId: 90_312, url: `https://gitlab.com/acme/shop-api/-/pipelines/90312` },
    }),
    itemOf(WEB, `pull`, 217, {
        title: `Add Stripe checkout to the pricing page`,
        author: `ada-lovelace`,
        association: `OWNER`,
        labels: [`payments`],
        assignees: [],
        createdAt: now - 4 * HOUR,
        updatedAt: now - 2 * MINUTE,
        comments: 0,
        lane: `others`,
        actions: PULL,
        pull: pullOf(`agent/checkout-stripe`, `c41f9ab`, { checks: `pending`, mergeable: `unknown` }),
    }),
    itemOf(API, `pull`, 39, {
        title: `Paginate the admin users list`,
        author: `tbernard`,
        labels: [`admin`],
        assignees: [],
        createdAt: now - 4 * DAY,
        updatedAt: now - 1 * DAY,
        comments: 3,
        lane: `author`,
        actions: PULL,
        pull: pullOf(`tbernard/admin-pages`, `2c88e10`, { review: `changes-requested`, reviewers: [`ada`] }),
    }),
    itemOf(WEB, `pull`, 210, {
        title: `Zoom on product images`,
        author: `gracehopper`,
        association: `MEMBER`,
        labels: [],
        assignees: [],
        createdAt: now - 8 * DAY,
        updatedAt: now - 3 * DAY,
        comments: 0,
        lane: `author`,
        actions: PULL,
        pull: pullOf(`grace/image-zoom`, `8f0b1c3`, { draft: true, checks: `none` }),
    }),
    itemOf(WEB, `issue`, 199, {
        title: `Search returns discontinued products`,
        author: `mkowalski`,
        association: `NONE`,
        labels: [`search`],
        assignees: [`gracehopper`],
        createdAt: now - 12 * DAY,
        updatedAt: now - 4 * DAY,
        comments: 5,
        lane: `others`,
        actions: ISSUE,
    }),
    itemOf(WEB, `pull`, 218, {
        title: `Add our coupon site to the README`,
        author: `growth-hacks-9`,
        association: `NONE`,
        labels: [],
        assignees: [],
        createdAt: now - 5 * HOUR,
        updatedAt: now - 5 * HOUR,
        comments: 0,
        lane: `others`,
        actions: PULL,
        pull: pullOf(`growth-hacks-9:patch-3`, `d10c7b2`, { checks: `none` }),
        blocked: `b7f21c`,
    }),
];

export const seed = (now: number): DemoItem[] => [...owedSeed(now), ...alertBatches(WEB, now), ...quietSeed(now)];
