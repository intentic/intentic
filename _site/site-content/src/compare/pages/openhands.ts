import type { ComparePage } from "../types";

/** /compare/openhands/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "openhands",
        family: "cloud",
        name: "OpenHands",
        url: "https://www.openhands.dev/",
        navLabel: "intentic vs OpenHands",
        menuBlurb: "Open agent on your machine or in OpenHands Cloud.",
        heading: "OpenHands alternatives: self-hosted agent workspaces compared",
        shortAnswer:
            "Choose OpenHands Cloud when their sandboxes should hold the repository, or Agent Canvas when the agent should run on your machine, and intentic when each agent stays in a Docker sandbox on your computer or a hosted machine, with a review before merge.",
        sub: "Where the code and the keys sit, what the default install isolates, and what Cloud, Teams, and Enterprise cost.",
        theirPitch:
            "OpenHands is an open platform for coding agents, with Agent Canvas, an SDK, and OpenHands Cloud. Agent Canvas runs the OpenHands agent, or an ACP agent such as Claude Code, Codex, or Gemini CLI, on your computer by default, on a machine you operate, or in OpenHands Cloud.",
        verdict: [
            "OpenHands Cloud asks you to sign in with GitHub, GitLab, or Bitbucket, then runs the conversation in a sandbox OpenHands operates. Agent Canvas is the free MIT app, and its default runtime is a process on your computer. The OpenHands agent can call any LiteLLM model, including Ollama, LM Studio, vLLM, and SGLang.",
            "intentic runs your Claude, Codex, Gemini, or Grok plan. Each agent has a Docker sandbox and its own git worktree, on your computer or on a hosted machine, and the agent keeps running after you close the browser. You review the diff before the change is merged. The software is MIT, with no feature tiers, and the hosted machine is the only thing sold.",
        ],
        overlap: {
            title: "Claude Code and Codex on a server you leave up",
            body: "Both can run Claude Code and Codex, start work from a schedule or a webhook, and leave that work on a server while the laptop is shut. Agent Canvas is MIT, and so is intentic.",
        },
        differences: [
            {
                title: "Isolation is a setting in OpenHands",
                body: "The default runtime is a process on the host, and the install without a sandbox gives that process full filesystem access. Worktree mode needs an open folder, and a container per conversation is optional. That container mounts a host folder, so conversations that share the folder share files. OpenHands Cloud and Enterprise sandbox each conversation. intentic always starts in a Docker container, with a git worktree per conversation.",
            },
            {
                title: "Pricing, cloud and enterprise",
                body: "Agent Canvas is free. OpenHands Cloud is free for one user and limits how many conversations can run. Teams is self-hosted at $500 a month, with 10 users included and $50 a month per extra seat, capped at 5,000 sessions a month. Enterprise is a custom quote and runs on infrastructure you operate. The OpenHands-Cloud charts use the PolyForm Free Trial licence and limit use to 30 days per calendar year without a commercial licence. intentic is MIT, including shared workspaces. Standard hosting is $20 a month, and a $0 size caps awake hours.",
            },
            {
                title: "Remote access and team use",
                body: "A phone reaches Agent Canvas through Tailscale or ngrok, and the computer running it has to stay on. OpenHands Cloud keeps working without that computer. Agent Canvas uses one shared API key. The Teams plan lists RBAC and SSO. intentic adds teammates by email, and a hosted sandbox stays up after the laptop sleeps.",
            },
        ],
        table: [
            {
                label: "Own agent",
                intentic: "Claude, Codex, Gemini, and Grok on your plans",
                them: "The OpenHands agent, plus Claude Code, Codex, Gemini CLI, and other ACP agents",
                theirs: true,
            },
            {
                label: "Models",
                intentic: "Each agent's own account. intentic does not meter tokens.",
                them: "Any LiteLLM model, including Ollama, LM Studio, vLLM, and SGLang",
                theirs: true,
            },
            {
                label: "Isolation default",
                intentic: "Docker sandbox and a git worktree per conversation",
                them: "Local process on the host. Worktree and Docker are optional.",
            },
            {
                label: "Automations",
                intentic: "Schedules, webhooks, and service events",
                them: "Schedules, webhooks, and flows for Slack, GitHub, and Linear",
                theirs: true,
            },
            {
                label: "Managed cloud",
                intentic: "Optional hosted machine. A laptop sandbox stops when the laptop sleeps.",
                them: "OpenHands Cloud sandboxes, free for one user, with a conversation limit",
            },
            {
                label: "Teams",
                intentic: "Shared workspaces in the free software, teammates by email",
                them: "One shared identity on Agent Canvas. Teams lists RBAC and SSO.",
            },
        ],
        pickThem:
            "Pick OpenHands when you want its agent on Ollama, LM Studio, vLLM, or any other LiteLLM server, or when a free OpenHands Cloud account should keep the checkout after the laptop closes. Pick Teams when you need SSO on a server you run.",
        faq: [
            {
                question: "What are the best OpenHands alternatives?",
                answer: "For a hosted agent that keeps the repository on the vendor's computers, look at Devin or Codex cloud. For an open agent in the terminal, look at OpenCode. For a Docker sandbox around the Claude, Codex, Gemini, or Grok plan you already have, with a review before merge, look at intentic.",
            },
            {
                question: "Is OpenHands free and open source?",
                answer: "Agent Canvas is MIT and free to run on your own machine, with no conversation cap in that app. OpenHands Cloud is a free hosted service for one user, and it does limit conversations. Teams and Enterprise are paid. The OpenHands-Cloud repository uses the PolyForm Free Trial licence, which is not open source. intentic is MIT, including shared workspaces.",
            },
            {
                question: "How much does OpenHands cost?",
                answer: "Agent Canvas costs nothing, and OpenHands Cloud is free for one user with a conversation limit. Teams is $500 a month, self-hosted, with 10 users included and $50 a month for each extra seat, and it caps sessions at 5,000 a month. Enterprise is quoted. You bring your own model key. intentic sells only a hosted machine, a $0 size that caps awake hours or Standard at $20 a month.",
            },
            {
                question: "Can OpenHands run local models?",
                answer: "Yes. The OpenHands agent connects to any model LiteLLM supports, and the local guide covers Ollama, LM Studio, vLLM, and SGLang. The docs recommend Qwen3.6-35B-A3B and say weaker local models mishandle tool calls. In intentic, a local model is available only when the agent you run supports one.",
            },
            {
                question: "OpenHands vs Claude Code: what is the difference?",
                answer: "Claude Code is Anthropic's coding agent. OpenHands is a workspace that can run its own agent on many models, and Agent Canvas can launch Claude Code, Codex, or Gemini CLI through ACP. intentic runs that same Claude Code in a Docker sandbox, on its own git worktree, and you review the diff before merge.",
            },
            {
                question: "How do I self-host OpenHands with Docker?",
                answer: "Run Agent Canvas with npm on the host, in one Docker image, or with OH_CONVERSATION_RUNTIME=docker so each conversation gets its own container. The Kubernetes chart has no built-in login and shares one pod, so add your own access control before you expose it. intentic runs each agent in a Docker sandbox on your computer, or on a hosted machine.",
            },
            {
                question: "OpenHands vs OpenCode: which should I use?",
                answer: "OpenCode is an open coding agent. OpenHands is a workspace around its own agent, with Agent Canvas, automations, and OpenHands Cloud, and a local backend can launch OpenCode through ACP. intentic runs OpenCode in a Docker sandbox and reviews the diff before merge.",
            },
        ],
        sources: [
            { label: "OpenHands", url: "https://www.openhands.dev/" },
            { label: "Agent Canvas", url: "https://www.openhands.dev/product/canvas" },
            { label: "Pricing", url: "https://www.openhands.dev/pricing" },
            { label: "Introduction", url: "https://docs.openhands.dev/overview/introduction" },
            { label: "FAQs", url: "https://docs.openhands.dev/overview/faqs" },
            { label: "README", url: "https://github.com/OpenHands/OpenHands" },
            { label: "MIT licence", url: "https://raw.githubusercontent.com/OpenHands/OpenHands/main/LICENSE" },
            { label: "LLMs", url: "https://docs.openhands.dev/openhands/usage/llms/llms" },
            { label: "Local models", url: "https://docs.openhands.dev/openhands/usage/llms/local-llms" },
            { label: "ACP agents", url: "https://docs.openhands.dev/openhands/usage/agent-canvas/acp-agents" },
            { label: "Docker", url: "https://docs.openhands.dev/openhands/usage/agent-canvas/backend-setup/docker" },
            { label: "Per-conversation Docker", url: "https://docs.openhands.dev/openhands/usage/agent-canvas/backend-setup/docker-execution" },
            { label: "Kubernetes", url: "https://docs.openhands.dev/openhands/usage/agent-canvas/backend-setup/kubernetes" },
            { label: "Phone access", url: "https://docs.openhands.dev/openhands/usage/agent-canvas/mobile-access" },
            { label: "Cloud backend", url: "https://docs.openhands.dev/openhands/usage/agent-canvas/backend-setup/cloud" },
            { label: "OpenHands Cloud", url: "https://docs.openhands.dev/openhands/usage/cloud/openhands-cloud" },
            { label: "Enterprise and open source", url: "https://docs.openhands.dev/enterprise/enterprise-vs-oss" },
            { label: "Enterprise overview", url: "https://docs.openhands.dev/enterprise/overview" },
            { label: "OpenHands-Cloud charts", url: "https://github.com/OpenHands/OpenHands-Cloud" },
            { label: "PolyForm licence", url: "https://raw.githubusercontent.com/OpenHands/OpenHands-Cloud/main/LICENSE" },
        ],
        verifiedOn: "2026-12-29",
        meta: {
            title: "OpenHands Alternative: Self-Hosted Agent Workspace | intentic",
            description:
                "OpenHands Cloud holds the repository in its sandboxes. Agent Canvas runs on your machine, and Docker is optional. intentic uses a Docker sandbox and reviews the diff before merge.",
            datePublished: "2026-10-06",
        },
    } satisfies ComparePage;

export default page;
