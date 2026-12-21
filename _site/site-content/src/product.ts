import { FREE_TIER, PAID_TIERS } from "@intentic/constants";
import { hosted } from "./hosted";
import type { ShotImage } from "./landing";
import { APP_URL, HOSTED_START_URL } from "./site";

// Feature pages: one per slug (run, connect, automate, review); the nav label is a separate, value-first
// string, decoupled from the slug and the URL on purpose. Every `src` is a real screenshot from
// `_tools/e2e/shots/capture.mts`; a diagram appears only where no honest screenshot exists.

/** How a shot is framed on the page: a browser window, a phone, or the bare image. */
export type ShotFrame = "browser" | "phone" | "bare";

export interface ProductShot extends ShotImage {
    frame: ShotFrame;
    /** The pill in the browser frame's title bar. Where in the app this was taken. */
    label?: string;
}

/** A figure drawn in markup rather than screenshotted: the parts of the story that have no single screen. */
export type ProductFigure =
    | "worktrees"
    | "shared-surfaces"
    | "integrations"
    | "automate"
    | "ownership"
    | "platform-boundary"
    | "prompt-vs-environment"
    | "sharing"
    | "teammate";

export interface ProductBlock {
    /** An anchor another page links to (`/features/connect/#platform`). */
    id?: string;
    title: string;
    /** One sentence, sixteen words at most (DESIGN.md, "Words"). */
    body: string;
    /** Ten words at most each. A lead before ": " is set as the bullet's name. */
    bullets?: string[];
    shot?: ProductShot;
    figure?: ProductFigure;
}

/** One verifiable number or fact under the hero: never an estimate, never a benchmark we didn't run. */
export interface ProductFact {
    value: string;
    label: string;
}

export interface ProductPage {
    slug: string;
    /** Menu label and page eyebrow; value-first, independent of the slug. */
    navLabel: string;
    /** The one line of scent under the label in the mega-menu: kept to a few words. */
    menuBlurb: string;
    /** The mega-menu row's icon key, resolved by the site's `navIcons`. */
    icon: string;
    heading: string;
    sub: string;
    /** Exactly one of `hero`/`heroFigure` is set per page; Automations is the only diagram-led one. */
    hero?: ProductShot;
    heroFigure?: ProductFigure;
    // Dedicated capture for the mega-menu's 16:10 preview box, when the page's `hero` crops badly there.
    menuShot?: ShotImage;
    facts: ProductFact[];
    blocks: ProductBlock[];
    // Links to the guide answering this page's question for someone who doesn't know intentic exists yet.
    guide: { slug: string; question: string };
    meta: { title: string; description: string; datePublished: string };
}

export const productHref = (slug: string): string => `/features/${slug}/`;

const PUBLISHED = "2026-08-09";

