import type { ComparePage } from "../types";

/** /compare/devin/. One page, edited on its own so a rewrite does not touch the others. */
const page = {
        slug: "devin",
        name: "Devin",
        url: "https://devin.ai/",
        navLabel: "intentic vs Devin",
        menuBlurb: "Cloud VMs that keep the repo after the laptop closes.",
        family: "cloud",
        heading: "Devin alternatives: free and self-hosted workspaces",
        shortAnswer:
            "Choose Devin when a Cognition virtual machine should hold the repository and keep working after you close the laptop, and intentic when that checkout and your model account stay in a sandbox you run.",
        sub: "Where the code sits, what Outposts actually moves, and what the current plans cost. intentic is MIT software for Claude, Codex, Gemini, and Grok.",
        theirPitch:
            "Devin is Cognition's software engineer. Cloud sessions run in Cognition's virtual machines, Desktop (the renamed Windsurf IDE) can run on your computer, and Outposts runs commands on your infrastructure while planning stays in Devin's cloud.",
        verdict: [
            "A Devin Cloud session clones the repository onto a virtual machine Cognition operates. Those machines include Windows and Mac. intentic runs each agent in a Docker sandbox on your computer or on a hosted machine, on your Claude, Codex, Gemini, or Grok plan, and you review the diff before it merges.",
            "Outposts and a local Desktop session move the commands onto hardware you operate. Devin's own agent still plans in Cognition's cloud, and the platform terms allow training on customer data unless a paid plan opts out.",
        ],
        overlap: {
            title: "Both put a diff in front of a person",
            body: "Both edit a repository, run tests, and open a pull request. Devin Review comments on that pull request. intentic keeps the conversation on its own git worktree and waits for your review before the change lands.",
        },
        differences: [
            {
                title: "Devin pricing: read the current plan",
                body: "Free is $0 with a light quota, Pro is $20 a month, and Max is $200 a month. Pro refreshes daily and weekly, Max weekly, and use past that allowance is billed at API pricing. Teams is a flat $80 a month for up to 100 members, with no per-seat fee. That $80 is shared credit, and admins buy more. Enterprise is quoted separately. intentic is MIT, with no feature tiers. Standard hosting is $20 a month per sandbox, a $0 size caps awake hours, and intentic does not meter tokens.",
            },
            {
                title: "What Devin Outposts self-hosts",
                body: "Outposts runs commands, file edits, and repository access on your VMs, containers, or a computer you already have. The worker uses outbound HTTPS and takes the session from a queue in Devin's cloud, while inference and planning stay there. Pro, Max, and Teams include it. intentic runs the workspace and the agent loop on the host you pick.",
            },
            {
                title: "Turnkey service or runtime choice",
                body: "Devin Cloud is Cognition's agent, from the web or from @Devin in Slack and Teams. Devin Desktop can also start other agents over ACP, including Claude, Codex, and Gemini CLI, and those sessions are billed by that vendor, under that vendor's terms. intentic runs Claude, Codex, Gemini, and Grok in one browser workspace, each in a Docker sandbox, on the plan you already have.",
            },
        ],
        table: [
            {
                label: "Main offering",
                intentic: "A sandbox workspace for agents on your own plans",
                them: "Devin Cloud, and Devin Desktop (formerly Windsurf)",
            },
            {
                label: "Software costs",
                intentic: "MIT. A $0 hosted size, or Standard at $20 a month per sandbox. Your model plan is separate.",
                them: "Free, Pro $20, Max $200, Teams $80 flat. A quota, then API pricing.",
            },
            {
                label: "Managed cloud",
                intentic: "An optional hosted machine. A sandbox on a laptop stops when the laptop sleeps.",
                them: "A virtual machine per session, including Windows and Mac, that keeps working with the laptop closed.",
                theirs: true,
            },
            {
                label: "Customer infrastructure",
                intentic: "The sandbox, the worktree, and the agent run on your computer or your hosted machine.",
                them: "Outposts runs the tools and the checkout on your machines. Planning stays in Devin's cloud.",
            },
            {
                label: "Team workflow",
                intentic: "Sharing is included. You review each change before it merges.",
                them: "Devin Review, @Devin in Slack and Teams, and SSO on the Teams plan.",
                theirs: true,
            },
            {
                label: "Agent choice",
                intentic: "Claude, Codex, Gemini, and Grok, on your plan, each in its own sandbox.",
                them: "Devin's agent in the cloud. Desktop can launch other ACP agents you already installed.",
            },
        ],
        pickThem:
            "Pick Devin if you want Cognition's virtual machine, including Windows or Mac, to keep the session after you close the laptop, with Devin Review and @Devin in Slack or Teams. Pick Outposts when the commands have to run on your network and you still want Devin to plan the work.",
        faq: [
            {
                question: "What is a free, open-source Devin alternative?",
                answer: "intentic is free MIT software you host yourself around Claude, Codex, Gemini, and Grok, and it does not reimplement Devin's agent. OpenHands is MIT as well. Its Agent Canvas runs the OpenHands agent and other agents on your machine by default. Devin's own Free plan is a proprietary desktop with a light quota, unlimited Tab completions, and unlimited inline edits.",
            },
            {
                question: "How much does Devin cost?",
                answer: "Free is $0, Pro is $20 a month, Max is $200 a month, and Teams is a flat $80 a month for up to 100 members with no per-seat price. Pro and Max include an allowance, daily and weekly on Pro and weekly on Max, and then bill at API pricing. The Teams fee is shared credit, and admins buy more. Enterprise is quoted separately. A separate offer gives $200 of cloud credit for 30 days on a standard Linux machine if you connect GitHub and use a ChatGPT plan.",
            },
            {
                question: "Can Devin be self-hosted with Outposts?",
                answer: "Outposts runs commands, file edits, and repository access on machines you operate, and inference and planning stay in Devin's cloud. The worker needs outbound HTTPS only, and Pro, Max, and Teams include it. Disconnecting from Cognition stops the agent loop.",
            },
            {
                question: "Devin vs OpenHands: what is the main trade-off?",
                answer: "Devin sells a managed virtual machine that keeps working for you. OpenHands is MIT software you run yourself, and Agent Canvas can also send work to OpenHands Cloud. intentic is a separate MIT workspace for the agents you already pay for, with a review before the change merges.",
            },
            {
                question: "Is Devin private when it runs on my infrastructure?",
                answer: "Outposts keeps the commands on your machines, and the planning still goes to Devin's cloud. The platform terms allow Cognition to use customer data for model training. A paid plan can opt out, and that opt-out also turns on zero data retention with the model providers. On intentic, the prompt goes to the provider on your account, and a hosted sandbox is a machine the platform operates.",
            },
            {
                question: "Devin vs intentic: which should I choose?",
                answer: "Choose Devin when Cognition should hold the repository in a virtual machine that keeps working after the laptop closes. Choose intentic when the checkout should sit in a Docker sandbox you run, on your own model plan, with a review before merge. Add the Devin quota, or the hosted machine's awake hours, when you compare cost.",
            },
            {
                question: "Devin vs Cursor or Claude Code: what is different?",
                answer: "Devin Cloud holds the repository on a Cognition virtual machine, and Devin Desktop is the renamed Windsurf IDE. Cursor stays an editor at the keyboard. Claude Code is an agent you can run in the terminal or, inside intentic, in a sandbox on your plan. The split is which computer holds the code, and which account pays for the model.",
            },
        ],
        sources: [
            { label: "Devin", url: "https://devin.ai/" },
            { label: "Pricing", url: "https://devin.ai/pricing" },
            { label: "Devin Desktop", url: "https://devin.ai/desktop" },
            { label: "Outposts", url: "https://docs.devin.ai/cloud/outposts/overview" },
            { label: "Desktop and ACP agents", url: "https://docs.devin.ai/desktop/acp" },
            { label: "Platform terms", url: "https://cognition.com/legal/platform-terms-of-service" },
            { label: "OpenHands", url: "https://github.com/OpenHands/OpenHands" },
        ],
        verifiedOn: "2026-12-29",
        meta: {
            title: "Devin Alternatives: Free & Self-Hosted Options | intentic",
            description:
                "Devin Cloud keeps the repository on Cognition's virtual machine. intentic runs your agents in a Docker sandbox you host, with current prices, Outposts, and the training opt-out.",
            datePublished: "2026-09-22",
        },
    } satisfies ComparePage;

export default page;
