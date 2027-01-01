import { APPROVAL_HOLD_MS } from "@intentic/sandbox-contract/policy/approvals-execution";
import { type ApprovalFix, type ApprovalMaker, type ApprovalSummary, waitsBehind } from "@intentic/sandbox-contract/schemas/approvals";
import { freshEdition } from "../mode";
import { demoState } from "../states";
import { FEATURED_AGENT_ID } from "./fleet";

// What the demo's agents prepared and may not do unasked (the Approvals queue, .intentic/config/approvals/): a launch
// post, an action, and one stopped on a passcode, so the board shows an extension's asks beside the agents' own needs. Answers move this store, as the daemon's files would.

const minutes = (count: number): number => count * 60_000;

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

// Failures, each as far along as one gets: told in a sentence after two earlier tries, told in a wall by a run from before a
// failure had a report of its own, with an agent on the cause, with its fix in, and looked into with nothing to change.
const release = (id: string, over: Partial<Extract<ApprovalSummary, { kind: "action" }>>): ApprovalSummary => ({
    id,
    kind: `action`,
    summary: `Publish the first beta of the Acme desktop app for anyone to download`,
    details: `Publishes the first download of the desktop app on the **beta** channel. Anybody can then download it from acme.dev/desktop.\n\n- GitHub builds it from main, tests it, signs it and publishes it. This takes 2 to 4 hours.\n- Computers it is installed on fetch later betas by themselves.\n\n**Undoing it:** the download can be deleted again. A copy somebody has already downloaded stays with them.`,
    instructions: `Start the workflow desktop-release.yml on main with channel=beta, watch the run, and check that https://acme.dev/desktop/beta.json names the new version.`,
    status: `failed`,
    ...run,
    ...over,
});
const WALL = `Desktop release workflow run https://github.com/acme/desktop/actions/runs/52747334564 (main @ c6a0e89919deab34a78afe064def339103655a8c, channel=beta, app v1.49.0 built into the image, engine browser-engine-156.0.8078.159-bf5dbc1e-linux64) failed in 'The desktop, in virtual machines', so publish was skipped and nothing was published (desktop-beta on GitHub and https://acme.dev/desktop/beta.json both return 404). Earlier steps passed, including 'The published image, by its keyboard and screen' (release), and 34 of the 35 VM tests, including backup (which failed in run 52643863920), vault, apart, fetched, dead, and language. Only one test failed: limits (test/system.py lines 1025/3225): 'desktop, session/app: memory 348.3, was 190.3 and may be 238'. In the two prior release runs, session/app at rest used 205.6 MB (run 52593528339, v1.46.0) and 214.7 MB (run 52643863920, v1.48.0), while every other part's memory stayed near prior levels (engine 19.4 MB, browser 312.8 MB, sound 16.2 MB, helpers 11.4 MB). Investigate why session/app used 348.3 MB at rest with v1.49.0 or whether it was transient memory pressure before retrying.`;
const FAILURES = (now: number): ApprovalSummary[] => [
    release(`appr-release-told`, {
        startedAt: now - hours(3),
        finishedAt: now - minutes(46),
        error: `Nothing was published. One of the 35 checks failed: the app used more memory than it is allowed.`,
        report: `Run: https://github.com/acme/desktop/actions/runs/52747334564\n\n- **Failed:** \`limits\` (\`test/system.py\` line 1025): session/app at rest 348.3 MB, may be 238\n- **Passed:** the other 34, among them \`backup\`, which failed last time\n- **Earlier runs:** 205.6 MB on v1.46.0, 214.7 MB on v1.48.0\n- CPU at rest was 2.5 to 3 times higher across all parts, so the machine may have been overloaded`,
        earlier: [
            { startedAt: now - hours(23), finishedAt: now - hours(20), error: `Nothing was published. Three of the 34 checks failed: processes kept apart, fetching an update, and starting after a broken one.`, report: `apart, fetched, dead`, ...run },
            { startedAt: now - hours(17), finishedAt: now - hours(13), error: `Nothing was published. The backup check failed: the screen stayed black after the recovery key was typed.`, report: `backup`, ...run },
        ],
    }),
    release(`appr-release-wall`, { summary: `Publish the stable release of the Acme desktop app`, startedAt: now - hours(6), finishedAt: now - hours(4), error: WALL }),
    release(`appr-release-ended`, { summary: `Move billing.acme.dev to the new certificate`, details: `Swaps the certificate on billing.acme.dev for the one that runs to March 2028.`, startedAt: now - hours(8), finishedAt: now - hours(8), error: `The certificate was not swapped: the server refused the connection three times.` }),
    release(`appr-release-mended`, { summary: `Send the December newsletter to 2,140 subscribers`, details: `One mail each, from hello@acme.dev.`, startedAt: now - hours(9), finishedAt: now - hours(9), error: `Nothing was sent. The mailing list could not be read, since its address changed.` }),
    release(`appr-release-mending`, { summary: `Delete the 14 unused staging databases`, details: `The list is from the audit on 12 December.`, startedAt: now - hours(1), finishedAt: now - minutes(50), error: `Nothing was deleted. The staging account may no longer delete databases.` }),
];

