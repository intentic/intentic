import type { ComparePage } from "../types";
import { docsHref } from "../../docs";
import { PUBLISHED } from "../hub";

/** /compare/openclaw/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
    slug: "openclaw",
    name: "OpenClaw",
    url: "https://openclaw.ai/",
    navLabel: "intentic vs OpenClaw",
    menuBlurb: "A personal assistant in your chats, on your computer.",
    family: "assistants",
    heading: "OpenClaw alternatives for coding: compare intentic",
    shortAnswer:
        "Choose OpenClaw for a reply in the chats you already use, and intentic for a repository change you review before it merges.",
    sub: "OpenClaw's Gateway stays on a computer you leave running. intentic runs each agent in a Docker sandbox on its own git worktree.",
    theirPitch:
        "OpenClaw, formerly Clawdbot and then Moltbot, is the MIT assistant for WhatsApp, Telegram, Slack, Discord, and iMessage on a computer you keep on. The Foundation sells nothing, and OpenAI is a donor, not the owner.",
    verdict: [
        "The computer running the Gateway has to stay awake, and the phone apps talk to that computer. intentic on a laptop stops when the laptop sleeps. A hosted machine keeps the sandbox awake. The $0 size caps awake hours.",
        "OpenClaw's plugins drive Claude Code and Codex, and sandboxing stays off until you enable it. intentic runs those agents in Docker on a branch.",
    ],
    overlap: {
        title: "MIT code on your own hardware",
        body: "Both are free to run on hardware you control. OpenClaw can run tasks on a schedule. Prompts still go to the model provider.",
    },
    differences: [
        {
            title: "Personal continuity or repository review",
            body: "OpenClaw keeps memory on the Gateway machine and answers in the chat you already have open. intentic keeps each coding task on its own git worktree and merges only after you review the diff.",
        },
        {
            title: "OpenClaw security needs configuration",
            body: "Sandboxing and exec approvals start off, so tools in the main session run on the host, and tools.elevated can send exec back there later. intentic runs the agent in Docker from the start. A hosted sandbox is a machine the platform operates.",
        },
        {
            title: "Pricing and self-hosted privacy",
            body: "OpenClaw charges nothing for the software. You pay the model provider and the computer, and a daily update check stays on until you disable it. intentic has no feature tiers and does not meter tokens. Hosted Standard is $20 a month on your own model plan.",
        },
    ],
    table: [
        {
            label: "Software price and licence",
            intentic: "Free MIT software. Hosted Standard is $20 a month",
            them: "Free MIT software. No paid tier and no hosted service",
        },
        {
            label: "Main workflow",
            intentic: "Coding tasks on git worktrees, reviewed before merge",
            them: "Personal tasks in the chats you already use",
            theirs: true,
        },
        {
            label: "Memory and channels",
            intentic: "Context for the repository task in front of you",
            them: "Memory on your machine, across WhatsApp, Telegram, Slack, and iMessage",
            theirs: true,
        },
        {
            label: "Coding tools",
            intentic: "Your Claude, Codex, Gemini, or Grok plan, in Docker",
            them: "Shell, files, browser, plus Claude Code and Codex plugins",
        },
        {
            label: "Work isolation",
            intentic: "Docker sandbox by default, and a git worktree per agent",
            them: "Off by default. Optional container or SSH sandbox",
        },
        {
            label: "Model privacy",
            intentic: "Your model plan. Hosted sandboxes run on intentic's machines",
            them: "Memory on your machine. Prompts go to your model provider",
        },
    ],
    together: {
        title: "Let an assistant request coding work",
        body: "An OpenClaw agent that can send an HTTP request can start an intentic automation. You review the branch it opens.",
        link: { label: "Set up an automation", href: docsHref("automations") },
    },
    pickThem:
        "Pick OpenClaw for mail, calendar, and reminders in WhatsApp, Telegram, Slack, or iMessage, on a computer you leave running. That same chat can start Claude Code or Codex.",
    faq: [
        {
            question: "Is OpenClaw free and open source?",
            answer: "Yes. It is MIT, and the Foundation sells no tier, hosted machine, or token. You pay the model provider and the computer that runs the Gateway. intentic is MIT with no feature tiers, and Hosted Standard is $20 a month.",
        },
        {
            question: "Is intentic a self-hosted OpenClaw alternative?",
            answer: "For repository work, yes. Run intentic on your computer and review the change before it merges. For WhatsApp or Telegram, keep OpenClaw. The phone needs that Gateway awake.",
        },
        {
            question: "OpenClaw vs Hermes Agent: what should I compare?",
            answer: "Compare channels, memory, where tools run, and whether the steward is the OpenClaw Foundation or Nous Research. intentic is for a reviewed change in a repository.",
        },
        {
            question: "Can OpenClaw write code and run in a sandbox?",
            answer: "Yes. Shell, files, a browser, and Claude Code or Codex plugins are included. Sandboxing stays off until you enable it, and tools.elevated can leave it. A managed worktree is not the review before merge.",
        },
        {
            question: "Is OpenClaw private and secure because it is self-hosted?",
            answer: "No. Memory stays on the Gateway machine, prompts go to your model provider and chat service, and sandboxing is off by default. The daily update check reports version and platform until you turn it off.",
        },
        {
            question: "What is a free OpenClaw alternative for coding?",
            answer: "Use OpenCode or the Codex CLI for the coding agent, intentic when the diff needs review, and Hermes Agent for another personal assistant. The model and the computer still cost money.",
        },
    ],
    sources: [
        { label: "Product", url: "https://openclaw.ai/" },
        { label: "Readme", url: "https://raw.githubusercontent.com/openclaw/openclaw/main/README.md" },
        { label: "Licence", url: "https://raw.githubusercontent.com/openclaw/openclaw/main/LICENSE" },
        { label: "Sandboxing", url: "https://docs.openclaw.ai/gateway/sandboxing" },
        { label: "Why OpenClaw", url: "https://docs.openclaw.ai/start/why-openclaw" },
        { label: "Name history", url: "https://docs.openclaw.ai/start/lore" },
    ],
    verifiedOn: "2026-12-29",
    meta: {
        title: "OpenClaw Alternatives for Coding & Self-Hosting | intentic",
        description:
            "OpenClaw is the MIT assistant in your chats, formerly Clawdbot. intentic runs Claude, Codex, Gemini, or Grok in Docker and reviews the diff before merge.",
        datePublished: PUBLISHED,
    },
} satisfies ComparePage;

export default page;
