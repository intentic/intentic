import type { ProviderBrand } from "@intentic/constants";

// ONE DAY IN A SHARED WORKSPACE: the home page's first picture under the hero, and the only one that shows time and
// people. The live demo answers "what is it"; this answers "what would we use it for, and what happens when we leave".
//
// Its three lanes are the hero's own sentence (`PITCH` in site.ts: automate routine work, organize files, build apps),
// each on a different provider's plan, so the drawing is the pitch, acted out. The checkout lane is the agent the live
// demo opens on, and the review band under this one opens its work at `reads` below: one job runs down the page.
//
// Everything drawn is a thing the product does today: a plan held for a yes, an approval from a phone, a failed CI run
// and a schedule that start an agent, a request from Discord (docs/automations, docs/phone, docs/review). The night is
// true of a machine that stays awake, so the sandbox says where it runs.

/** The stretches of the day, left to right. Not an even clock: a column is as wide as what happens in it. */
export const dayPhases = [
    { id: "morning", label: "Morning", staffed: true },
    { id: "midday", label: "Midday", staffed: true },
    { id: "afternoon", label: "Afternoon", staffed: true },
    { id: "evening", label: "Evening", staffed: false },
    { id: "night", label: "Night", staffed: false },
    { id: "next", label: "Next morning", staffed: true },
] as const;

export type DayPhaseId = (typeof dayPhases)[number]["id"];

export type DayPersonId = "you" | "grace" | "kai";

/** Something that happens at one moment: a person's doing, or an event that starts the agent by itself. */
export interface DayMoment {
    kind: "moment";
    phase: DayPhaseId;
    /** The clock, as a `<time>` reads it. */
    time: string;
    /** Whose doing it is, drawn as their face; a moment with none is an event, drawn as its glyph. */
    who?: DayPersonId;
    /** An event's glyph, or the screen a person did it from when that is the point. */
    glyph?: "github" | "schedule" | "mobile" | "discord";
    /** What happens. After `who`'s name it reads as one sentence. */
    line: string;
}

/** The stretch between two moments: the agent at work, or holding for a yes. */
export interface DayStretch {
    kind: "work" | "waits";
    from: DayPhaseId;
    /** The phase whose moment ends it. */
    to: DayPhaseId;
    line: string;
}

export interface DayLane {
    /** The job, in the hero's words. */
    job: string;
    /** The plan its agent runs on. */
    agent: { name: string; logo: ProviderBrand };
    steps: readonly (DayMoment | DayStretch)[];
}

export interface DayScene {
    eyebrow: string;
    heading: string;
    sub: string;
    /** The sandbox the day happens in, and the machine it is on. */
    place: { name: string; on: string };
    people: Readonly<Record<DayPersonId, { name: string; hue: number }>>;
    nobody: string;
    lanes: readonly DayLane[];
    /** The strip under the drawing: the services an agent can be given. `slug` names its mark in assets/connections/. */
    connects: { lead: string; services: readonly { name: string; slug: string }[]; tail: { label: string; href: string } };
    cta: { label: string; href: string };
}

export const dayScene: DayScene = {
    eyebrow: "One working day",
    // The space inside the second sentence does not break, so each keeps a line of its own.
    heading: "Your team logs off. The\u00a0agents keep working.",
    sub: "Three jobs, three agents, and whoever on the team is free to answer.",
    place: { name: "acme-shop", on: "on a server" },
    people: {
        // You and Kai are the access map's, further down the page: same faces.
        you: { name: "You", hue: 32 },
        grace: { name: "Grace", hue: 320 },
        kai: { name: "Kai", hue: 145 },
    },
    nobody: "Nobody is online",
    lanes: [
        {
            job: "Build apps",
            agent: { name: "Claude", logo: "claude" },
            steps: [
                { kind: "moment", phase: "morning", time: "09:10", who: "you", line: "ask for a Stripe checkout" },
                { kind: "waits", from: "morning", to: "midday", line: "Plan waits for a yes" },
                { kind: "moment", phase: "midday", time: "12:05", who: "grace", glyph: "mobile", line: "approves the plan on her phone" },
                { kind: "work", from: "midday", to: "afternoon", line: "Writes and tests it" },
                { kind: "moment", phase: "afternoon", time: "15:20", who: "you", line: "read the diff" },
            ],
        },
        {
            job: "Automate routine work",
            agent: { name: "Codex", logo: "codex" },
            steps: [
                { kind: "moment", phase: "midday", time: "12:40", glyph: "github", line: "A failed build starts it" },
                { kind: "work", from: "midday", to: "afternoon", line: "Fixes the build" },
                { kind: "moment", phase: "afternoon", time: "13:15", who: "grace", line: "accepts the fix" },
                { kind: "moment", phase: "night", time: "02:00", glyph: "schedule", line: "The nightly schedule starts it" },
                { kind: "work", from: "night", to: "next", line: "Updates packages" },
                { kind: "moment", phase: "next", time: "08:50", who: "you", line: "accept three updates" },
            ],
        },
        {
            job: "Organize files",
            agent: { name: "Gemini", logo: "gemini" },
            steps: [
                { kind: "moment", phase: "afternoon", time: "16:40", who: "kai", glyph: "discord", line: "asks for it in Discord" },
                { kind: "work", from: "afternoon", to: "next", line: "Files 214 invoices by client" },
                { kind: "moment", phase: "next", time: "08:30", who: "kai", line: "finds every one in place" },
            ],
        },
    ],
    connects: {
        lead: "Connect",
        services: [
            { name: "GitHub", slug: "github" },
            { name: "GitLab", slug: "gitlab" },
            { name: "Sentry", slug: "sentry" },
            { name: "PostHog", slug: "posthog" },
            { name: "PostgreSQL", slug: "postgresql" },
            { name: "Stripe", slug: "stripe" },
            { name: "Notion", slug: "notion" },
            { name: "Discord", slug: "discord" },
            { name: "Slack", slug: "slack" },
            { name: "Telegram", slug: "telegram" },
            { name: "Cloudflare", slug: "cloudflare" },
        ],
        tail: { label: "and any MCP server", href: "/docs/capabilities/" },
    },
    cta: { label: "What can start an agent", href: "/docs/automations/" },
};
