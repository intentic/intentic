import type { ComparePage } from "../types";
import { docsHref } from "../../docs";
import { PUBLISHED } from "../hub";

/** /compare/opencode/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "opencode",
        name: "OpenCode",
        url: "https://opencode.ai/",
        navLabel: "intentic vs OpenCode",
        menuBlurb: "Free coding agent with desktop, terminal, phone and local models.",
        family: "harnesses",
        heading: "OpenCode vs intentic: agent or shared workspace?",
        shortAnswer: "OpenCode is the coding agent on your machine, and intentic runs that agent in a shared workspace where you review every change before it is merged.",
        sub: "intentic also runs Claude, Codex, Gemini and Grok on the plan you already have.",
        theirPitch: "OpenCode is an open source coding agent. It runs on your machine from the desktop, the terminal, your phone or your own code, and you can start with its free models or any of 200+ providers, including local ones.",
        verdict: [
            "Use OpenCode when you want that agent in your own hands. You get its desktop app, terminal, phone app and local models.",
            "Use intentic when the work should run with your other agents. Each agent works in a Docker sandbox on its own git worktree, on your computer or a hosted machine, and keeps running after you close the browser. A laptop sandbox stops when the laptop sleeps.",
        ],
        overlap: { title: "Both are MIT and run on your machine", body: "You can run either without paying for the software. OpenCode is the agent. intentic is the workspace around it and the other agents. A cloud model is still billed by its provider." },
        differences: [
            { title: "OpenCode pricing: agent vs model service", body: "The agent is free. Go and Go Plus are monthly subscriptions for a set of models, and Console charges per request from credit you add. Your own provider bills on its own terms. intentic's software is free too, and the model bill stays on your account." },
            { title: "Local models and provider choice", body: "OpenCode discovers Ollama, LM Studio and vLLM, and its catalog lists 200+ providers. A turn in intentic uses the Claude, Codex, Gemini or Grok plan you connected. Gemini through OpenCode is against Google's Antigravity terms, and Google has suspended accounts for it." },
            { title: "Permissions are not a merge review", body: "You can allow, ask or deny each tool. The shipped default allows tools and asks before reading .env files. That decision is about the command. intentic asks you to accept the diff before the change merges." },
        ],
        table: [
            { label: "Main role", intentic: "Runs the agent, then reviews the diff", them: "The coding agent" },
            { label: "Software licence", intentic: "MIT", them: "MIT for the agent. Model and Console terms are separate" },
            { label: "Local models", intentic: "The plan you connected", them: "Ollama, LM Studio, vLLM and 200+ providers", theirs: true },
            { label: "Direct interfaces", intentic: "Browser workspace around the agent", them: "Desktop, terminal, phone and web", theirs: true },
            { label: "Tool permissions", intentic: "Permission asks shown in the workspace", them: "Allow, ask or deny per tool" },
            { label: "Code acceptance", intentic: "You accept the diff before merge", them: "Your own git workflow" },
        ],
        together: { title: "Run OpenCode inside intentic", body: "intentic runs OpenCode on its own git worktree, and the diff waits for your review. The desktop app, the phone and local model discovery stay in OpenCode.", link: { label: "See models and accounts", href: docsHref("models") } },
        pickThem: "Pick OpenCode when you drive one agent yourself, on your computer, from the desktop app or the terminal, with a local model or any provider it lists.",
        faq: [
            { question: "Is OpenCode free and open source?", answer: "Yes. The agent carries an MIT licence and is free to run on your computer. Free models have a daily request limit, and Go or Console is the optional paid service. intentic's software is MIT as well." },
            { question: "What does OpenCode cost?", answer: "The agent costs nothing. Go is $10 a month and Go Plus is $40 a month, with usage limits. Console charges per request from credit you add. A local model or your own provider has its own bill." },
            { question: "Can OpenCode run local models or be self-hosted?", answer: "Yes. You run it yourself on macOS, Linux or Windows, and it discovers Ollama, LM Studio and vLLM. Docker images are published for the server. A cloud model still sends the prompt to that provider." },
            { question: "OpenCode vs Claude Code: which is better?", answer: "OpenCode is the MIT agent, with many providers and local models. Claude Code is Anthropic's agent, on Anthropic's terms. intentic runs either one, so you choose the agent for the task." },
            { question: "OpenCode vs Cursor or Codex: what changes?", answer: "Cursor is an editor you keep. Codex is OpenAI's coding agent, and OpenCode is a separate agent with its own desktop, terminal and phone, plus its own provider list. intentic runs OpenCode and Codex." },
            { question: "Is intentic an OpenCode alternative or an integration?", answer: "An integration. intentic runs OpenCode in the workspace and reviews the diff before merge." },
        ],
        sources: [
            { label: "Product", url: "https://opencode.ai/" },
            { label: "Documentation", url: "https://opencode.ai/docs/" },
            { label: "Models", url: "https://opencode.ai/docs/models/" },
            { label: "Permissions", url: "https://opencode.ai/docs/permissions/" },
            { label: "Go", url: "https://opencode.ai/console/go" },
            { label: "Console models", url: "https://opencode.ai/docs/console/models/" },
            { label: "MIT licence", url: "https://github.com/anomalyco/opencode/blob/HEAD/LICENSE" },
            { label: "Antigravity terms", url: "https://antigravity.google/terms/" },
        ],
        verifiedOn: "2026-12-29",
        meta: { title: "OpenCode vs intentic: Pricing, Local Models & Alternatives", description: "OpenCode is the free MIT agent for any model, with its own apps and local models. intentic runs that agent and reviews the diff before merge.", datePublished: PUBLISHED },
    } satisfies ComparePage;

export default page;
