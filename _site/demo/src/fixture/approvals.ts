import type { ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import { freshEdition } from "../mode";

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

let approvals: ApprovalSummary[] | undefined;

export const demoApprovals = (): readonly ApprovalSummary[] => {
    // A fresh sandbox's agents have prepared nothing yet.
    approvals ??= freshEdition ? [] : seed(Date.now());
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
