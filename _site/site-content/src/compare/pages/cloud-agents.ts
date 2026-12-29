import type { ComparePage } from "../types";
import { PUBLISHED } from "../hub";

/** /compare/cloud-agents/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "cloud-agents",
        name: "Cloud coding agents",
        url: "https://jules.google/docs/changelog/",
        navLabel: "intentic vs cloud coding agents",
        menuBlurb: "The vendor's computer holds the repository, or a computer you choose.",
        family: "cloud",
        heading: "Cloud coding agent alternatives: managed vs self-hosted",
        shortAnswer:
            "A managed cloud agent holds the repository on the vendor's computers, and intentic runs it in a Docker sandbox on a computer you choose or on a hosted machine the platform operates.",
        sub: "Codex cloud, Claude Code cloud sessions, Grok Build cloud agents, and Devin are the live managed options. Jules is read-only and winds down on 31 December 2026.",
        theirPitch:
            "They run the task on the vendor's computers, can check out your repository, and return a diff or a pull request. Devin Outposts, Grok Build self-hosted machines, and Claude self-hosted environments move the commands onto computers you operate, and the vendor keeps the loop or the transcript.",
        verdict: [
            "A managed task continues after the laptop sleeps. Each intentic agent has its own git worktree, keeps running after you close the browser, and waits for you to review the diff before it merges.",
            "The software is MIT, with no feature tiers. Model use stays on your Claude, Codex, Gemini, or Grok account, and intentic does not meter tokens.",
        ],
        overlap: {
            title: "Both can work while your laptop is off",
            body: "Codex cloud, Claude Code, and Grok Build keep working while your computer is asleep. An intentic sandbox does the same on a server or a hosted machine, and stops when its computer sleeps.",
        },
        differences: [
            {
                title: "Local vs cloud execution",
                body: "Codex cloud uses a cloud workspace. Claude Code and Grok Build clone the repository into a VM they run. Cursor's cloud agent docs now redirect to Grok Build. Devin Outposts, Grok Build self-hosted machines, and Claude self-hosted environments run the commands on your computers, and the vendor keeps the loop or the transcript. intentic uses a Docker container, not a microVM.",
            },
            {
                title: "Compare the complete running cost",
                body: "Claude Code cloud sessions add no separate VM charge and count against the Claude plan. A hosted intentic machine is $0 for 40 awake hours a month, or $20 a month for Standard. The model bill stays on your own account.",
            },
            {
                title: "Privacy: trace the actual data flow",
                body: "The model provider still receives the prompt and tool results when the checkout is on your computer. A hosted intentic machine is one the platform operates. Grok Build strips a secret you mark as a runtime secret before it reaches the model. Claude's self-hosted runners keep the checkout on your hosts and send the transcript to Anthropic.",
            },
        ],
        table: [
            {
                label: "Setup and maintenance",
                intentic: "One sandbox you keep, on your computer or a hosted machine",
                them: "A fresh workspace per task, on the vendor's computers",
                theirs: true,
            },
            {
                label: "Execution",
                intentic: "Docker container on the computer you choose",
                them: "Vendor workspace or VM, or your computers on some products",
            },
            {
                label: "Always-on jobs",
                intentic: "While that computer stays awake",
                them: "While the vendor's computers stay awake",
            },
            {
                label: "Agent choice",
                intentic: "Claude, Codex, Gemini, or Grok, each on its own worktree",
                them: "That product's agent and models",
            },
            {
                label: "Review",
                intentic: "You review the diff before merge",
                them: "You review a diff or a pull request",
            },
            {
                label: "Privacy",
                intentic: "Your computer when you self-host, and the model still sees the prompt",
                them: "The vendor's computers, unless you use their worker option",
            },
        ],
        pickThem:
            "Pick a managed cloud agent when you want the vendor's computer to hold the repository and keep working after your laptop sleeps. For a repository only your network can reach, use Devin Outposts, a Grok Build self-hosted machine, or a Claude self-hosted environment. The vendor still keeps the loop or the transcript.",
        faq: [
            {
                question: "Which cloud coding agent is best?",
                answer: "There is no single best one. Compare Codex cloud, Claude Code, Grok Build, and Devin on the same task, including where the checkout lives and what the plan includes. Jules is read-only until 31 December 2026. Choose intentic when the sandbox should sit on a computer you choose.",
            },
            {
                question: "Are there free, open-source cloud coding agent alternatives?",
                answer: "OpenHands Agent Canvas is MIT and can run on a computer you keep on, and intentic is MIT and free to self-host. You still bring a model account. A vendor trial limit only caps that product.",
            },
            {
                question: "Can I self-host coding agents that work while my laptop is off?",
                answer: "Yes. Put the sandbox on a computer that stays on, or on a hosted intentic machine, and the agent keeps working after you close the browser. A sandbox on the laptop stops when the laptop sleeps.",
            },
            {
                question: "Do self-hosted agents keep all code and credentials local?",
                answer: "No. The model provider still receives the prompt and the tool results, and a hosted intentic machine is a computer the platform operates. Grok Build strips a secret you mark as a runtime secret before it reaches the model. A worker you run for Devin, Grok Build, or Claude Code still leaves the loop or the transcript with the vendor.",
            },
            {
                question: "Codex vs Jules vs Claude Code: what should I compare?",
                answer: "Compare where the repository runs, which plan pays for it, and how you review the diff. Codex cloud keeps working in a cloud workspace while your computer is asleep. Claude Code cloud sessions clone into an Anthropic VM, and a local session stays on your machine. Jules is read-only and winds down on 31 December 2026.",
            },
            {
                question: "Can a cloud coding agent run on my own infrastructure?",
                answer: "Sometimes. Devin Outposts, Grok Build self-hosted machines, and Claude self-hosted environments run the tools on your computers. The Claude environments are a Team and Enterprise public beta, off by default. The vendor still keeps the loop or the transcript. intentic runs the sandbox on the host you choose.",
            },
        ],
        sources: [
            { label: "Jules", url: "https://jules.google/" },
            { label: "Jules changelog", url: "https://jules.google/docs/changelog/" },
            { label: "Codex cloud", url: "https://learn.chatgpt.com/codex/cloud" },
            { label: "Grok Build cloud agent security", url: "https://docs.grok.com/build/agents-window/cloud-agent/security" },
            { label: "Grok Build self-hosted machines", url: "https://docs.grok.com/build/agents-window/cloud-agent/self-hosted" },
            { label: "Devin Outposts", url: "https://docs.devin.ai/cloud/outposts/overview" },
            { label: "Claude Code cloud sessions", url: "https://code.claude.com/docs/en/claude-code-on-the-web" },
            { label: "Claude self-hosted environments", url: "https://code.claude.com/docs/en/self-hosted-environments" },
            { label: "OpenHands Agent Canvas", url: "https://github.com/OpenHands/OpenHands" },
            { label: "OpenHands licence", url: "https://github.com/OpenHands/OpenHands/blob/main/LICENSE" },
        ],
        verifiedOn: "2026-12-29",
        meta: {
            title: "Cloud Coding Agent Alternatives: Self-Hosted | intentic",
            description:
                "Managed cloud agents hold the repository on the vendor's computers. Jules winds down on 31 December 2026. intentic runs the agent in a Docker sandbox on a computer you choose.",
            datePublished: PUBLISHED,
        },
    } satisfies ComparePage;

export default page;