// The agents on them, as the daemon reads them off its roster (approvals/approval-fixes.ts).
const MENDING = { conversationId: FEATURED_AGENT_ID, ongoing: true, stance: `working`, said: `working`, label: `Agent working`, hint: `An agent is already working on this failure. Open the conversation to watch it.` } as const satisfies ApprovalFix;
const fixes = new Map<string, ApprovalFix>([
    [`appr-release-ended`, { conversationId: FEATURED_AGENT_ID, ongoing: false, stance: `ended`, said: `unchanged`, label: `Nothing changed`, hint: `The fix agent finished without changing any files.` }],
    [`appr-release-mended`, { conversationId: FEATURED_AGENT_ID, ongoing: false, stance: `landed`, said: `landed`, label: `Fix applied`, hint: `The fix is in your workspace.` }],
    [`appr-release-mending`, MENDING],
]);
export const demoApprovalFixes = () => Object.fromEntries(fixes);
/** An agent put on a failure, at work from the press. */
export const fixDemoApproval = (id: string) => {
    fixes.set(id, MENDING);
    return { conversationId: MENDING.conversationId };
};

// The chats behind them (approvals/approval-makers.ts); the newsletter is the owner's own, so it names none.
const MAKER: ApprovalMaker = { conversationId: FEATURED_AGENT_ID, title: `Add Stripe checkout to the pricing page` };
export const demoApprovalMakers = (): Record<string, ApprovalMaker> =>
    Object.fromEntries(demoApprovals().flatMap(({ id }) => (id === `appr-release-mended` ? [] : [[id, MAKER]])));

// states.ts `approvals`.
const asked = demoState(`approvals`);
const queueOf = (now: number): ApprovalSummary[] => (asked === `history` ? HISTORY(now) : asked === `every` ? [...EVERY(now), ...HISTORY(now)] : asked === `failures` ? FAILURES(now) : seed(now));

let approvals: ApprovalSummary[] | undefined;

export const demoApprovals = (): readonly ApprovalSummary[] => {
    // A fresh sandbox's agents have prepared nothing yet.
    approvals ??= freshEdition || asked === `empty` ? [] : queueOf(Date.now());
    return approvals;
};

// Upsert by id, as the daemon writes the file; a yes with no date starts the daemon's own hold, which the card counts down.
export const upsertDemoApproval = (item: ApprovalSummary): void => {
    const held: ApprovalSummary = item.status === `approved` && item.scheduledAt === undefined ? { ...item, scheduledAt: Date.now() + APPROVAL_HOLD_MS } : item;
    const current = demoApprovals();
    approvals = current.some((existing) => existing.id === item.id) ? current.map((existing) => (existing.id === item.id ? held : existing)) : [...current, held];
};

/** What is due by now, carried out: every yes past its hold that waits behind no other. Whether there was any. */
export const carryOutDemoApprovals = (): boolean => {
    const now = Date.now();
    const current = demoApprovals();
    const due = current.filter((item) => item.status === `approved` && (item.scheduledAt ?? now) <= now && waitsBehind(item, current) === undefined);
    approvals = current.map((item) => (due.includes(item) ? { ...item, status: `done`, finishedAt: now, result: item.kind === `post` ? `https://x.com/acme/status/2003481227361` : undefined } : item));
    return due.length > 0;
};

export const removeDemoApproval = (id: string): void => {
    approvals = demoApprovals().filter((existing) => existing.id !== id);
};
