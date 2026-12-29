import type { ComparePage } from "../types";

/** /compare/warp/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "warp",
        name: "Warp",
        url: "https://www.warp.dev/",
        navLabel: "intentic vs Warp",
        menuBlurb: "Cloud factories that hold the repository on Warp's runners.",
        family: "cloud",
        heading: "Warp vs intentic: Oz, Warp Factories or agents on your machine",
        shortAnswer:
            "Choose Warp when the repository is checked out on Warp's computers, and intentic when it stays in a Docker sandbox on your computer or on a hosted machine the platform operates.",
        sub: "Oz still runs existing cloud agent workflows. New factories are defined in code on Start, Scale, or Enterprise.",
        theirPitch:
            "Warp is an open source terminal and an agent CLI, plus factories defined in code that check the repository out on runners that Warp hosts or on an Enterprise worker.",
        verdict: [
            "Warp checks the repository out on computers it operates. Enterprise can move that checkout onto your worker. Warp still coordinates the run, and transcripts stay in Warp's storage unless you move them.",
            "Factory runs draw from the team's shared balance and do not sign in with a personal Claude, ChatGPT, or Codex subscription. intentic runs Claude, Codex, Gemini, and Grok on the plan you already have and does not meter tokens.",
        ],
        overlap: {
            title: "Claude Code and Codex after the window closes",
            body: "Both can run Claude Code and Codex and keep the run going after you close the window, when the host stays up.",
        },
        differences: [
            {
                title: "Managed runners or your own machine",
                body: "Warp-hosted Linux is a fresh Docker container, and macOS and Windows are fresh VMs. An Enterprise worker can run that checkout on your Docker, Kubernetes, or host. intentic runs each agent in a Docker sandbox on your computer or on a hosted machine the platform operates.",
            },
            {
                title: "Factories as code or a fleet board",
                body: "A factory file names repositories, secrets, workers, and stages, and a foreman returns a pull request. The repository's permissions decide the merge. intentic gives each conversation its own git worktree, and you review that diff before it merges.",
            },
            {
                title: "A terminal or a workspace",
                body: "The Warp terminal runs Claude Code, Codex, Gemini CLI, and other agents in the session, and the agent CLI runs in any terminal. intentic is the browser around a Docker sandbox for Claude, Codex, Gemini, and Grok, and you keep the terminal you already use.",
            },
        ],
        table: [
            { label: "Product", intentic: "A Docker sandbox on your computer or a hosted machine", them: "A terminal, an agent CLI, and cloud factories" },
            { label: "Licence", intentic: "MIT, including the sandbox. No feature tiers.", them: "Terminal client AGPL-3.0, UI crates MIT. Factories is hosted." },
            { label: "Cloud runners", intentic: "Your computer, or a hosted machine. A laptop sandbox stops when the laptop sleeps.", them: "Fresh Linux containers and macOS and Windows VMs.", theirs: true },
            { label: "Orchestration", intentic: "One git worktree per conversation, reviewed before merge.", them: "A factory definition and a foreman that dispatches workers.", theirs: true },
            { label: "Triggers", intentic: "Webhooks and live events.", them: "Slack, Teams, Linear, Jira, GitHub, GitLab, and Azure DevOps.", theirs: true },
            { label: "Self-hosting", intentic: "The workspace runs on your hardware by default.", them: "Enterprise workers only. Warp still coordinates the run." },
            { label: "Teams", intentic: "Sharing is included. Invite a teammate by email.", them: "SAML SSO and multiple admins on Scale.", theirs: true },
        ],
        pickThem:
            "Pick Warp for macOS and Windows runners and a factory that opens a pull request from Slack, Linear, or GitHub while your laptop is closed. Pick the Enterprise worker when the checkout has to stay on your network and Warp still coordinates the run.",
        faq: [
            {
                question: "What is Warp Oz, and is it now Warp Factories?",
                answer: "Oz is still the cloud agent product for existing standalone workflows, with its web app, oz CLI, and SDKs. Warp Factories is the separate product for new workflows defined in code.",
            },
            {
                question: "Is Warp open source?",
                answer: "The terminal client is open source. The UI crates are MIT and the rest of that repository is AGPL-3.0. Factories is a hosted service. intentic is MIT, including the sandbox.",
            },
            {
                question: "Warp vs Claude Code: what is the difference?",
                answer: "Claude Code is Anthropic's coding agent. Warp can run it in the terminal or as a factory harness, and those factory runs do not sign in with a personal Claude subscription. intentic runs that same agent in a Docker sandbox on the plan you already have.",
            },
            {
                question: "Can Warp cloud agents run on my own infrastructure?",
                answer: "Yes, on an Enterprise plan. The worker runs the task on your Docker, Kubernetes, or host, and Warp still routes the run. Transcripts stay in Warp's storage unless you move them.",
            },
            {
                question: "What are the best Warp alternatives?",
                answer: "It depends on which Warp you mean. Another terminal can run Claude Code or Codex. For a managed cloud agent, compare Devin or Codex cloud. For a Docker sandbox on your own Claude, Codex, Gemini, or Grok plan, compare intentic.",
            },
            {
                question: "Does Warp work on Windows and Linux?",
                answer: "Yes. The terminal has Windows x64 and ARM64 builds and Linux deb, rpm, and AppImage packages, and Warp-hosted runners include Windows and macOS VMs.",
            },
        ],
        sources: [
            { label: "Homepage", url: "https://www.warp.dev/" },
            { label: "Oz", url: "https://www.warp.dev/oz" },
            { label: "From Oz to Warp Factories", url: "https://docs.warp.dev/platform/transitioning-from-oz/" },
            { label: "Factories", url: "https://docs.warp.dev/factories/" },
            { label: "Runners", url: "https://docs.warp.dev/factories/runners/" },
            { label: "Factory security", url: "https://docs.warp.dev/factories/security/" },
            { label: "Self-hosting", url: "https://docs.warp.dev/factories/self-hosting/" },
            { label: "Factory billing", url: "https://docs.warp.dev/support-and-community/plans-and-billing/factory-billing/" },
            { label: "Third-party CLI agents", url: "https://docs.warp.dev/agents/cli-agents/overview/" },
            { label: "Source and licence", url: "https://github.com/warpdotdev/warp" },
        ],
        verifiedOn: "2026-12-29",
        meta: {
            title: "Warp Oz & Factories Alternative: Self-Hosted Agents | intentic",
            description: "Warp Factories checks the repository out on Warp's runners and bills each run from a shared balance. intentic keeps the checkout in a Docker sandbox on your own model plan.",
            datePublished: "2026-10-19",
        },
    } satisfies ComparePage;

export default page;
