import type { ComparePage } from "../types";

/** /compare/github-copilot/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "github-copilot",
        name: "GitHub Copilot",
        url: "https://github.com/features/copilot",
        navLabel: "intentic vs GitHub Copilot",
        menuBlurb: "Keep Copilot for typing. Run other agents in a sandbox.",
        family: "editors",
        heading: "GitHub Copilot alternatives: where intentic fits",
        shortAnswer: "Keep GitHub Copilot for completions and pull requests on GitHub, and use intentic to run your Claude, Codex, Gemini, or Grok plan in a sandbox you review before merge.",
        sub: "Copilot prices chat and agents in AI credits. intentic is free to self-host and does not complete lines in the editor.",
        theirPitch: "GitHub Copilot is GitHub's coding agent in supported editors, the Copilot app, the CLI, and on github.com. It suggests code as you type, and on a paid plan a cloud session can open a pull request from an issue.",
        verdict: [
            "A Copilot cloud session runs in a Linux sandbox that GitHub hosts, so it can continue after you close the laptop. You can choose a GitHub Actions job instead. That session's repository has to be on GitHub.",
            "intentic is MIT and free to self-host, with no feature tiers. Each agent runs in a Docker sandbox on your computer or a hosted machine, on its own git worktree. A sandbox on a laptop stops when the laptop sleeps.",
        ],
        overlap: { title: "Both support tasks and human review", body: "Copilot can take an issue on GitHub and return a pull request. intentic puts each agent on its own git worktree, and you review the diff before merge." },
        differences: [
            { title: "Inline completions or a shared workspace", body: "Copilot completes lines in VS Code, JetBrains, Visual Studio, and other editors, and it includes a desktop app. intentic runs the agents you already pay for. You keep the editor." },
            { title: "Copilot pricing and free options", body: "Free includes 2,000 completions a month and limited chat. Pro is $10 a month with $15 of AI credits, Pro+ is $39 with $70, and Max is $100 with $200. Completions on a paid plan do not spend credits. intentic's software is free. Hosted is $0 for 40 awake hours a month, or $20 a month on Standard. intentic does not meter model use." },
            { title: "Local models do not self-host all of GitHub", body: "The CLI finds Ollama on your machine, and it can call vLLM, Foundry Local, or another compatible endpoint with no Copilot subscription. That setup does not host Copilot's cloud service. A supported agent in intentic can call a model server you run." },
        ],
        table: [
            { label: "Typing-time assistance", intentic: "No inline completions", them: "Completions and chat in supported editors", theirs: true },
            { label: "Workspace licence", intentic: "MIT, free to self-host", them: "Commercial service. The CLI has its own licence" },
            { label: "Starting costs", intentic: "Free to self-host. Hosted Standard is $20/month", them: "Free, then Pro at $10/month" },
            { label: "GitHub workflow", intentic: "A git worktree you review before merge", them: "Issues, review, and pull requests on GitHub", theirs: true },
            { label: "Local inference", intentic: "A supported agent can call a local model", them: "Ollama and other local endpoints, no Copilot plan" },
            { label: "Cloud execution", intentic: "Your computer, or one hosted machine", them: "Linux sandbox that GitHub hosts, or a GitHub Actions job" },
        ],
        together: { title: "Keep Copilot in your editor", body: "Use Copilot for completions and for sessions on GitHub. Use intentic for your Claude, Codex, Gemini, or Grok plan in a Docker sandbox, and review the diff before merge. intentic does not run Copilot." },
        pickThem: "Pick Copilot if you want completions while you type and an agent that opens pull requests from GitHub issues. Pro is $10 a month and includes that cloud session.",
        faq: [
            { question: "Is intentic a free, open-source GitHub Copilot alternative?", answer: "intentic is free under the MIT licence, and it is not a substitute for Copilot completions in VS Code. It runs your Claude, Codex, Gemini, or Grok plan in a Docker sandbox on your computer or a hosted machine. A hosted machine is optional, and model calls stay on the plan you already have." },
            { question: "What does GitHub Copilot cost?", answer: "Copilot Free is $0, Pro is $10 a month, Pro+ is $39, and Max is $100. Free includes 2,000 completions a month and limited chat. Pro includes $15 of AI credits, Pro+ $70, and Max $200. Completions on a paid plan do not spend credits. Chat, the CLI, the app, and cloud model use do, and cloud compute is metered apart from those credits." },
            { question: "Can GitHub Copilot use local models?", answer: "Yes. The CLI finds Ollama on your machine and can call other local endpoints, with no Copilot subscription. VS Code and the Copilot app can take a provider you configure. Offline mode stops the CLI from calling GitHub, and a remote model you configured still gets the prompt." },
            { question: "Can I self-host GitHub Copilot?", answer: "No. A local CLI session or your own model endpoint is not a self-hosted Copilot cloud. intentic is MIT software you can run on your own computer, with an optional hosted machine." },
            { question: "Copilot vs Cursor, Claude Code or Codex: what changes?", answer: "Copilot is the agent in the editor and on GitHub. Cursor is an editor you keep. Claude Code and Codex are agents intentic runs in a sandbox, and you review the diff before merge." },
            { question: "Can I use Copilot alongside intentic?", answer: "Yes. Keep Copilot in the editor and run your own model plan in intentic on the same repository. Review each diff before you merge. The Copilot subscription stays on Copilot's terms." },
        ],
        sources: [
            { label: "GitHub Copilot", url: "https://github.com/features/copilot" },
            { label: "Plans and pricing", url: "https://github.com/features/copilot/plans" },
            { label: "Copilot on GitHub", url: "https://docs.github.com/en/copilot/concepts/copilot-surfaces/copilot-on-github" },
            { label: "Cloud sandboxes", url: "https://docs.github.com/en/copilot/concepts/security-governance-and-network-settings/about-cloud-sandboxes" },
            { label: "Bring your own key", url: "https://docs.github.com/en/copilot/concepts/models/bring-your-own-key" },
            { label: "CLI local models", url: "https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-llm-models" },
            { label: "CLI licence", url: "https://github.com/github/copilot-cli/blob/main/LICENSE.md" },
        ],
        verifiedOn: "2026-12-29",
        meta: { title: "GitHub Copilot Alternatives: Free & Open Source | intentic", description: "Copilot completes lines in the editor and opens pull requests on GitHub, from a free plan to Max at $100 a month. intentic runs your own model plan in a Docker sandbox you review before merge.", datePublished: "2026-09-22" },
    } satisfies ComparePage;

export default page;
