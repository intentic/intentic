import type { ComparePage } from "../types";

/** /compare/intent/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "intent",
        name: "Intent",
        url: "https://intentapp.dev/",
        navLabel: "intentic vs Intent",
        menuBlurb: "Specialist agents share a living spec on your computers.",
        family: "orchestrators",
        heading: "intentic vs Intent (Augment Code): unrelated agent workspaces compared",
        shortAnswer: "Choose Intent to coordinate specialist agents from one living spec on computers you run, and intentic to run each agent in a Docker sandbox you review before merge.",
        sub: "Intent began as Augment Code's workspace and now lives at intentapp.dev.",
        theirPitch: "Intent is a free Apache-2.0 desktop app that coordinates coding agents from a living spec on computers you operate.",
        verdict: [
            "A Product Manager can write the spec, you approve it, and a Developer and other specialists build from that note, each on a provider you pick. Phone apps remote a paired computer, and that computer has to stay on.",
            "intentic runs one agent per conversation in a Docker container and its own git worktree, on your computer or a hosted machine the platform operates. The model stays on your Claude, Codex, Gemini, or Grok plan, and intentic does not meter tokens.",
        ],
        overlap: { title: "Agents on your subscriptions, each task in a worktree", body: "Both run coding agents you sign in to yourself, give each task a git worktree, and show a diff you can review." },
        differences: [
            { title: "A living spec or a plan per conversation", body: "Specialists share one spec, and you can approve it before a Developer builds. Agents may commit as they go, or you accept or reject the diff. An intentic sandbox runs one agent. It edits without a permission prompt, on its own git worktree. You review the diff before it merges." },
            { title: "Desktop app or browser workspace", body: "Intent's main app is macOS, with Windows and Linux in alpha. Phone apps remote a computer you keep on, and you can run its web app on a server you operate. intentic opens in a browser, including on a phone, and has a desktop app for Windows and Linux." },
            { title: "Moving work between machines", body: "Intent stores a workspace on one computer, including intentd on a Linux server, Mac, or Windows PC, and you can transfer it to another paired machine. A hosted intentic sandbox keeps working after you close the laptop, because the platform operates that machine. A sandbox on your laptop stops when the laptop sleeps." },
        ],
        table: [
            { label: "Maker and licence", intentic: "MIT, free to self-host. Hosted machine $0 for 40 awake hours a month, or Standard at $20. No feature tiers", them: "The Intent Authors. Apache-2.0. Originated as Intent by Augment" },
            { label: "Planning", intentic: "One agent per conversation. Review the diff before merge", them: "Living spec that specialists share. You can approve it before they build", theirs: true },
            { label: "Agents", intentic: "Claude, Codex, Gemini, and Grok on your plan", them: "Auggie, Claude Code, Codex, Cursor, Antigravity, Grok Build, OpenCode, DeepSeek Harness, Pi, and Unsloth" },
            { label: "Clients", intentic: "Browser, including a phone. Desktop app on Windows and Linux", them: "macOS app. Windows and Linux alpha. iPhone, iPad, and Android remotes", theirs: true },
            { label: "Isolation", intentic: "Docker container and a git worktree per conversation", them: "Git worktree per workspace, or the folder itself" },
            { label: "Remote work", intentic: "Your computer, or a hosted machine the platform operates", them: "intentd or a web app on a computer you run. Transfer a workspace between machines" },
            { label: "Integrations", intentic: "GitHub, GitLab, Redmine, and Sentry", them: "GitHub, GitLab, Linear, Sentry, and MCP servers" },
        ],
        pickThem: "Pick Intent when specialists should share one spec, you want the Mac app, and phone apps should remote computers you keep on. The app is free.",
        faq: [
            { question: "Is intentic the same as Intent by Augment Code?", answer: "No. intentic and Intent are unrelated products from different companies. Intent began as Augment Code's agent workspace and is now the app at intentapp.dev." },
            { question: "What is Augment Intent?", answer: "Intent is a free desktop app that coordinates coding agents from a living spec on computers you run. Augment introduced it in February 2026, and that post described a public beta on Augment credits. The product page now redirects to intentapp.dev, and the notice says it originated as Intent by Augment." },
            { question: "Is Intent open source?", answer: "Yes. The docs license Intent under Apache 2.0. intentic is MIT and free to self-host. The only thing intentic sells is a hosted machine." },
            { question: "Does Intent work on Windows and Linux?", answer: "Windows and Linux desktop builds are in alpha, and macOS is the main app. intentd can run on a Linux server, a Mac, or a Windows PC. intentic opens in a browser. Its sandbox needs a Docker host." },
            { question: "Which agents does Intent support?", answer: "Intent supports Augment Auggie, Claude Code, Cursor, DeepSeek Harness, Google Antigravity, Grok Build, Codex, OpenCode, Pi, and Unsloth, each on your own account. Specialists in one workspace can use different providers, and a turn that hits a limit can retry on another." },
            { question: "Augment Intent vs Claude Code: what is the difference?", answer: "Claude Code is a single coding agent, and Intent can run it as one specialist among several that share a spec. intentic also runs Claude Code, in a Docker sandbox with its own git worktree, and you review the diff before it merges." },
        ],
        sources: [
            { label: "Intent homepage", url: "https://intentapp.dev/" },
            { label: "Intent docs", url: "https://intentapp.dev/docs" },
            { label: "Remote machines and web app", url: "https://intentapp.dev/docs/remote" },
            { label: "Intent Mobile", url: "https://intentapp.dev/mobile" },
            { label: "Notice and licence lineage", url: "https://github.com/intent-hq/intent/blob/main/NOTICE" },
            { label: "Apache-2.0 licence", url: "https://raw.githubusercontent.com/intent-hq/intent/main/LICENSE" },
            { label: "Augment launch post", url: "https://www.augmentcode.com/blog/intent-a-workspace-for-agent-orchestration" },
            { label: "Augment product page, now a redirect", url: "https://www.augmentcode.com/product/intent" },
        ],
        verifiedOn: "2026-12-29",
        meta: { title: "intentic vs Intent (Augment Code): Not the Same Product", description: "Intent coordinates specialist agents from a living spec on computers you run. intentic runs each agent in a Docker sandbox and you review the diff before merge.", datePublished: "2026-10-19" },
    } satisfies ComparePage;

export default page;
