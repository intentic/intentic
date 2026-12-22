import { FREE_TIER, HOSTED_TIERS } from "@intentic/constants";
import { docsHref } from "../docs";
import type { FaqItem } from "../faq";
import { hosted, idleWeeks, rampSpan } from "../hosted";

// /cloud/, THE CLOUD SANDBOX'S PAGE. Two questions decide it: does it keep working when I leave, and what does that
// cost. The page answers both with one idea, the awake hour: a day drawn hour by hour, then the size whose hours cover
// a month of such days. What the plans hold and every condition on them stay on /pricing/, which this links to.
// Behaviour from _sandbox/sandbox/src/system/sleep/idle-stop.ts and docs/architecture/platform.md, "Hosted sandboxes".

/** One stretch the machine is awake for, in minutes from midnight. The page's day is a list of these. */
export interface AwakeStretch {
    /** What woke it: a person opening it, or something that needs nobody there. */
    wokenBy: "person" | "event";
    from: number;
    /** When the person left, for a stretch a person opened. */
    personUntil?: number;
    /** When the last agent finished. */
    workUntil: number;
}

/** One moment named on the day. `at` is worked out from the stretches, never typed (site/src/lib/cloud/cloud-day.ts). */
export interface DayMoment {
    id: string;
    title: string;
    line: string;
    /** Which stretch it belongs to, and which end of it; `before` is where the sleep that stretch ends began. */
    stretch: number;
    edge: "before" | "wakes" | "leaves" | "sleeps";
}

const at = (hour: number, minute = 0): number => hour * 60 + minute;

export const cloudDay: { stretches: readonly AwakeStretch[]; moments: readonly DayMoment[] } = {
    stretches: [
        { wokenBy: "event", from: at(7), workUntil: at(7, 25) },
        { wokenBy: "person", from: at(9), personUntil: at(11, 30), workUntil: at(12, 40) },
        { wokenBy: "event", from: at(15), workUntil: at(15, 15) },
        { wokenBy: "person", from: at(20, 30), personUntil: at(20, 50), workUntil: at(20, 50) },
    ],
    moments: [
        { id: "night", title: "Asleep overnight", line: "A sleeping machine spends no hours.", stretch: 0, edge: "before" },
        { id: "schedule", title: "A schedule wakes it", line: "The morning report runs without you.", stretch: 0, edge: "wakes" },
        { id: "open", title: "You open it", line: "Files and chats as you left them.", stretch: 1, edge: "wakes" },
        { id: "shut", title: "You shut the laptop", line: "The agents carry on alone.", stretch: 1, edge: "leaves" },
        { id: "sleep", title: "It falls asleep", line: `After ${hosted.idleStopMinutes} minutes with nothing to do.`, stretch: 1, edge: "sleeps" },
        { id: "message", title: "Slack wakes it", line: "An automation answers the thread.", stretch: 2, edge: "wakes" },
        { id: "phone", title: "You check your phone", line: "The day's work is there to read.", stretch: 3, edge: "wakes" },
    ],
};

/** From the button to a first agent. What the reader needs to have is in the labels. */
export const cloudStart = [
    { glyph: "sign-in", title: "Sign in", label: "Google, no card" },
    { glyph: "cloud", title: "Your machine starts", label: "usually under a minute" },
    { glyph: "sparkles", title: "Connect your AI", label: "a plan you have" },
    { glyph: "agents", title: "Give it a task", label: "in the chat" },
] as const;

const largest = HOSTED_TIERS.at(-1) as (typeof HOSTED_TIERS)[number];

const faq: FaqItem[] = [
    {
        id: "hours-run-out",
        question: "What happens when the hours run out?",
        answer: [
            "The machine stops, and everything on its disk stays. The hours come back on the first of the month. A bigger size gives the sandbox more hours at once, at the same address.",
        ],
        more: { label: "Sizes and prices", href: "/pricing/" },
    },
    {
        id: "sleep-while-working",
        question: "Will it fall asleep on a working agent?",
        answer: [
            `No. It sleeps after ${hosted.idleStopMinutes} minutes with nobody connected and nothing running: no agent, no workflow, no terminal in use. After a wake nobody was there for, such as a schedule, it sleeps ${hosted.wakeGraceMinutes} minutes after the work ends.`,
        ],
        more: { label: "How automations start", href: docsHref("automations") },
    },
    {
        id: "what-wakes-it",
        question: "What can wake it?",
        answer: [
            "Opening it, a schedule, a webhook, a Slack or Telegram message, and a Discord mention if you switch that on.",
            "A webhook that finds it asleep is told to try again in a minute. Slack and Telegram do. GitHub does not, so press Redeliver there for an event sent while it slept.",
        ],
    },
    {
        id: "free-conditions",
        question: "What does the free size ask for?",
        answer: [
            `A Google account linked to yours, or a Gmail address you signed in with. You get one free sandbox with ${FREE_TIER.monthlyHours} awake hours a month, ${hosted.newAccountHours} of them in ${rampSpan}. It is removed after ${idleWeeks} weeks unopened, and we email you first.`,
        ],
        more: { label: "The privacy policy", href: "/privacy/" },
    },
    {
        id: "leave-the-cloud",
        question: "Can I move it to my own machine later?",
        answer: [
            "Yes. Export the sandbox as a bundle and bring it in on one running on your computer or server. There it has no hour limit and costs nothing.",
        ],
        more: { label: "Export and bring in", href: `${docsHref("sandbox-definitions")}#export` },
    },
];

export const cloudContent = {
    eyebrow: "Cloud sandbox",
    // The no-break space keeps each sentence whole where the heading takes two lines.
    heading: "Shut the laptop. Your\u00a0agents keep working.",
    sub: "A machine of its own in the cloud, opened from any browser, with nothing to install.",
    start: "Start a cloud sandbox",
    facts: [`${FREE_TIER.monthlyHours} hours free every month`, "No card", "Ready in about a minute"],
    day: {
        title: "One day, hour by hour",
        caption: "Each bar is ten minutes.",
        phases: { person: "You are there", agents: "Agents alone", idle: "Nothing to do", asleep: "Asleep" },
    },
    first: { heading: "From the button to a first agent", caption: "Without an AI plan, a Google account connects one at no charge." },
    hours: {
        heading: "Pick the size by its hours",
        lede: "Start free: a sandbox keeps its address and disk when you resize it.",
        question: "Awake on a working day",
        weekdays: "Weekdays",
        everyDay: "Every day",
        // Where a month asks for more than any size of ours gives: the honest answer is a machine without a meter.
        own: { name: "Your own server", price: "Free", hours: "No limit", shape: "Whatever it has, never metered", start: "Use your own server" },
        past: `Past ${largest.monthlyHours} hours, use a machine of your own.`,
        terms: { label: "Every condition, on Pricing", href: "/pricing/" },
    },
    holds: {
        heading: "We run the machine. The work stays yours.",
        lede: "Each sandbox is a virtual machine of its own at Fly.io, with its own disk.",
        machine: { title: "A machine we rent for you", detail: "Stockholm or Ashburn, by where you are" },
        inside: ["Files and git history", "Conversations", "Passwords and keys", "The tools you add"],
        you: { title: "You", line: "Any browser, any device" },
        yours: "open, read, change",
        us: { title: "intentic", line: "Starts, stops, resizes, updates" },
        ours: "power and updates",
        limit: "We do not read what is in it.",
        more: { label: "What we can reach", href: "/privacy/" },
    },
    faq,
};