export const productPages: ProductPage[] = [
    {
        slug: "run",
        navLabel: "Agent Workspace",
        menuBlurb: "Many agents, one board",
        icon: "agents",
        heading: "Run many agents. See which one needs you.",
        sub: "One board shows every agent's status, changes and cost at once.",
        menuShot: {
            name: "menu-run",
            alt: "The agents board: one agent asking a question, three at work and three finished.",
        },
        hero: {
            name: "hero-agents",
            alt: "The intentic agents board over a misty forest: one agent in Attention with a question for you, three in Active, and three in Finished, where a soft-delete migration offers Land now above release notes already landed and a nightly dependency audit started from Discord. Every card shows model, branch, cost and diff stats.",
            frame: "browser",
            label: "acme-shop · /agents",
        },
        facts: [],
        blocks: [
            {
                title: "See what needs your attention first",
                body: "An agent that needs a decision waits in the Attention lane.",
                bullets: ["Question, approval or merge conflict: one action clears each", "Everything else keeps running while you answer"],
            },
            {
                title: "See status and cost at a glance",
                body: "Each card shows model, branch, turns, tokens, cost and the current diff.",
                shot: {
                    name: "mobile-fleet",
                    alt: "The same fleet board on a phone: agent cards stacked in one column with model, branch, cost and diff stats.",
                    frame: "phone",
                },
            },
            {
                title: "Fan out across models and machines",
                body: "A turn can start child agents on any provider, each a conversation you review.",
                bullets: ["Claude can hand work to Cursor, Codex to Claude", "Runners on your other machines return git branches here"],
            },
            {
                title: "Isolated by construction",
                body: "Each agent works in its own git worktree, so no two collide.",
                figure: "worktrees",
            },
        ],
        guide: { slug: "run-multiple-coding-agents-in-parallel", question: "Can several AI coding agents work on the same repository at once?" },
        meta: {
            title: "Run coding agents in parallel, one worktree each · intentic",
            description:
                "Run ten coding agents at once and see which needs you: attention lanes, per-agent cost and diffs, one git worktree each, the whole fleet on one board.",
            datePublished: PUBLISHED,
        },
    },
    {
        slug: "connect",
        navLabel: "Integrations",
        menuBlurb: "Wire in outside systems",
        icon: "integrations",
        heading: "Connect agents to the systems they need.",
        sub: "Connect GitHub, Postgres, Stripe, Discord or any MCP server.",
        menuShot: {
            name: "menu-connect",
            alt: "The capability catalog: GitHub, GitLab, npm, Sentry, PostHog and more, grouped by what each is for.",
        },
        hero: {
            name: "stage-connect",
            alt: "The capability catalog grouped by Platform, Code & issues, Observability, Data, Communication and Business & docs: Docker, GitHub, GitLab, npm, Sentry, PostHog, PostgreSQL, MySQL, Discord, Slack, Notion and Stripe among them, the connected ones marked with a check.",
            frame: "browser",
            label: "acme-shop · /capabilities",
        },
        facts: [
            { value: "25", label: "capabilities in the catalog" },
            { value: "0", label: "credentials the platform reads" },
            { value: "Any MCP", label: "server or Claude Code plugin" },
        ],
        blocks: [
            {
                title: "See what a connection adds before you save it",
                body: "Before you paste a token, see the skill, secret and tool it adds.",
                shot: {
                    name: "capability-add",
                    alt: "The GitLab capability before it is connected: a name, the instance URL, an access token and a Git access switch, and beside them what it will add to the sandbox: a skill the agent loads next turn and a secret injected into its environment, never written to disk.",
                    frame: "browser",
                    label: "acme-shop · /capabilities/gitlab",
                },
            },
            {
                id: "platform",
                title: "The credential never leaves the sandbox",
                body: "Secrets stay in your sandbox and are injected into each turn.",
                figure: "platform-boundary",
            },
            {
                title: "The systems around one sandbox",
                body: "A few capabilities turn an agent into a specialist for a real job.",
                figure: "integrations",
            },
            {
                title: "Talk to it where your team already works",
                body: "@mention the agent in Discord or Slack and it replies in the thread.",
                figure: "teammate",
            },
            {
                title: "Put it on your own website",
                body: "One script tag adds a chat bubble your agent answers.",
                bullets: [
                    "Read-only by default: read, search and fetch",
                    "Each visitor: a throwaway worktree behind a bot check",
                    "Every chat opens on your board",
                ],
                shot: {
                    name: "visitor-chat",
                    alt: "A robotics company's website with the Visitor chat widget open in the corner: the agent greets the visitor, the visitor asks whether the arms work outdoors, and the agent answers with the IP66 rating and a cold-weather caveat, then offers to open a ticket.",
                    frame: "browser",
                    label: "a customer's site",
                },
            },
        ],
        guide: { slug: "give-an-ai-agent-database-and-api-access-safely", question: "Should an AI coding agent ever hold your database password?" },
        meta: {
            title: "Connect coding agents to GitHub, databases & MCP · intentic",
            description:
                "Connect an agent to GitHub, PostgreSQL, Sentry, Stripe, Discord, SSH or any MCP server. Each installs a real tool, and its key never leaves your sandbox.",
            datePublished: PUBLISHED,
        },
    },
    {
        slug: "automate",
        navLabel: "Automations",
        menuBlurb: "On a pipeline, issue or schedule",
        icon: "automations",
        heading: "Start an agent automatically.",
        sub: "Choose a schedule or an event, and an optional check decides each run.",
        // Explains the mechanism itself; a screenshot of results only shows the result. Same drawing as automate.ts.
        heroFigure: "automate",
        menuShot: {
            name: "menu-automate",
            alt: "The Automations screen: two code chores, one woken when work lands and one on a nightly schedule, each with when it last ran and its switch.",
        },
        facts: [
            { value: "6 events", label: "push, alert, payment, email, chat, cron" },
            { value: "1 check", label: "approves or skips each run" },
            { value: "Fresh session", label: "its own transcript and checkout" },
        ],
        blocks: [
            // Jobs before mechanism: a reader asks what to automate before how. Triggers here match /docs/automations/.
            {
                title: "Six jobs you could automate today",
                body: "Each is a trigger, a prompt and the choices about who runs it.",
                bullets: [
                    "A pipeline fails: an agent fixes the build on a branch",
                    "A new issue: it reproduces, labels and proposes a fix",
                    "Nightly: a dependency audit, filed as a chore",
                    "Weekly: release notes drafted from what landed",
                    "A Discord mention: it answers with the repository open",
                    "A site visitor asks: it answers, or holds it for you",
                ],
            },
            {
                title: "Control what starts and what it can do",
                body: "Each run uses the identity, model, permissions and limits you set.",
            },
            {
                title: "See every automated run on the board",
                body: "An automated agent appears like any other: its own card, diff and review.",
                shot: {
                    name: "hero-agents",
                    alt: "The intentic agents board over a misty forest: one agent in Attention, three in Active, and three in Finished, among them a nightly dependency audit an automation started from a Discord message. Every card shows model, branch, cost and diff stats.",
                    frame: "browser",
                    label: "acme-shop · /agents",
                },
            },
            {
                title: "One run can wake the next",
                body: "Triage wakes the fixer, and the fixer wakes the reviewer.",
            },
        ],
        guide: {
            slug: "keep-a-coding-agent-running-after-you-close-your-laptop",
            question: "Will a coding agent keep working after you close your laptop?",
        },
        meta: {
            title: "Automate coding agents on schedules & webhooks · intentic",
            description:
                "Start an agent from a push, alert, payment, email, chat or schedule. You set its permissions, and every run opens a session you can watch.",
            datePublished: PUBLISHED,
        },
    },
    {
        slug: "review",
        navLabel: "Approvals",
        menuBlurb: "Approve every change first",
        icon: "approvals",
        heading: "It proposes. You approve. Nothing merges unread.",
        sub: "Review every file of a change before you accept it.",
        menuShot: {
            name: "menu-review",
            alt: "A finished agent's work under review: its four files grouped by repository and the users route's diff, with Land now.",
        },
        hero: {
            name: "chat-plan",
            alt: "The docked chat: the task as the person wrote it, the agent's thinking, its four-step plan for adding Stripe checkout, and the bar pinned over the composer that waits for a yes: Approve, Keep planning or Read plan.",
            frame: "bare",
        },
        facts: [
            { value: "Plan first", label: "it proposes, then waits for you" },
            { value: "Permission dial", label: "how far it goes unattended" },
            { value: "Accept or discard", label: "one button each" },
        ],
        blocks: [
            {
                title: "The plan is the contract",
                body: "Before editing, it names the files it will touch; approved, the plan becomes a to-do list.",
                bullets: [
                    "Thinking, tool calls and to-dos stream live",
                    "Steer mid-turn: your message joins the running turn",
                    "Unblock an agent from your phone with one tap",
                ],
            },
            {
                title: "Permission is a dial, not a switch",
                body: "Set each turn's freedom: strict for a migration, loose for a changelog.",
            },
            {
                title: "Reviewed by file, not by wall of text",
                body: "A 400-line change reads as six files, each marked until you look.",
                shot: {
                    name: "workspace-changes",
                    alt: "The workspace Changes tab: six uncommitted files grouped by repo with their line counts, and CheckoutPanel.tsx open beside the list as a side-by-side diff.",
                    frame: "browser",
                    label: "acme-shop · /workspace",
                },
            },
            {
                title: "The review boundary is a real branch",
                body: "Accepting the agent's work adds ordinary git changes you can stage, amend or revert.",
                figure: "worktrees",
            },
            {
                title: "Steer it by what it knows, not by nagging",
                body: "Equip the model with better context and tools each turn.",
                figure: "prompt-vs-environment",
            },
            {
                title: "One workspace, two operators",
                body: "You open the same editor, files and terminal the agent uses.",
                figure: "shared-surfaces",
            },
        ],
        guide: { slug: "review-ai-generated-code-changes", question: "Is an AI agent's summary of its own diff enough to merge on?" },
        meta: {
            title: "Review AI agent code changes before they land · intentic",
            description:
                "Every agent starts in plan mode, permission is a per-turn dial, and finished work is reviewed diff by diff before anything lands in your tree.",
            datePublished: PUBLISHED,
        },
    },
];

