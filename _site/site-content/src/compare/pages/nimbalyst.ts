import type { ComparePage } from "../types";
import { PUBLISHED } from "../hub";

/** /compare/nimbalyst/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "nimbalyst",
        name: "Nimbalyst",
        url: "https://nimbalyst.com/",
        navLabel: "intentic vs Nimbalyst",
        menuBlurb: "Desktop agents, visual editors, and phone review.",
        family: "orchestrators",
        heading: "Nimbalyst vs intentic: compare open-source workspaces",
        shortAnswer: "Choose Nimbalyst for desktop agents with visual editors and a phone remote, and intentic for a sandbox on your computer or a hosted machine, with review before merge.",
        sub: "Teams is free during beta. Sharing in intentic is part of the free software, and the charge is a hosted machine.",
        theirPitch: "Nimbalyst is a macOS, Windows, and Linux app that runs Claude Code and Codex on your machine. Visual editors open the docs, diagrams, and mockups, and an iPhone steers the sessions that stay on that desktop.",
        verdict: [
            "Nimbalyst runs Claude Code and Codex on the desktop that holds the repository. intentic runs each agent in a Docker sandbox, on your computer or a hosted machine, in its own git worktree. The run continues after you close the browser. A sandbox on a laptop stops while the laptop sleeps.",
            "Both apps are MIT, and Nimbalyst's collaboration server is a separate project. intentic has no feature tiers. Standard hosting is $20 a month, a $0 size exists, and you bring your own AI account.",
        ],
        overlap: { title: "A worktree and a diff you accept", body: "Both can isolate a session in its own git worktree and show the edits before you accept them. Nimbalyst reviews them in the file. intentic reviews them before they merge into your checkout." },
        differences: [
            { title: "Visual editing or sandbox management", body: "Nimbalyst edits markdown, mockups, Mermaid, Excalidraw, spreadsheets, and code in the same window as the agent. intentic is the sandbox and the review around the agents." },
            { title: "Nimbalyst pricing and collaboration", body: "One person pays nothing. Teams shares documents and trackers while each person's agents stay on their own machine. The collaboration server is outside the MIT repo. intentic's paid product is a hosted machine." },
            { title: "Mobile review and scheduled tasks", body: "The iOS app replies to sessions and approves diffs while they run on the paired desktop. Schedules fire only while Nimbalyst is open, and a missed time is skipped. intentic schedules work on a host you choose, including a hosted machine." },
        ],
        table: [
            { label: "Software licence", intentic: "MIT, shared workspaces included", them: "MIT desktop and iOS. Collaboration server is separate" },
            { label: "Personal price", intentic: "Free software. Hosted machines at $0 or $20 a month. Your AI account", them: "Free for one person. Teams free during beta, then paid" },
            { label: "Visual documents", intentic: "Repository files, reviewed as diffs", them: "Markdown, mockups, diagrams, spreadsheets, and code", theirs: true },
            { label: "Operating systems", intentic: "Browser. Sandbox on your computer or a hosted machine", them: "Native apps for macOS, Windows, and Linux", theirs: true },
            { label: "Mobile workflow", intentic: "The browser", them: "iOS app for replies, diff approval, and alerts", theirs: true },
            { label: "Scheduled work", intentic: "A host you choose, including a hosted machine", them: "Only while the app is open. A missed time is skipped" },
        ],
        pickThem: "Pick Nimbalyst for specs, diagrams, and mockups beside code on your own computer, with an iPhone that can approve a diff away from the desk.",
        faq: [
            { question: "Is Nimbalyst free, and what does Teams cost?", answer: "The app is free for one person, and Teams is free during beta. A paid subscription starts after launch, and Nimbalyst's 7 December 2026 comparison still lists $20 per user a month or $200 a year. Model charges stay on your agent account." },
            { question: "Is Nimbalyst open source?", answer: "The desktop and iOS apps are MIT. Team sharing uses a separate collaboration server. intentic's MIT software includes shared workspaces." },
            { question: "Does Nimbalyst support Windows, Linux and mobile?", answer: "Yes. The desktop app runs on macOS, Windows, and Linux. The iOS app monitors sessions, replies, and approves changes while the agents keep running on that desktop." },
            { question: "Nimbalyst vs Cursor or VS Code: is it a full IDE replacement?", answer: "No. Nimbalyst is an agent workspace with visual editors, and the repository stays ordinary files, so Cursor or VS Code can stay open beside it. Use it when the spec, the diagram, and the code belong in one session." },
            { question: "Nimbalyst vs Conductor or Superset: what is different?", answer: "Nimbalyst is the visual workspace, with each agent on your desktop. Its December 2026 comparison calls Conductor a Mac app joining Meta, and calls Superset by its new name, Paradev. intentic is the shared sandbox and the review before merge." },
            { question: "Can Nimbalyst schedule agent tasks?", answer: "Yes. Daily, weekly, and interval runs live in markdown and stay off until you enable them. They run only while Nimbalyst is open, and a closed app skips that slot. intentic runs that schedule on a host you choose, including a hosted machine." },
        ],
        sources: [
            { label: "Product", url: "https://nimbalyst.com/product/" },
            { label: "Open source", url: "https://nimbalyst.com/open-source/" },
            { label: "Licence", url: "https://github.com/Nimbalyst/nimbalyst/blob/main/LICENSING.md" },
            { label: "Teams", url: "https://nimbalyst.com/docs/team-collaboration/overview/" },
            { label: "Listed Teams price", url: "https://nimbalyst.com/blog/best-agent-management-tools-2026/" },
            { label: "Automations", url: "https://nimbalyst.com/docs/session-management/automations/" },
        ],
        verifiedOn: "2026-12-29",
        meta: { title: "Nimbalyst Alternative: Pricing & Workflows | intentic", description: "Nimbalyst runs Claude Code and Codex on your desktop and edits docs and mockups with them. intentic runs each agent in a sandbox and reviews the diff before merge.", datePublished: PUBLISHED },
    } satisfies ComparePage;

export default page;
