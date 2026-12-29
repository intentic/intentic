import type { ComparePage } from "../types";

/** /compare/factory/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "factory",
        name: "Factory",
        url: "https://factory.com/",
        navLabel: "intentic vs Factory",
        menuBlurb: "Droids on computers Factory hosts, or one you attach.",
        family: "cloud",
        heading: "Factory vs intentic: Droids or your own agents on your machine",
        shortAnswer:
            "Choose Factory when a VM it hosts should hold the repository, and intentic when that repository and your Claude, Codex, Gemini, or Grok account stay in a Docker sandbox on your computer or on a hosted machine the platform operates.",
        sub: "The Droid CLI also runs in a repository already on your computer. factory.ai now redirects to factory.com.",
        theirPitch:
            "Droid plans, builds, reviews, tests, and ships software. You can use Droid from the terminal, a desktop app, the web, Slack, Jira, Linear, and CI.",
        verdict: [
            "On a managed Droid Computer the repository is on a VM Factory hosts. The disk keeps packages and files between sessions, and the VM wakes when a session starts. When GitHub is connected, Factory adds those credentials on that computer. A Remote Control computer stays offline until you start its daemon.",
            "intentic is MIT, with no feature tiers, and model use stays on your own AI account. Standard hosting is $20 a month, and a $0 size allows 40 awake hours a month. The agent keeps running after you close the browser, and you review the diff before it is merged. A sandbox on a laptop stops when the laptop sleeps.",
        ],
        overlap: {
            title: "Outbound to a machine you operate",
            body: "Both can run an agent on a computer you operate, through an outbound connection, with no inbound ports. Both can start work from a webhook. Both put a diff in front of a person before it reaches the main branch.",
        },
        differences: [
            {
                title: "Factory's agent or the ones you already use",
                body: "Droid is Factory's agent. It calls Anthropic, OpenAI, Google, xAI, and open models, and Factory Router can pick the model for a task. Your own API key stays on the CLI or desktop machine. That install can also call a local server such as Ollama. A Free plan can sign Droid in with ChatGPT, GitHub Copilot, OpenRouter, or Vercel AI Gateway. intentic runs Claude Code, Codex, Gemini, or Grok on the account you already have.",
            },
            {
                title: "Where the work runs",
                body: "Managed Droid Computers are VMs Factory hosts. Remote Control attaches a Linux, macOS, or Windows computer you keep running, through Factory's relay. OpenCompute creates sandboxes in infrastructure you operate, and Factory's control plane still manages them. Air-gapped builds make no requests to Factory. intentic runs each agent in a Docker container, not a microVM, on your computer or on a hosted machine the platform operates, in its own git worktree.",
            },
            {
                title: "Review and enterprise controls",
                body: "Droid comments on pull requests in GitHub, GitLab, Bitbucket, and Azure DevOps. Business and Enterprise add SSO and SCIM. Factory publishes SOC 2 Type II, ISO 27001, and ISO 42001, and Enterprise can deploy on-premise or air-gapped. intentic asks you to review the diff before it is merged. Shared workspaces are part of the free software, and you invite a teammate by email.",
            },
        ],
        table: [
            {
                label: "Agent",
                intentic: "Claude Code, Codex, Gemini, or Grok on your plan",
                them: "Droid on Anthropic, OpenAI, Google, xAI, and open models, your key, or a local server",
                theirs: true,
            },
            { label: "Licence", intentic: "MIT", them: "Proprietary CLI and app. The Python SDK is Apache-2.0." },
            {
                label: "Where it runs",
                intentic: "Docker sandbox on your computer, or a hosted machine the platform operates",
                them: "Your terminal, Factory's VMs, a machine you attach, your infrastructure, or an air-gapped build",
            },
            {
                label: "Code review",
                intentic: "You review the diff before it is merged",
                them: "Droid comments on pull requests in GitHub, GitLab, Bitbucket, and Azure DevOps",
                theirs: true,
            },
            {
                label: "Automations",
                intentic: "Schedules, webhooks, Slack, Telegram, and Discord",
                them: "Schedules, Slack, GitHub events, and webhooks, plus Linear and Jira starters",
            },
            {
                label: "Enterprise",
                intentic: "No feature tiers. Invite a teammate by email.",
                them: "SSO, SCIM, SOC 2 Type II, ISO 27001, ISO 42001, on-premise and air-gapped builds",
                theirs: true,
            },
            {
                label: "Plans",
                intentic: "MIT software. Hosted machine is $0 for 40 awake hours, or Standard at $20 a month.",
                them: "Free with your own inference. Paid plans add Factory's models. Open-source contributors can apply.",
            },
        ],
        pickThem:
            "Pick Factory when the repository should live on a VM Factory hosts and wakes, when you want Droid's comments on the pull request itself, or when a review will ask for SOC 2 Type II, ISO 27001, ISO 42001, SSO, or an air-gapped build.",
        faq: [
            {
                question: "What is Factory AI?",
                answer: "Factory makes Droid, its coding agent, and the computers that agent works on. You use it from a desktop app, a CLI, the web, mobile, Slack, Microsoft Teams, Jira, Linear, and CI. factory.ai now redirects to factory.com.",
            },
            {
                question: "Factory Droid vs Claude Code: what is the difference?",
                answer: "Claude Code is Anthropic's agent and it runs on your Claude plan. Droid is Factory's agent. It calls Anthropic, OpenAI, Google, xAI, and open models, or a key or local server you set, and a Free plan can also sign in with ChatGPT or GitHub Copilot. intentic runs Claude Code in a Docker sandbox on that Claude plan.",
            },
            {
                question: "Is Factory's Droid CLI open source?",
                answer: "No. The npm package droid is published as UNLICENSED. The Python SDK is a separate project under Apache-2.0. intentic is MIT, including the sandbox and CLI that run on your machine.",
            },
            {
                question: "Can Factory Droids run on my own machine?",
                answer: "Yes. Remote Control attaches a Linux, macOS, or Windows computer through Factory's relay, with no inbound ports, and Factory does not wake that computer if its daemon is offline. OpenCompute creates sandboxes in infrastructure you operate, while Factory's control plane still manages them. An air-gapped build makes no requests to Factory. intentic runs a Docker sandbox on your machine by default, and that sandbox stops when the laptop sleeps.",
            },
            {
                question: "Does Factory have a free plan?",
                answer: "Yes. The Free plan brings your own inference: sign in with ChatGPT, GitHub Copilot, OpenRouter, or Vercel AI Gateway, or connect your own API key. Paid plans add Factory's models under rate limits, and open-source contributors can apply for free access. intentic's software is free to self-host. A hosted machine is $0 for 40 awake hours a month, or $20 a month for Standard, and your model bill stays on your own account.",
            },
            {
                question: "What are the best Factory AI alternatives?",
                answer: "For a managed cloud agent, compare Devin or Codex cloud. For a terminal agent, compare Claude Code, Codex CLI, or OpenCode. For a workspace that runs the agents you already pay for, in a Docker sandbox on your computer or a hosted machine, compare intentic.",
            },
        ],
        sources: [
            { label: "Factory", url: "https://factory.com/" },
            { label: "Plans", url: "https://factory.com/pricing" },
            { label: "Individual plans", url: "https://docs.factory.com/pricing/individuals" },
            { label: "Droid CLI", url: "https://docs.factory.com/droid-cli/overview" },
            { label: "Models", url: "https://docs.factory.com/models" },
            { label: "Factory Router", url: "https://docs.factory.com/model-independence/factory-router" },
            { label: "Bring your own key", url: "https://docs.factory.com/model-independence/byok" },
            { label: "Droid Computers", url: "https://docs.factory.com/droid-computers/overview" },
            { label: "Remote Control", url: "https://docs.factory.com/remote-control" },
            { label: "OpenCompute", url: "https://docs.factory.com/opencompute/overview" },
            { label: "Air-gapped deployment", url: "https://docs.factory.com/enterprise/airgapped-deployment" },
            { label: "Compliance", url: "https://docs.factory.com/enterprise/compliance-audit-and-monitoring" },
            { label: "Code review", url: "https://docs.factory.com/software-factory/code-review-ci" },
            { label: "Automations", url: "https://docs.factory.com/software-factory/automations" },
            { label: "Open-source access", url: "https://factory.com/oss" },
            { label: "CLI package licence", url: "https://registry.npmjs.org/droid/latest" },
            { label: "Python SDK licence", url: "https://github.com/Factory-AI/droid-sdk-python/blob/main/LICENSE" },
        ],
        verifiedOn: "2026-12-29",
        meta: {
            title: "Factory AI Alternative: Free, Self-Hosted Agents | intentic",
            description:
                "Factory holds the repository on VMs it hosts. Droid is the agent. intentic runs Claude, Codex, Gemini, or Grok in a Docker sandbox on your computer or a hosted machine.",
            datePublished: "2026-10-19",
        },
    } satisfies ComparePage;

export default page;
