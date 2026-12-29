import type { ComparePage } from "../types";
import { docsHref } from "../../docs";

/** /compare/codex/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "codex",
        name: "Codex",
        url: "https://learn.chatgpt.com/docs",
        navLabel: "intentic vs Codex",
        menuBlurb: "OpenAI's coding agent for the terminal, IDE, apps, and cloud.",
        family: "harnesses",
        heading: "Codex alternatives, and how intentic runs Codex",
        shortAnswer:
            "Keep Codex for the terminal, the IDE, and cloud tasks on OpenAI's computers, or run that agent in intentic in a Docker sandbox and review the diff before merge.",
        sub: "Codex here is OpenAI's coding agent, not the older model of the same name.",
        theirPitch:
            "Codex is OpenAI's coding agent for the terminal, an IDE extension, desktop and mobile apps, and cloud tasks.",
        verdict: [
            "intentic runs Codex next to Claude, Gemini, and Grok. Each agent works in a Docker sandbox on your computer or a hosted machine, on its own git worktree, and keeps running after you close the browser.",
            "The software is MIT and free to self-host. Model use stays on your ChatGPT plan, and intentic does not meter tokens. intentic's Standard machine is $20 a month, and a $0 size caps awake hours.",
        ],
        overlap: {
            title: "Parallel tasks already exist",
            body: "Codex cloud gives each task its own workspace, and the CLI can hand part of a task to subagents. intentic runs several agents at once.",
        },
        differences: [
            {
                title: "Codex CLI, cloud service and workspace",
                body: "The CLI in the openai/codex repository is Apache 2.0. That repository takes issues and does not take external pull requests. The IDE extension and Codex cloud are not open source. intentic is MIT, with no feature tiers.",
            },
            {
                title: "Codex pricing and free access",
                body: "Codex comes with a ChatGPT plan: Free is $0, Go is $8, Plus is $20, and Pro is $100, $200, or $500 a month. Free and Go include GPT-6 Luna in the desktop app, subject to rollout. Plus includes the CLI, the IDE, and cloud features. An API key is billed separately and has no cloud features.",
            },
            {
                title: "Local models or cloud execution",
                body: "Pass `--oss` and the CLI uses a local provider such as Ollama or LM Studio, instead of the hosted Codex model. Codex cloud runs the task on OpenAI's computers.",
            },
        ],
        table: [
            {
                label: "Main role",
                intentic: "Sandbox, git worktree, and review around the agent",
                them: "The coding agent in the terminal, IDE, apps, and cloud",
            },
            {
                label: "Open-source licence",
                intentic: "MIT, free to self-host",
                them: "Apache 2.0 CLI. The IDE and cloud are not open source",
            },
            {
                label: "Local models",
                intentic: "Your ChatGPT plan",
                them: "Ollama and LM Studio in the CLI",
                theirs: true,
            },
            {
                label: "Direct agent interface",
                intentic: "Browser workspace around the agent",
                them: "Terminal, IDE, desktop app, and iOS",
                theirs: true,
            },
            {
                label: "Managed cloud",
                intentic: "Your computer or a hosted machine. A laptop sandbox stops when the laptop sleeps.",
                them: "Tasks on OpenAI's computers that continue while yours sleeps",
            },
            {
                label: "Runtime choice",
                intentic: "Codex, Claude, Gemini, and Grok",
                them: "Codex",
            },
        ],
        together: {
            title: "Run native Codex inside intentic",
            body: "intentic runs the Codex agent on the ChatGPT plan you already have, in a Docker sandbox on your computer or a hosted machine, and you review the diff before merge. The plan's limits still apply.",
            link: { label: "See models and accounts", href: docsHref("models") },
        },
        pickThem:
            "Use Codex on its own for the terminal, the IDE extension, or a cloud task that keeps running on OpenAI's computers after your laptop sleeps.",
        faq: [
            {
                question: "Is Codex free and open source?",
                answer: "The CLI is free and Apache 2.0. The IDE extension and Codex cloud are not open source, and the openai/codex repository does not accept external pull requests. Free and Go include GPT-6 Luna in the desktop app, subject to rollout.",
            },
            {
                question: "How much does OpenAI Codex cost?",
                answer: "Plus is $20 a month and includes the web, the CLI, the IDE extension, iOS, and cloud tasks. Free is $0, Go is $8 a month, and Pro is $100, $200, or $500 a month. An API key is billed separately and has no cloud features. Local messages and cloud chats share the plan allowance, and weekly limits can apply too.",
            },
            {
                question: "Can Codex run local models?",
                answer: "Yes. Pass `--oss` and the CLI uses a local provider such as Ollama or LM Studio. That is separate from the hosted Codex model on a ChatGPT plan.",
            },
            {
                question: "Can I self-host Codex, and how does local differ from cloud?",
                answer: "You can run the Apache 2.0 CLI on your own computer, including inside intentic. A local run on a ChatGPT model still sends the prompt to OpenAI. Codex cloud runs the task on OpenAI's computers and can keep working while your computer sleeps. A sandbox on a laptop stops when the laptop sleeps.",
            },
            {
                question: "Codex vs Claude Code or Cursor: which should I use?",
                answer: "Codex and Claude Code are coding agents. Cursor is an editor you keep, and the Codex IDE extension also runs in VS Code, JetBrains, and other editors. intentic runs Codex and Claude Code. It does not replace either agent.",
            },
            {
                question: "Is intentic a Codex alternative or a way to run it?",
                answer: "A way to run it. intentic runs the Codex agent in a Docker sandbox on your computer or a hosted machine. If the terminal, the IDE, or Codex cloud already fits, stay with Codex.",
            },
        ],
        sources: [
            { label: "Pricing", url: "https://learn.chatgpt.com/docs/pricing" },
            { label: "Codex CLI", url: "https://learn.chatgpt.com/docs/cli" },
            { label: "Codex Cloud", url: "https://learn.chatgpt.com/docs/cloud" },
            { label: "Local providers", url: "https://learn.chatgpt.com/docs/config-file/config-advanced" },
            { label: "Open source", url: "https://learn.chatgpt.com/docs/open-source" },
            { label: "IDE extension", url: "https://learn.chatgpt.com/docs/ide" },
            { label: "Desktop app", url: "https://learn.chatgpt.com/docs/app" },
            { label: "Mobile", url: "https://learn.chatgpt.com/docs/mobile" },
            { label: "CLI licence", url: "https://github.com/openai/codex/blob/main/LICENSE" },
        ],
        verifiedOn: "2026-12-29",
        meta: {
            title: "Codex Alternatives: Free, Local & Open Source | intentic",
            description:
                "Codex is OpenAI's coding agent in the terminal, IDE, and cloud. intentic runs that agent in a Docker sandbox and reviews the diff before merge.",
            datePublished: "2026-09-22",
        },
    } satisfies ComparePage;

export default page;
