import { FREE_TIER, HOSTED_TIERS, hostedShapeLine, PAID_TIERS } from "@intentic/constants";
import type { FaqItem } from "./faq";
import { hosted, idleWeeks, rampSpan } from "./hosted";
import { landingContent } from "./landing";
import { HOSTED_START_URL } from "./site";

// /pricing: the product is free, a machine of ours is the only paid thing; every figure comes from the ladder in
// `@intentic/constants` or from hosted.ts, none typed here. Columns split on whose machine the agents run on, because
// that is the first question and the only one money answers. The ladder below them is three sizes of our machine, not
// three editions of the product: no feature, capability or automation is ever behind a rung. Each fact has one home:
// the columns say what holds on each side, the size cards carry every condition on a price, and the providers band
// says the AI plans are the reader's own either way.

export interface PricingColumn {
    eyebrow: string;
    name: string;
    price: string;
    priceNote: string;
    /** Short bullets, seven words at most: what the column has that the size cards below do not say. */
    includes: string[];
    // `primary` is on the Free column: the emphasised call is the one that costs nothing.
    cta: { label: string; href: string; primary?: boolean };
}

/** One rung of the machine ladder as the page states it; derived from the ladder, never typed twice. Every condition
 * on its price is a row here, at reading size: never a footnote, never behind a Tip. */
export interface PricingMachine {
    id: string;
    name: string;
    price: string;
    priceNote: string;
    rows: { label: string; value: string }[];
}

// The cheapest thing that is sold, named once here so the column and the FAQ cannot quote different entry prices.
const entry = PAID_TIERS[0] as (typeof PAID_TIERS)[number];

const columns: PricingColumn[] = [
    {
        eyebrow: "Your machine",
        name: "Free",
        price: "$0",
        priceNote: "MIT on GitHub, platform included",
        includes: [
            "As many sandboxes as your hardware runs",
            "Every capability, extension and automation",
            "Shared workspaces, teammates by email",
            "Desktop app, sandbox API and source",
            "Unlimited hours, nothing metered",
        ],
        cta: { label: "Set up on my computer", href: "/where-it-runs/", primary: true },
    },
    {
        eyebrow: "Our machine",
        name: "Hosted",
        price: "Free to start",
        priceNote: `Paid from $${entry.priceUsd} a month per sandbox`,
        // The sizes, hours and removal rule are the size cards' below; these are what holds on every size.
        includes: [
            `Sleeps after ${hosted.idleStopMinutes} idle minutes`,
            "Resize anytime; address and disk stay",
            "Move to your own machine anytime",
        ],
        cta: { label: "Start a cloud sandbox", href: HOSTED_START_URL },
    },
];

const machines: PricingMachine[] = HOSTED_TIERS.map((tier) => {
    const free = tier.priceUsd === 0;
    return {
        id: tier.id,
        name: tier.name,
        price: free ? "$0" : `$${tier.priceUsd}`,
        priceNote: free ? "no card" : "a month",
        rows: [
            { label: "Machine", value: hostedShapeLine(tier) },
            {
                label: "Hours",
                value: free
                    ? `${tier.monthlyHours} awake hours a month, ${hosted.newAccountHours} in ${rampSpan}`
                    : `${tier.monthlyHours} awake hours a month`,
            },
            ...(free ? [{ label: "Needs", value: "One sandbox, Google linked" }] : []),
            { label: "Removed", value: free ? `After ${idleWeeks} weeks unopened` : "Never" },
        ],
    };
});

const faq: FaqItem[] = [
    {
        id: "is-any-of-it-paid",
        question: "Is any of it paid?",
        answer: [
            `The product is not: every sandbox, capability and shared workspace is free, with no card, and all of intentic is MIT. The one paid thing is a machine of ours to run it on, from $${entry.priceUsd} a month.`,
            "There are no feature tiers. A bigger size is a bigger machine and more awake hours; nothing becomes possible on one that was impossible on another.",
        ],
    },
    {
        id: "do-i-need-the-plan",
        question: "Do I need it to run agents?",
        answer: [
            `No. Agents run on your own AI accounts, on any machine. Only the hosted sandbox differs: free, it has ${FREE_TIER.monthlyHours} awake hours a month (${hosted.newAccountHours} in ${rampSpan}) and is removed after ${idleWeeks} weeks unopened; paid, it is bigger, has more hours and is never removed.`,
        ],
        more: { label: "Where your workspace runs", href: "/where-it-runs/" },
    },
    {
        id: "changing-size",
        question: "What happens when I change size?",
        answer: [
            "Your sandbox keeps its address, its disk and everything on it. Moving up resizes the machine where it stands and takes about a minute, and we take a snapshot of the disk before touching anything.",
            "Moving down lowers the processors and memory at once and leaves you the disk you already have, because a disk can grow and not shrink.",
        ],
    },
    {
        id: "team-or-enterprise",
        question: "Is there a team or enterprise tier?",
        answer: ["No. Shared workspaces are part of the free product: invite a teammate by email and give them a role."],
    },
];

export const pricingContent = {
    eyebrow: "Pricing",
    heading: "intentic is free. We sell one thing: a machine.",
    // No metering or markup is the providers band's first point, under the plans it is about.
    sub: "Every feature on every sandbox, using AI plans you already pay for.",
    columns,
    machines: {
        heading: "Three sizes of our machine. Same product on every one.",
        sub: "Hours reset on the first of the month; a sleeping machine spends none.",
        rows: machines,
    },
    // The economics band's own provider list, so the two cannot disagree about which plans work.
    providers: {
        heading: "What you do pay for: your own AI plans.",
        accounts: landingContent.economics.accounts,
        points: landingContent.economics.points,
    },
    faq,
};