export const productPage = (slug: string): ProductPage | undefined => productPages.find((page) => page.slug === slug);

// THE FOUR MACHINES a workspace can run on, as data: one source for the Product menu's strip, the footer and the
// /where-it-runs/ hub, so a name or a price cannot say one thing in the bar and another on the page. Each option
// answers the same questions, which is what lets the hub set them as one table: the questions once, as its column
// heads, and a short value in each cell (five words or so; the detail is on the option's own page).

export const WHERE_IT_RUNS_PATH = "/where-it-runs/";

/** The setup screen opened on "a machine of mine": it hands out the one-line command with a setup code in it. */
export const MINE_SETUP_URL = `${APP_URL}/setup?machine=mine`;

export type RunOptionId = "cloud" | "desktop" | "server" | "os";

export interface RunOption {
    id: RunOptionId;
    /** Its name in the menu, the footer and the hub's column head. */
    label: string;
    /** The menu tile's second line: a few words, the one thing that sets it apart. */
    blurb: string;
    /** Glyph key (site/src/lib/navIcons.ts). */
    icon: string;
    /** Where the menu sends a reader to read about it. */
    href: string;
    /** The hub's answers, one per column of its table. */
    whose: string;
    price: string;
    /** The ceiling on awake hours, or "None". */
    hours: string;
    asks: string;
    /** Whether it keeps working with the reader's laptop shut, and the condition where there is one. */
    away: { works: boolean; note?: string };
    start: { label: string; href: string };
}

