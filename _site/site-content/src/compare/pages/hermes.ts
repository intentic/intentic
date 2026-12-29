import type { ComparePage } from "../types";
import { docsHref } from "../../docs";
import { PUBLISHED } from "../hub";

/** /compare/hermes/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "hermes",
        name: "Hermes Agent",
        url: "https://hermesagent.com/",
        navLabel: "intentic vs Hermes Agent",
        menuBlurb: "A chat assistant that remembers you and writes skills.",
        family: "assistants",
        heading: "Hermes Agent alternatives for coding and self-hosting",
        shortAnswer: "Choose Hermes Agent to keep one assistant across chat apps, and intentic to review a repository change before it merges.",
        sub: "This page is Nous Research's MIT assistant, Hermes Agent. Other products that use the Hermes name are a different service.",
        theirPitch: "Hermes Agent remembers preferences, searches past conversations, and turns finished tasks into reusable skills. You continue from a terminal, a desktop app, a phone, or a chat app.",
        verdict: [
            "Hermes keeps a memory and a skill library across its conversations. intentic runs Claude, Codex, Gemini, or Grok, each in a Docker sandbox on its own git worktree.",
            "Both are MIT and free on your own computer. Hermes can use a local model or Nous Portal. intentic leaves model use on your plan.",
        ],
        overlap: { title: "Both can edit a repository", body: "Hermes edits files, runs a shell, and delegates subagents. intentic runs a coding agent on a repository too." },
        differences: [
            { title: "Memory and skills, or branches and review", body: "Hermes writes memory and skills into files it can reuse. That store is notes and procedures, not a retrained model. intentic records the task on a git worktree and you accept the diff." },
            { title: "Execution backends and isolation", body: "Hermes runs the shell on the host, in Docker, over SSH, or on Modal, Daytona, or a Vercel Sandbox. That Docker container is shared by the process, including subagents. intentic gives each agent a Docker sandbox and its own git worktree. It keeps running after the browser closes. A laptop sandbox stops when the laptop sleeps." },
            { title: "Hermes pricing and local models", body: "A local model or your own API key is the model bill, and Nous Portal is optional. intentic charges only for a hosted machine, with no feature tiers." },
        ],
        table: [
            { label: "Software licence", intentic: "MIT", them: "MIT" },
            { label: "Continuity", intentic: "The task, its worktree, and the diff you review", them: "Memory and skills kept across sessions", theirs: true },
            { label: "Execution backends", intentic: "A Docker sandbox on your computer or a hosted machine", them: "Local, Docker, SSH, Modal, Daytona, Vercel Sandbox, plus plugins", theirs: true },
            { label: "Parallel code changes", intentic: "One git worktree per conversation, reviewed before merge", them: "hermes -w isolates a worktree. You merge it yourself." },
            { label: "Recurring work", intentic: "Schedules and webhooks", them: "Cron jobs that deliver to a chat app" },
            { label: "Running costs", intentic: "Your AI plan. A hosted machine is optional.", them: "Your provider, a local model, or Nous Portal." },
        ],
        together: { title: "Keep the assistant and delegate repository work", body: "A webhook from Hermes, sent with the automation's token, can start an intentic automation you already configured. You build that link yourself.", link: { label: "Set up an automation", href: docsHref("automations") } },
        pickThem: "Pick Hermes Agent for memory, skills, and a local model on Telegram, Discord, Slack, WhatsApp, Signal, email, desktop, and phone. Use hermes -w if you will merge the branch yourself.",
        faq: [
            { question: "Is Hermes Agent free and open source?", answer: "Yes. The agent is MIT-licensed, and the licence does not include Nous Research's Google OAuth client. Nous Portal is optional. An unrelated Hermes host is a different bill." },
            { question: "How much does Hermes Agent cost?", answer: "The software has no subscription. Nous Portal is $0 for free models, or $20, $100, and $200 a month (Plus, Super, and Ultra), and you can pay as you go. A local model or your own key skips Portal. intentic does not meter tokens. Its hosted machine is $0 for 40 awake hours a month, or $20 a month for Standard." },
            { question: "Can Hermes Agent use local models and be self-hosted?", answer: "Yes. On macOS, Windows, or Linux, point it at Ollama, LM Studio, vLLM, or another OpenAI-compatible endpoint. A cloud model or Nous Portal still sends the prompt off the machine." },
            { question: "Hermes Agent vs OpenClaw: which is better?", answer: "Hermes can import an OpenClaw profile, including memories, skills, and messaging settings. Stay with OpenClaw if that install already fits. intentic is a different job. You review a git diff there before merge." },
            { question: "Is Hermes Agent private because it runs locally?", answer: "No. A local model such as Ollama keeps the prompt on the computer. Nous Portal, a cloud model, a hosted tool, and a paired phone's calendar, contacts, health, and location go to the model provider. A hosted intentic machine is one the platform operates." },
            { question: "What is a Hermes Agent alternative for coding?", answer: "Use Claude Code, Codex, or OpenCode. intentic runs them in a Docker sandbox on a git worktree, and you review the diff before merge. Stay with Hermes to keep the assistant and merge the branch yourself." },
            { question: "Hermes Agent vs Claude Code: which is for coding?", answer: "Claude Code is the coding agent, in the terminal and in an IDE. Hermes is an assistant with memory and chat apps that can also edit code. intentic runs Claude Code, and you review the diff before merge." },
        ],
        sources: [
            { label: "Product site", url: "https://hermesagent.com/" },
            { label: "Plans and the MIT harness", url: "https://hermesagent.com/ai-agent-platform" },
            { label: "Source and licence", url: "https://github.com/NousResearch/hermes-agent" },
            { label: "Tools and terminal backends", url: "https://hermesagent.com/docs/user-guide/features/tools" },
            { label: "Models, including local", url: "https://hermesagent.com/docs/integrations/providers" },
            { label: "Git worktrees", url: "https://hermesagent.com/docs/user-guide/git-worktrees" },
        ],
        verifiedOn: "2026-12-29",
        meta: { title: "Hermes Agent Alternatives: Pricing & Self-Hosting | intentic", description: "Hermes Agent is Nous Research's MIT assistant for chat apps, memory, and skills. intentic runs Claude, Codex, Gemini, or Grok on a git worktree, and you review the diff before merge.", datePublished: PUBLISHED },
    } satisfies ComparePage;

export default page;
