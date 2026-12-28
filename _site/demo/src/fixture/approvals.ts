import type { ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { freshEdition } from "../mode";
import { demoState } from "../states";
import { FEATURED_AGENT_ID } from "./fleet";

// What the demo's agents prepared and may not do unasked (the Approvals queue, .intentic/config/approvals/): a launch
// post, an action, and one stopped on a passcode, so Needs you shows an extension's asks beside the agents' own needs and the Approvals page has a
// queue to draw. Answers move this store, as the daemon's files would.

const minutes = (count: number): number => count * 60_000;

// The daemon's own hold on a yes: approving schedules the item a minute out, which the page counts down.
const HOLD_MS = 60_000;

const seed = (now: number): ApprovalSummary[] => [
    {
        id: `appr-launch-post`,
        kind: `post`,
        platform: `x`,
        content: `Checkout is live on the pricing page: pick a plan, pay with Stripe, and you're in. No sales call, no waiting list.\n\nTry it on the Team plan today.`,
        status: `proposed`,
        createdAt: now - minutes(14),
    },
    {
        id: `appr-refund-1182`,
        kind: `action`,
        summary: `Refund the duplicate charge on order 1182`,
        details: `The customer was charged twice for the Team plan on the same card, 40 seconds apart. Refund the second charge (**$40.00**, \`ch_3Q…8f2\`) in Stripe and reply on the support thread.`,
        instructions: `Refund charge ch_3Q8f2 on order 1182 in Stripe, then reply on the support thread that the refund is on its way.`,
        actsAs: `billing`,
        status: `proposed`,
        createdAt: now - minutes(32),
    },
    {
        id: `appr-beta-invite`,
        kind: `action`,
        summary: `Message @mirafields on X: her beta invite is ready`,
        details: `**To:** @mirafields, who asked for one under the launch post\n\n> Your invite is ready. It opens the Team plan for 30 days, no card needed.`,
        instructions: `As @acme on X, open https://x.com/mirafields, press Message and send the message in the details exactly.`,
        actsAs: `social`,
        status: `blocked`,
        error: `X asks for the chat passcode before it opens any message. Enter it on x.com/i/chat in the X browser.`,
        createdAt: now - minutes(48),
        startedAt: now - minutes(6),
    },
];

const hours = (count: number): number => minutes(60 * count);
const run = { conversationId: FEATURED_AGENT_ID } as const;

// What the board looks back on: reports as agents write them, long, alike and full of numbers, beside a post with an address.
const HISTORY = (now: number): ApprovalSummary[] => [
    {
        id: `appr-done-alerts-10`,
        kind: `action`,
        summary: `Dismiss 10 code scanning alerts on acme/web that need no fix`,
        details: `| Alert | Rule | Why |\n| --- | --- | --- |\n| 1060-1067 | \`js/path-injection\` | The path comes from the build, not from a request |\n| 1069 | \`js/hardcoded-credentials\` | A test fixture |\n| 1070 | \`js/redos\` | Runs on our own commit messages |`,
        instructions: `Dismiss alerts 1060-1067, 1069 and 1070 on acme/web through the GitHub API with the reason in the table, then read each one back.`,
        status: `done`,
        createdAt: now - hours(3),
        startedAt: now - hours(2),
        finishedAt: now - hours(2) + minutes(3),
        result: `Dismissed 10, skipped 0, failed 0. Alerts 1060-1067, 1069, 1070 on acme/web now dismissed (8 false positive, 1 used in tests, 1 won't fix). Read back through https://github.com/acme/web/security/code-scanning and all ten show the reason.`,
        ...run,
    },
    {
        id: `appr-done-release-post`,
        kind: `post`,
        platform: `x`,
        content: `Refunds now land the same day. If a charge went through twice, the second one is gone before you notice.`,
        status: `done`,
        actsAs: `social`,
        finishedAt: now - hours(26),
        result: `https://x.com/acme/status/2003481227361`,
        ...run,
    },
    {
        id: `appr-done-archive`,
        kind: `action`,
        summary: `Archive acme/checkout-legacy on GitHub`,
        instructions: `Archive https://github.com/acme/checkout-legacy through the API and confirm archived is true.`,
        status: `done`,
        finishedAt: now - hours(49),
        result: `Archived https://github.com/acme/checkout-legacy via the GitHub API; confirmed archived:true on re-GET. It had 0 open issues and 0 open pull requests.`,
        ...run,
    },
    ...[11, 17, 17, 14, 9, 22, 6, 13, 8].map(
        (count, index): ApprovalSummary => ({
            id: `appr-done-alerts-older-${index}`,
            kind: `action`,
            summary: `Dismiss ${count} code scanning alerts on acme/web that need no fix`,
            instructions: `Dismiss the ${count} alerts listed in the details through the GitHub API.`,
            status: `done`,
            finishedAt: now - hours(75 + 41 * index),
            result: `dismissed=${count - (index % 3)} (${Array.from({ length: count - (index % 3) }, (_, at) => 981 + index * 3 + at * 2).join(`, `)}), skipped=${index % 3}, failed=0`,
            ...run,
        }),
    ),
];

// One of every state the board draws, over the ordinary queue: broken, stopped together, counting down, running, waiting its
// turn, dated, and a post too long for its platform.
const EVERY = (now: number): ApprovalSummary[] => [
    ...seed(now).filter((item) => item.id !== `appr-beta-invite`),
    ...[`@mirafields`, `@tomasz_w`, `@studio_nine`].map(
        (person, index): ApprovalSummary => ({
            id: `appr-invite-${index}`,
            kind: `action`,
            summary: `Message ${person} on X: the beta invite is ready`,
            instructions: `As @acme on X, message ${person} exactly what the details say.`,
            actsAs: `social`,
            status: `blocked`,
            error: `X asks for the chat passcode before it opens any message. Enter it on x.com/i/chat in the X browser.`,
            startedAt: now - minutes(6),
            ...run,
        }),
    ),
    {
        id: `appr-failed-reddit`,
        kind: `post`,
        platform: `reddit`,
        target: `r/webdev`,
        title: `We replaced our pricing page with a checkout`,
        content: `Every plan used to end in a "Contact us" form. Now it ends in Stripe, and the form is gone.\n\nWhat changed for us: fewer calls, faster yes or no, and the page finally says what it costs.`,
        status: `failed`,
        actsAs: `social`,
        error: `r/webdev only takes link posts on weekdays, so it refused this one. Nothing was posted.`,
        startedAt: now - hours(3),
        ...run,
    },
    {
        id: `appr-reply`,
        kind: `post`,
        platform: `reddit`,
        target: `https://www.reddit.com/r/stripe/comments/1abc23/duplicate_charges/kx9y8z7/`,
        title: `He asked how we caught it, so this answers with the check itself`,
        content: `We compare the amount, the card fingerprint and the minute. Two hits inside sixty seconds and the second one is refunded before the receipt goes out.`,
        status: `proposed`,
        actsAs: `social`,
        scheduledAt: now + hours(20),
        createdAt: now - minutes(51),
    },
    {
        id: `appr-long-post`,
        kind: `post`,
        platform: `x`,
        content: `Checkout, refunds and invoices now live on one page. Pick a plan, pay with Stripe, get the receipt, and if anything was charged twice the second charge is refunded before you see it. No sales call, no waiting list, no form that ends in "we will get back to you", and no surprise on the invoice at the end of the month either.`,
        actsAs: `social`,
        status: `proposed`,
        createdAt: now - hours(2),
    },
    { id: `appr-running`, kind: `action`, summary: `Rotate the staging Stripe key`, instructions: `Rotate it.`, actsAs: `billing`, status: `running`, startedAt: now - minutes(2), ...run },
    {
        id: `appr-going`,
        kind: `post`,
        platform: `x`,
        content: `The Team plan now includes audit logs, at the same price.`,
        status: `approved`,
        scheduledAt: now + 90_000,
    },
    { id: `appr-next`, kind: `action`, summary: `Refund order 1190`, instructions: `Refund it.`, actsAs: `billing`, status: `approved`, scheduledAt: now },
    {
        id: `appr-friday`,
        kind: `action`,
        summary: `Send the December invoice reminder to the 14 accounts that have not paid`,
        details: `One mail each, from billing@acme.dev, in the wording you approved in November.`,
        instructions: `Send the reminder.`,
        actsAs: `support`,
        status: `approved`,
        scheduledAt: now + hours(70),
    },
];

// states.ts `approvals`.
const asked = demoState(`approvals`);
const queueOf = (now: number): ApprovalSummary[] => (asked === `history` ? HISTORY(now) : asked === `every` ? [...EVERY(now), ...HISTORY(now)] : seed(now));

let approvals: ApprovalSummary[] | undefined;

export const demoApprovals = (): readonly ApprovalSummary[] => {
    // A fresh sandbox's agents have prepared nothing yet.
    approvals ??= freshEdition || asked === `empty` ? [] : queueOf(Date.now());
    return approvals;
};

// Upsert by id, as the daemon writes the file; a yes with no date starts the hold.
export const upsertDemoApproval = (item: ApprovalSummary): void => {
    const held: ApprovalSummary = item.status === `approved` && item.scheduledAt === undefined ? { ...item, scheduledAt: Date.now() + HOLD_MS } : item;
    const current = demoApprovals();
    approvals = current.some((existing) => existing.id === item.id) ? current.map((existing) => (existing.id === item.id ? held : existing)) : [...current, held];
};

export const removeDemoApproval = (id: string): void => {
    approvals = demoApprovals().filter((existing) => existing.id !== id);
};