export const runOptions: readonly RunOption[] = [
    {
        id: "cloud",
        label: "Cloud sandbox",
        blurb: "No install",
        icon: "cloud",
        href: `${WHERE_IT_RUNS_PATH}#cloud`,
        whose: "Ours",
        price: `Free, or from $${PAID_TIERS[0]?.priceUsd}`,
        hours: `${FREE_TIER.monthlyHours} a month free`,
        asks: "A sign-in, no card",
        away: { works: true, note: `Sleeps after ${hosted.idleStopMinutes} idle minutes` },
        start: { label: "Start a cloud sandbox", href: HOSTED_START_URL },
    },
    {
        id: "desktop",
        label: "Desktop app",
        blurb: "Windows, Linux",
        icon: "desktop",
        href: "/download/",
        whose: "Your computer",
        price: "Free",
        hours: "None",
        asks: "An installer; on a Mac, a command",
        away: { works: false, note: "Only while it is awake" },
        start: { label: "Download the app", href: "/download/" },
    },
    {
        id: "server",
        label: "Your server",
        blurb: "One command",
        icon: "server",
        href: `${WHERE_IT_RUNS_PATH}#server`,
        whose: "A server you own or rent",
        price: "Free",
        hours: "None",
        asks: "One pasted command",
        away: { works: true },
        start: { label: "Get the command", href: MINE_SETUP_URL },
    },
    {
        id: "os",
        label: "Intentic OS",
        blurb: "A spare PC",
        icon: "os",
        href: "/os/",
        whose: "A spare PC",
        price: "Free",
        hours: "None",
        asks: "A USB stick; erases its disk",
        away: { works: true },
        start: { label: "Get Intentic OS", href: "/os/" },
    },
];
