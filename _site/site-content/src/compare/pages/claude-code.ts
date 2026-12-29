import type { ComparePage } from "../types";
import { docsHref } from "../../docs";
import { PUBLISHED } from "../hub";

/** /compare/claude-code/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "claude-code",
        name: "Claude Code",
        url: "https://claude.com/product/claude-code",
        navLabel: "intentic vs Claude Code",
        menuBlurb: "Anthropic's coding agent in the terminal, IDE, desktop, and browser.",
        family: "harnesses",
        heading: "Claude Code alternatives, and when to keep Claude Code",
        shortAnswer:
            "Keep Claude Code for the terminal, IDE, desktop, and web, or run that agent in intentic on its own git worktree and review the diff before merge.",
        sub: "Price, local models, self-hosting, and the open-source agents people compare it with are below.",
        theirPitch:
            "Claude Code is Anthropic's coding agent. It reads a repository, edits files, and runs commands from the terminal, an IDE, the desktop app, or the browser.",
        verdict: [
            "intentic runs Claude Code next to Codex, Gemini, and Grok, each in a Docker sandbox on your computer or a hosted machine, on its own git worktree. The agent keeps working after you close the browser. The software is MIT and free to self-host, with no feature tiers. Model use stays on your account.",
            "A Claude subscription or API account is still required. People who want a different agent should compare OpenCode and Codex. intentic can run those too.",
        ],
        overlap: {
            title: "Parallel sessions and schedules already exist",
            body: "Claude Code runs subagents and background sessions. Its cloud schedules keep going when your computer is off. Remote Control continues a local session from another device.",
        },
        differences: [
            {
                title: "Agent behavior or workspace controls",
                body: "Claude Code decides how the agent edits, tests, and asks permission. intentic decides where that process runs: a Docker sandbox on your computer or a hosted machine, with its own git worktree. You review the change before it is merged.",
            },
            {
                title: "Claude Code pricing and free alternatives",
                body: "Paid plans include Claude Code. Pro is $20 a month, or $17 a month billed annually. Max is $100 a month and Ultra is $200 a month. The free plan does not include it, and API use is billed separately. intentic is MIT and includes no Claude usage. OpenCode (MIT) and the Codex CLI (Apache 2.0) carry their own model bills.",
            },
            {
                title: "Local execution is not local Claude inference",
                body: "The CLI on your machine still calls a model over the network. Ollama can aim it at a local model through an Anthropic-compatible API (`ollama launch claude`). Those weights are not Claude's.",
            },
        ],
        table: [
            {
                label: "What it provides",
                intentic: "Sandbox, git worktree, and review around the agent",
                them: "The coding agent in the terminal, IDE, desktop app, and browser",
            },
            { label: "Licence", intentic: "MIT, free to self-host", them: "Anthropic consumer or commercial terms" },
            {
                label: "AI cost",
                intentic: "Your model account. intentic does not meter tokens.",
                them: "A paid Claude plan, or API use billed on its own",
            },
            {
                label: "Terminal and IDE use",
                intentic: "The agent runs in the sandbox. You keep your editor.",
                them: "Terminal, VS Code, JetBrains, and the desktop app",
                theirs: true,
            },
            {
                label: "Cloud and remote",
                intentic: "Your computer or a hosted machine. A laptop sandbox stops when the laptop sleeps.",
                them: "Sessions on Anthropic's computers at claude.ai/code, and Remote Control from another device",
            },
            {
                label: "Other agent runtimes",
                intentic: "Claude, Codex, Gemini, and Grok on the plans you already have",
                them: "Claude Code",
            },
        ],
        together: {
            title: "Use Claude Code inside intentic",
            body: "Sign in to Claude Code with your own plan. intentic runs that binary in a sandbox on your computer or a hosted machine, and you review the diff before merge. Anthropic's terms still apply. intentic does not resell the plan or meter the tokens.",
            link: { label: "See models and accounts", href: docsHref("models") },
        },
        pickThem:
            "Use Claude Code on its own for the terminal, VS Code, JetBrains, or claude.ai/code. A cloud task there keeps running on Anthropic's computers after the laptop sleeps, with no second product to operate.",
        faq: [
            {
                question: "What are free, open-source alternatives to Claude Code?",
                answer: "OpenCode is MIT-licensed and the Codex CLI is Apache 2.0, so the agent code is free. Model access is a separate bill. OpenCode Go, one of OpenCode's model plans, is $10 a month. intentic is MIT as well. It runs those agents and includes no Claude usage.",
            },
            {
                question: "How much does Claude Code cost?",
                answer: "Claude Code is included in paid Claude plans. Pro is $20 a month, or $17 a month billed annually. Max is $100 a month. Ultra is $200 a month. The free plan does not include it. API use is billed separately, and every plan has usage limits.",
            },
            {
                question: "Can Claude Code use local models?",
                answer: "Ollama can point Claude Code at a local model through an Anthropic-compatible API. The command is `ollama launch claude`. You get the model Ollama is serving, not Claude's weights. Tool use depends on that model.",
            },
            {
                question: "Can Claude Code be self-hosted?",
                answer: "You can install the CLI on macOS, Linux, or Windows. Team and Enterprise can also run cloud sessions on runners they host, as a public beta that is off by default, while Anthropic keeps the control plane and the transcript. intentic can run that CLI on your hardware. The model call stays on the network, and a laptop sandbox stops when the laptop sleeps.",
            },
            {
                question: "Claude Code vs Cursor or Codex: which should I choose?",
                answer: "Choose the one you already work in: Cursor if that editor is home, Claude Code for Anthropic's agent, Codex for OpenAI's. intentic runs Claude Code and Codex side by side, and it runs Cursor's agent on a Cursor Pro subscription. You keep the editor.",
            },
            {
                question: "Claude Code vs OpenCode: what is the main difference?",
                answer: "Claude Code is Anthropic's agent and needs a Claude plan or an API account. OpenCode is an MIT-licensed agent with its own model providers. intentic can run either one.",
            },
            {
                question: "Can I use a Claude Code alternative in VS Code?",
                answer: "Yes. Codex has an IDE extension for VS Code, Cursor, and JetBrains, and Claude Code has extensions for VS Code and JetBrains. intentic is a separate sandbox for the agents it runs. It does not replace autocomplete in the editor.",
            },
        ],
        sources: [
            { label: "Claude Code", url: "https://claude.com/product/claude-code" },
            { label: "Overview", url: "https://code.claude.com/docs/en/overview" },
            { label: "Pricing", url: "https://claude.com/pricing" },
            { label: "Legal and compliance", url: "https://code.claude.com/docs/en/legal-and-compliance" },
            { label: "Self-hosted environments", url: "https://code.claude.com/docs/en/self-hosted-environments" },
            { label: "Ollama integration", url: "https://github.com/ollama/ollama/blob/main/docs/integrations/claude-code.mdx" },
            { label: "OpenCode licence", url: "https://github.com/anomalyco/opencode/blob/dev/LICENSE" },
            { label: "OpenCode", url: "https://opencode.ai/docs/" },
            { label: "Codex CLI licence", url: "https://github.com/openai/codex/blob/main/LICENSE" },
            { label: "Codex IDE extension", url: "https://learn.chatgpt.com/codex/ide.md" },
        ],
        verifiedOn: "2026-12-29",
        meta: {
            title: "Claude Code Alternatives: Free & Open Source | intentic",
            description:
                "intentic runs Claude Code in a Docker sandbox on your computer or a hosted machine. You review the diff before merge. The terminal, IDE, and claude.ai/code are reasons to use Claude Code on its own.",
            datePublished: PUBLISHED,
        },
    } satisfies ComparePage;

export default page;
