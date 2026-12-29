import type { ComparePage } from "../types";
import { docsHref } from "../../docs";
import { PUBLISHED } from "../hub";

/** /compare/cursor/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "cursor",
        name: "Grok Build",
        url: "https://grok.com/product/build",
        navLabel: "intentic vs Grok Build",
        menuBlurb: "Cursor's editor and cloud agents, now named Grok Build.",
        family: "editors",
        heading: "Cursor alternatives: where intentic fits",
        shortAnswer: "Keep Grok Build, the editor Cursor became, for inline edits and cloud agents, and use intentic to run Cursor Agent and your other plans, then review the diff before merge.",
        sub: "Cursor now sells as Grok Build. Keep the editor, or run Cursor Agent here on a plan you already pay for.",
        theirPitch: "Cursor is now Grok Build, Anysphere's coding app, after SpaceX acquired Cursor. The desktop app still includes the IDE, and cloud agents run in isolated VMs, test the change, and open pull requests.",
        verdict: [
            "New Grok Build plans are Free, Plus at $8 a month, and Premium at $30 a month. Cloud agents and automations start at Premium. Third-party models start there too, billed at API price. Accounts already on Pro stay at $20 a month.",
            "intentic is MIT and free to self-host, with no feature tiers. A hosted machine is $0 for 40 awake hours a month, or $20 a month on Standard. Model calls use your Claude, Codex, Gemini, or Grok plan, and a Cursor Agent turn still needs Cursor Pro.",
        ],
        overlap: { title: "Both run coding agents", body: "Both can run agents in parallel and hand you a diff. Grok Build gives each cloud agent an isolated VM. intentic runs each agent in a Docker sandbox, on your computer or a hosted machine, in its own git worktree." },
        differences: [
            { title: "Editor replacement or agent workspace?", body: "Grok Build is the editor Cursor became: inline edits, chat, and agents in the desktop app. intentic does not replace that typing. It runs supported agents, including Cursor Agent, in a sandbox and holds the diff for review before merge." },
            { title: "Free software and Cursor pricing", body: "New plans are Free, Plus at $8 a month, Premium at $30, Super at $100, and Ultra at $200. Teams seats are Premium at $30, Super at $100, or Ultra at $200. Legacy Pro remains $20 a month, and legacy Teams Standard remains $40 a user a month. intentic is free to self-host. Hosted is $0 for 40 awake hours a month, or $20 a month on Standard." },
            { title: "Self-hosting and local models", body: "On a self-hosted Grok Build machine, your worker runs the edits and the terminal. Grok Build still runs the agent loop and the model, and the worker sends file contents and command output back. In intentic the sandbox can run on your host, and a supported agent can call a model server you run. Cursor Agent still calls Cursor." },
        ],
        table: [
            { label: "Main workflow", intentic: "Assign an agent and review the diff before merge", them: "Inline edits and Tab completions in the editor", theirs: true },
            { label: "Licence", intentic: "MIT, free to self-host", them: "Proprietary, under Anysphere's terms" },
            { label: "Starting price", intentic: "Free to self-host, hosted Standard $20/month", them: "Free, then Plus at $8/month" },
            { label: "Cloud work", intentic: "Your computer, or one hosted machine", them: "An isolated VM per agent, from Premium", theirs: true },
            { label: "Customer-hosted execution", intentic: "Sandbox and agent both run on your host", them: "Tools on your machine, model in Grok Build's cloud" },
            { label: "Automation", intentic: "Schedules and events on every sandbox", them: "Schedules and events, from Premium" },
        ],
        together: { title: "Run Cursor's agent in intentic", body: "Cursor Pro runs Cursor Agent inside intentic. A free Grok Build login does not. intentic adds the sandbox, the worktree, and review before merge, and leaves the Grok Build bill on that account.", link: { label: "See models and accounts", href: docsHref("models") } },
        pickThem: "Pick Grok Build if you want Tab completions and inline edits in the editor, or cloud agents that keep working in their VMs after you close the laptop.",
        faq: [
            { question: "Is intentic a free, open-source Cursor alternative?", answer: "The software is free and MIT-licensed. Grok Build, the editor Cursor became, is a separate product you keep. Running Cursor Agent here needs a Cursor Pro subscription. A hosted machine and your model plan cost extra." },
            { question: "What does Cursor cost?", answer: "New buyers get The X Subscription: Free, Plus at $8 a month, Premium at $30, Super at $100, or Ultra at $200. Cloud agents start at Premium, and third-party models are extra from that tier. Legacy Pro is still $20 a month, and legacy Teams Standard is still $40 a user a month, for accounts that already have them." },
            { question: "Can I use local models instead of Cursor's hosted models?", answer: "No. A self-hosted Grok Build machine runs tools on your hardware, and Grok Build still runs the model. In intentic, a supported agent can call a model server you host. Cursor Agent still calls Cursor." },
            { question: "Is Cursor fully self-hosted or offline?", answer: "No. Self-hosted machines keep the checkout on your hardware, and Grok Build still runs planning and inference. Privacy Mode stops training on that code. It does not make the app offline. An intentic sandbox on your machine can still send code to the model provider you picked." },
            { question: "Cursor vs Claude Code or Codex: what is different?", answer: "Grok Build, the product Cursor became, is an editor plus hosted agents. Claude Code and Codex are coding agents. intentic runs those agents, and Cursor Agent, in one sandbox each. You keep the editor for the work you type." },
            { question: "Does Cursor already offer cloud agents and scheduling?", answer: "Yes. Grok Build cloud agents run in isolated VMs, and Automations fire on a schedule or an event. Both start on Premium, at $30 a month." },
        ],
        sources: [
            { label: "Cursor", url: "https://cursor.com/" },
            { label: "Grok Build", url: "https://grok.com/product/build" },
            { label: "Rename", url: "https://grok.com/news/cursor-is-now-grok-build" },
            { label: "Acquisition", url: "https://cursor.com/blog/joining-spacex" },
            { label: "Pricing", url: "https://grok.com/pricing" },
            { label: "Plan prices", url: "https://docs.grok.com/x-subscription/pricing" },
            { label: "Models and pricing", url: "https://docs.grok.com/build/agents-window/models-and-pricing" },
            { label: "Legacy plans", url: "https://docs.grok.com/build/agents-window/account/pricing/legacy-cursor-plans" },
            { label: "Cloud agents", url: "https://docs.grok.com/build/agents-window/cloud-agent" },
            { label: "Self-hosted machines", url: "https://docs.grok.com/build/agents-window/cloud-agent/self-hosted" },
            { label: "Automate", url: "https://cursor.com/automate" },
            { label: "Data use", url: "https://cursor.com/en-US/data-use" },
            { label: "Terms", url: "https://cursor.com/en-US/terms-of-service" },
        ],
        verifiedOn: "2026-12-29",
        meta: { title: "Cursor Alternative: Free, Open-Source Workspace | intentic", description: "Cursor is now Grok Build. Keep the editor for inline edits and cloud agents, or run Cursor Agent in intentic on plans you already pay for.", datePublished: PUBLISHED },
    } satisfies ComparePage;

export default page;
