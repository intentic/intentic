import { STATE_DIR } from "@intentic/constants";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import { ciFixConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import { nextDayStartIn, UTC } from "@intentic/sandbox-contract/time/zone";
import type { SubagentSession } from "@intentic/sandbox-contract/schemas/terminal";
import { SUPPORT_SWEEP_PATH } from "./browserShots";

// One afternoon across two repos, with a card in every lane `laneOf` distinguishes: attention (awaiting a parked
// question, conflict from a land overlap), active (running, one delegating to subagents), finished (ready, landed,
// idle). Times are relative to page load. Three of them have spawned child agents (spawnedChildren, auditFamily), which
// the board hangs under their cards, moving a card to the lane its children need: Attention for an ask only the reader
// can answer, Active for work still in flight under a finished parent.

// Conversation id shared by the roster, transcript route and attach stream (turn.ts supplies the script).
export const FEATURED_AGENT_ID = `cnv_checkout_stripe`;
// Agent parked on a question: the fleet attention badge's reason to exist.
export const AWAITING_AGENT_ID = `cnv_flaky_signup`;
// Agent holding a finished delta: what the review panel opens on and demonstrates Land now with.
export const REVIEW_AGENT_ID = `cnv_soft_deletes`;
// Agent whose land refuses: half the delta diverged, half is held by the owner's own edits.
export const CONFLICT_AGENT_ID = `cnv_auth_middleware`;
// A second agent at work, on another provider: what the showcase mode adds to the curated three.
export const LATENCY_AGENT_ID = `cnv_latency_p99`;
// Work already landed, by the other person's hand: the showcase's second finished card.
export const RELEASE_NOTES_AGENT_ID = `cnv_release_notes`;
// The nightly automation's run, started from Discord and held for a look in the morning: the showcase's third.
export const DEP_AUDIT_AGENT_ID = `cnv_dep_audit`;
// A chat whose last message the sandbox turned away for low memory: the words wait in its queue, held for one press.
export const HELD_AGENT_ID = `cnv_support_card`;
// That message, as the queue holds it; its picture is the sweep capture the workspace carries (fixture/browserShots.ts).
const HELD_MESSAGE_ID = `msg_01j9supportcard`;
// A conversation that has not started: its first message waits for the checkout agent's work to land, booked from the
// composer's Send later, and its own work lands by itself once it finishes.
const SCHEDULED_AGENT_ID = `cnv_checkout_docs`;
const SCHEDULED_MESSAGE_ID = `msg_01j9checkoutdocs`;
// The one fix agent the sandbox put on each failing main line (fixture/ci.ts), at the first failed job of the run that
// made it fail. Their ids are the daemon's own shape (ciFixConversationId): the repository, then that run's id, which a
// later failed run on the same branch does not share.
export const WEB_MAIN_FIXER_ID = ciFixConversationId(`web`, 4_818);
export const API_MAIN_FIXER_ID = ciFixConversationId(`api`, 90_314);

const minutes = (count: number): number => count * 60_000;

// Midnight on the daemon's UTC clock after `now`.
const midnightAfter = (now: number): number => nextDayStartIn(now, UTC);

// Two commands the soft-deletes agent left running past their calls: one finished, one still going.
export const SOFT_TYPECHECK_JOB = `job_soft_typecheck`;
export const SOFT_E2E_JOB = `job_soft_e2e`;
export const SOFT_DELETES_JOBS = (now: number) =>
    [
        {
            id: SOFT_TYPECHECK_JOB,
            label: `Typecheck the web client against the new row`,
            command: `pnpm -C web exec vue-tsc --noEmit -p tsconfig.app.json`,
            session: `agent-ses01j9s`,
            startedAt: now - minutes(24),
            endedAt: now - minutes(24) + 52_000,
            exitCode: 0,
        },
        {
            id: SOFT_E2E_JOB,
            label: `Run the web e2e suite`,
            command: `pnpm -C web e2e --project=chromium --reporter=line`,
            session: `agent-ses01j9s`,
            startedAt: now - minutes(19),
        },
    ] as const;

export const NO_ATTENTION = { plan: false, question: false, permission: false, capability: false, credential: false, conflict: false } as const;

// The program the key-rotation helper is parked on: its transcript's waiting card and its board card show the same one.
export const KEY_EXPIRE_PROGRAM = {
    text: `K="{{secret:stripe/secret-key}}"; for id in $(cat old-keys.txt); do curl -s -u "$K:" -X POST https://api.stripe.com/v1/api_keys/$id/expire; done`,
    language: `bash`,
    truncated: false,
    spans: [{ start: 3, end: 31 }],
} satisfies NonNullable<NonNullable<AgentSummary[`permissionAsk`]>[`program`]>;

// A child another conversation spawned: its own branch and worktree like any agent, `startedBy` naming its parent, and
// the parent's owner and account inherited.
const spawned = (parent: string, id: string, over: Omit<Partial<AgentSummary>, `id`> & Pick<AgentSummary, `title` | `status` | `updatedAt`>): AgentSummary => ({
    id,
    startedBy: `agent:${parent}`,
    startIn: `web`,
    sessionId: `ses_${id}`,
    provider: `claude`,
    harness: `claude-code`,
    model: `claude-sonnet-5`,
    effort: `medium`,
    account: `acc_claude_demo`,
    branch: `agent/${id}`,
    base: `4f1c8ab`,
    attention: NO_ATTENTION,
    turns: 1,
    ...over,
});

// The checkout agent's helpers, one of each standing: two at work (one on another provider), two settled, and one parked
// on a permission, which carries the checkout card into Attention. Then the release notes' helpers: settled ones ride
// under its finished card, and the one still translating lifts that card into Active, since Finished is no place for
// work in flight.
const spawnedChildren = (now: number): AgentSummary[] => [
    spawned(FEATURED_AGENT_ID, `sub-brisk-otter-4k2m`, {
        title: `Write the webhook handler tests`,
        status: `running`,
        provider: `codex`,
        harness: `native`,
        model: `gpt-5.2-codex`,
        runner: `omen`,
        activity: { tool: `Bash`, target: `pnpm -C api test src/webhooks`, todo: `Cover the signature check` },
        startedAt: now - minutes(2),
        updatedAt: now - 1_200,
        costUsd: 0.05,
    }),
    spawned(FEATURED_AGENT_ID, `sub-calm-heron-8p1d`, {
        title: `Port the pricing copy to the new plans`,
        status: `running`,
        activity: { tool: `Edit`, target: `web/src/pricing/plans.ts`, todo: `Rename the Team tier` },
        startedAt: now - 42_000,
        updatedAt: now - 800,
        costUsd: 0.02,
    }),
    spawned(FEATURED_AGENT_ID, `sub-quiet-fern-2x7c`, {
        title: `Map the existing billing tables`,
        status: `idle`,
        updatedAt: now - minutes(3),
        seenAt: now - minutes(3),
        costUsd: 0.03,
    }),
    spawned(FEATURED_AGENT_ID, `sub-swift-lark-9q3e`, {
        title: `Add the Stripe SDK to web`,
        status: `landed`,
        updatedAt: now - minutes(6),
        seenAt: now - minutes(6),
        costUsd: 0.04,
        diff: { files: 2, insertions: 18, deletions: 2 },
    }),
    spawned(FEATURED_AGENT_ID, `sub-keen-moth-5r8t`, {
        title: `Rotate the Stripe test keys`,
        status: `awaiting`,
        attention: { ...NO_ATTENTION, permission: true },
        permissionAsk: { requestId: `perm_keys_expire`, ask: `Send stripe/secret-key where its host guard can't check?`, program: KEY_EXPIRE_PROGRAM },
        updatedAt: now - 20_000,
        seenAt: now - minutes(1),
        costUsd: 0.01,
    }),
    spawned(RELEASE_NOTES_AGENT_ID, `sub-soft-pine-1a2b`, {
        title: `Collect the merged PRs since 2.3`,
        status: `idle`,
        model: `claude-haiku-4-5-20251001`,
        updatedAt: now - minutes(41),
        seenAt: now - minutes(40),
    }),
    spawned(RELEASE_NOTES_AGENT_ID, `sub-bold-reef-3c4d`, {
        title: `Summarise the breaking changes`,
        status: `landed`,
        model: `claude-haiku-4-5-20251001`,
        updatedAt: now - minutes(37),
        seenAt: now - minutes(36),
        diff: { files: 1, insertions: 9, deletions: 0 },
    }),
    spawned(RELEASE_NOTES_AGENT_ID, `sub-warm-dune-6e7f`, {
        title: `Translate the release notes into German`,
        status: `running`,
        provider: `codex`,
        harness: `native`,
        model: `gpt-5.2-codex`,
        activity: { tool: `Edit`, target: `docs/releases/2.4.de.md`, todo: `Translate the upgrade steps` },
        startedAt: now - minutes(5),
        updatedAt: now - 2_100,
    }),
];

// Fresh sessions a person opened on finished work (the board's "Code review in a fresh session"): cut from that work
// with none of its conversation, hung under its card like a spawned child. The audit was reviewed (three findings, none
// fixed yet) and tested; the release notes' review came back clean, but the notes changed after it.
const freshSessions = (now: number): AgentSummary[] => [
    spawned(`cnv_dep_audit`, `fresh-sharp-wren-7k2d`, {
        title: `Code review: Nightly dependency audit`,
        status: `idle`,
        model: `claude-opus-5`,
        startIn: undefined,
        fresh: { of: `cnv_dep_audit`, kind: `review`, at: now - minutes(130) },
        review: { at: now - minutes(118), source: `claude`, findings: 3, open: 3 },
        updatedAt: now - minutes(118),
        seenAt: now - minutes(118),
        costUsd: 0.21,
    }),
    spawned(`cnv_dep_audit`, `fresh-light-moss-2v6h`, {
        title: `Test: Nightly dependency audit`,
        status: `idle`,
        model: `claude-sonnet-5`,
        startIn: undefined,
        fresh: { of: `cnv_dep_audit`, kind: `test`, at: now - minutes(126) },
        updatedAt: now - minutes(110),
        seenAt: now - minutes(110),
        costUsd: 0.09,
    }),
    spawned(RELEASE_NOTES_AGENT_ID, `fresh-still-pond-4m8q`, {
        title: `Code review: Draft the release notes for 2.4`,
        status: `idle`,
        provider: `codex`,
        harness: `native`,
        model: `gpt-5.2-codex`,
        fresh: { of: RELEASE_NOTES_AGENT_ID, kind: `review`, at: now - minutes(52) },
        review: { at: now - minutes(48), source: `codex`, findings: 0, open: 0 },
        updatedAt: now - minutes(48),
        seenAt: now - minutes(47),
    }),
];

// What the checkout agent's own runtime ran in-process (its Agent tool) beside the conversations it spawned: no
// conversation of their own, so the roster names them, and the board deals them into the same tray as its spawned
// helpers, one still exploring and one whose plan came back.
export const inProcessSubagents = (now: number): SubagentSession[] => [
    {
        id: `toolu_01explore8k2m`,
        kind: `subagent`,
        conversationId: FEATURED_AGENT_ID,
        agentType: `Explore`,
        description: `Find every caller of createCheckoutSession`,
        model: `claude-sonnet-5`,
        effort: `low`,
        status: `running`,
        startedAt: now - minutes(1),
        activityAt: now - 3_000,
        lastTool: `Grep`,
        toolUses: 9,
    },
    {
        id: `toolu_01plan4x7c`,
        kind: `subagent`,
        conversationId: FEATURED_AGENT_ID,
        agentType: `Plan`,
        description: `Plan the webhook retry policy`,
        model: `claude-opus-5`,
        effort: `max`,
        status: `completed`,
        startedAt: now - minutes(9),
        endedAt: now - minutes(4),
        activityAt: now - minutes(4),
        toolUses: 14,
        summary: `Retry 5xx and timeouts with exponential backoff, cap at five attempts, and dead-letter the rest.`,
        verification: { state: `no-code` },
    },
    // Spawned but not started: no account of the provider carries it now, one nearly empty and one at the most agents it
    // takes at once.
    {
        id: `sub-still-heron-6w1f`,
        kind: `spawned`,
        conversationId: FEATURED_AGENT_ID,
        agentType: `Claude`,
        description: `Cover the declined-card path with a test`,
        provider: `claude`,
        model: `claude-opus-5`,
        effort: `medium`,
        status: `pending`,
        startedAt: now - minutes(12),
        activityAt: now - minutes(2),
        waits: {
            on: `allowance`,
            accounts: [
                { name: `work@acme.dev`, leftPercent: 7, reopensAt: now + minutes(137 * 60), running: 2 },
                { name: `team@acme.dev`, leftPercent: 75, reopensAt: now + minutes(239), running: 2, most: 2 },
            ],
        },
    },
];

// Epoch seconds, the unit a limit's reset travels in.
const seconds = (at: number): number => Math.round(at / 1000);

// An orchestrator fanned out over one batch each, as a test audit does: most of its Codex batches refused by the same
// spent allowance, two Gemini batches that never started, one still working and a few done. Every stop is its parent's
// news while it works, so the whole family is one card in Active with a tray of a handful of rows, not a dozen cards in
// Attention.
export const AUDIT_AGENT_ID = `cnv_test_audit`;
const auditFamily = (now: number): AgentSummary[] => {
    const resetsAt = seconds(now + minutes(21));
    const batch = (at: number): string => `Test audit, batch ${String(at).padStart(2, `0`)}`;
    const codex = { provider: `codex`, harness: `native`, model: `gpt-5.2-codex` } as const;
    return [
        {
            id: AUDIT_AGENT_ID,
            startIn: `web`,
            sessionId: `ses_01j9testaudit`,
            title: `Audit the test suite and prune the weakest tests`,
            modules: [`@acme/e2e`, `@acme/web`],
            status: `running`,
            provider: `claude`,
            harness: `claude-code`,
            model: `claude-opus-5`,
            effort: `high`,
            account: `acc_claude_demo`,
            branch: `agent/test-audit`,
            base: `4f1c8ab`,
            costUsd: 1.84,
            activity: { tool: `Bash`, target: `agents wait any`, todo: `Resume the Codex batches when the allowance reopens` },
            startedAt: now - minutes(38),
            updatedAt: now - 2_400,
            seenAt: now - minutes(30),
            attention: NO_ATTENTION,
            turns: 2,
            toolUses: 212,
            subagents: { running: 1, total: 12 },
            // The batches come from a workflow run (agent/subagents/workflows): it starts the next one as each ends, so
            // its tray names it with a Stop of its own.
            scriptRuns: [{ id: `wfr-3e5693e0-bde2`, name: `score-batches`, calls: 12, working: 1, failed: 8, phase: `Score`, startedAt: now - minutes(37) }],
        },
        spawned(AUDIT_AGENT_ID, `sub-lean-cedar-7h2k`, {
            title: batch(14),
            status: `running`,
            provider: `cursor`,
            harness: `native`,
            model: `composer-2.5`,
            activity: { tool: `Read`, target: `web/src/pricing/plans.test.ts`, todo: `Score each case against the rubric` },
            startedAt: now - minutes(6),
            updatedAt: now - 900,
        }),
        ...[3, 4, 5, 6, 7, 8].map((at, index) =>
            spawned(AUDIT_AGENT_ID, `sub-codex-batch-${at}`, {
                ...codex,
                title: batch(at),
                status: `error`,
                failureCode: `rate_limit`,
                failure: `exceeded retry limit, last status: 429 Too Many Requests`,
                limitResetsAt: resetsAt,
                limitHeld: true,
                updatedAt: now - minutes(9) - index * 20_000,
                seenAt: now - minutes(12),
            }),
        ),
        ...[11, 12].map((at, index) =>
            spawned(AUDIT_AGENT_ID, `sub-gemini-batch-${at}`, {
                provider: `gemini`,
                harness: `native`,
                model: `gemini-3-pro`,
                title: batch(at),
                status: `error`,
                failure: `Verify your account to continue.`,
                updatedAt: now - minutes(11) - index * 15_000,
                seenAt: now - minutes(12),
            }),
        ),
        ...[1, 2, 9].map((at, index) =>
            spawned(AUDIT_AGENT_ID, `sub-done-batch-${at}`, {
                ...codex,
                title: batch(at),
                status: `landed`,
                updatedAt: now - minutes(20) - index * minutes(2),
                seenAt: now - minutes(20) - index * minutes(2),
                costUsd: 0.12,
            }),
        ),
    ];
};

// The two people on this demo sandbox, the same pair the presence roster draws (daemon.ts): the reader is Ada, so a
// chip carrying her reads as one of her own and a chip carrying only Grace is one to press.
const ADA = { email: `ada@acme.dev`, name: `Ada Lovelace` };
const GRACE = { email: `grace@acme.dev`, name: `Grace Hopper` };

// An automation on a ten-minute clock, each fire a conversation of its own: its runs ride the card of its latest one
// (sandbox-contract models/agent-stack.ts) rather than filling Finished with a card per run. One failed half an hour ago
// and the runs since went through, so the failure is the stack's history, not news.
export const TRIAGE_AUTOMATION_ID = `inbox-triage`;
const triageRun = (now: number, ago: number): AgentSummary => ({
    id: `a-${TRIAGE_AUTOMATION_ID}-${(now - minutes(ago)).toString(36)}`,
    origin: { automationId: TRIAGE_AUTOMATION_ID, provider: `schedule` },
    sessionId: `ses_triage_${ago}`,
    title: [`Triage new support emails`, `Label and route new support emails`, `Sort the support inbox`][ago % 3] ?? ``,
    status: `landed`,
    provider: `claude`,
    harness: `claude-code`,
    model: `claude-haiku-4-5`,
    account: `ops@acme.dev`,
    branch: `agent/a-${TRIAGE_AUTOMATION_ID}-${ago}`,
    base: `9b2d10e`,
    costUsd: 0.02,
    updatedAt: now - minutes(ago) + 40_000,
    seenAt: now - minutes(ago) + 40_000,
    attention: NO_ATTENTION,
    turns: 1,
    toolUses: 6,
});
const automationRuns = (now: number): AgentSummary[] => [
    ...[3, 13, 23, 43, 53, 63].map((ago) => triageRun(now, ago)),
    { ...triageRun(now, 33), status: `error`, failure: `The mail server refused the connection.` },
];

// (2026-12-14) An extension that starts an agent per item: the storefront kit (daemon/extensions/extensionList.ts) writing
// each product's copy, pressed by Grace. Its runs ride the card of its latest one as an automation's do (sandbox-contract
// models/agent-stack.ts): three at work, a few done, and one that failed, which keeps calling through the card since no
// later run answers for another product's failure.
const STOREFRONT_RUN = { id: `shopkit.storefront`, job: `product-copy` } as const;
const copyRun = (now: number, product: string, over: Omit<Partial<AgentSummary>, `id` | `title`> & Pick<AgentSummary, `status` | `updatedAt`>): AgentSummary => {
    const slug = product.toLowerCase().replaceAll(` `, `-`);
    return {
        id: `cnv_copy_${slug.replaceAll(`-`, `_`)}`,
        extension: STOREFRONT_RUN,
        startedBy: GRACE.email,
        owner: { ...GRACE, since: now - minutes(30) },
        sessionId: `ses_copy_${slug}`,
        title: `Write product copy for ${product}`,
        provider: `claude`,
        harness: `claude-code`,
        model: `claude-haiku-4-5`,
        account: `acc_claude_demo`,
        branch: `agent/copy-${slug}`,
        base: `9b2d10e`,
        attention: NO_ATTENTION,
        turns: 1,
        ...over,
    };
};
const storefrontRuns = (now: number): AgentSummary[] => [
    ...[`Trail Runner 2`, `Merino Crew`, `Packable Shell`].map((product, at) =>
        copyRun(now, product, { status: `landed`, costUsd: 0.03, updatedAt: now - minutes(28 - at * 3), seenAt: now - minutes(28 - at * 3) }),
    ),
    copyRun(now, `Canvas Tote`, { status: `error`, failure: `The product photo would not open.`, costUsd: 0.01, updatedAt: now - minutes(17) }),
    ...[`Wool Beanie`, `Rain Shell`, `Hiking Sock 3-Pack`].map((product, at) =>
        copyRun(now, product, {
            status: `running`,
            startedAt: now - minutes(6 - at * 2),
            updatedAt: now - 3_000,
            costUsd: 0.01,
            activity: { tool: `Read`, target: `products/${product.toLowerCase().replaceAll(` `, `-`)}.json` },
        }),
    ),
];

export const fleetRoster = (now: number): AgentSummary[] => [
    {
        id: FEATURED_AGENT_ID,
        startIn: `web`,
        sessionId: `ses_01j9checkout`,
        title: `Add Stripe checkout to the pricing page`,
        modules: [`@acme/web`, `@acme/api`],
        status: `running`,
        provider: `claude`,
        harness: `claude-code`,
        model: `claude-sonnet-5`,
        effort: `high`,
        thinking: true,
        account: `acc_claude_demo`,
        branch: `agent/checkout-stripe`,
        base: `4f1c8ab`,
        costUsd: 0.42,
        inputTokens: 46_200,
        outputTokens: 5_240,
        contextTokens: 34_000,
        contextWindow: 200_000,
        activity: { tool: `Edit`, target: `web/src/pricing/CheckoutPanel.tsx`, todo: `Wire the checkout session endpoint` },
        startedAt: now - minutes(4),
        updatedAt: now - 1_500,
        seenAt: now - minutes(4),
        attention: NO_ATTENTION,
        // Its own list, as the rim counts it: two done, the third in hand.
        checklist: { done: 2, total: 5, doing: 1 },
        turns: 6,
        toolUses: 74,
        subagents: { running: 3, total: 5 },
        diff: { files: 3, insertions: 64, deletions: 12 },
        // Both people, one of them the reader: the chip is lit and its hover reads "Grace Hopper, you".
        reactions: [
            {
                emoji: `👍`,
                by: [
                    { ...GRACE, at: now - minutes(3) },
                    { ...ADA, at: now - minutes(2) },
                ],
            },
            { emoji: `🚀`, by: [{ ...GRACE, at: now - minutes(3) }] },
        ],
    },
    {
        id: AWAITING_AGENT_ID,
        startIn: `web`,
        sessionId: `ses_01j9flaky`,
        title: `Fix the flaky signup e2e test`,
        modules: [`@acme/e2e`],
        status: `awaiting`,
        provider: `claude`,
        harness: `claude-code`,
        model: `claude-opus-5`,
        effort: `max`,
        thinking: true,
        account: `acc_claude_demo`,
        branch: `agent/flaky-signup`,
        base: `4f1c8ab`,
        costUsd: 0.18,
        inputTokens: 21_400,
        outputTokens: 2_480,
        contextTokens: 16_800,
        contextWindow: 200_000,
        // Parked on its question for most of an hour: its cache is in the last fifth of its life, so the card offers to keep it.
        promptCache: { at: now - minutes(50), ttlMs: minutes(60), keepableUntil: now + minutes(10 + 9 * 50) },
        updatedAt: now - minutes(2),
        seenAt: now - minutes(9),
        attention: { ...NO_ATTENTION, question: true },
        // Asked mid-item: the rim draws the item it holds in the info ink, apart from a working card's gold.
        checklist: { done: 1, total: 4, doing: 1 },
        turns: 3,
        toolUses: 28,
        diff: { files: 2, insertions: 22, deletions: 6 },
        // The flake it is chasing failed again on its last run, which is what it is asking about.
        proof: { at: now - minutes(2), verification: `failing`, check: `pnpm -C web e2e signup.spec.ts` },
    },
    {
        id: CONFLICT_AGENT_ID,
        startIn: `api`,
        sessionId: `ses_01j9auth`,
        title: `Refactor the auth middleware onto the new session store`,
        modules: [`@acme/api`],
        status: `conflict`,
        provider: `codex`,
        harness: `native`,
        model: `gpt-5.2-codex`,
        account: `acc_claude_demo`,
        branch: `agent/auth-middleware`,
        base: `4f1c8ab`,
        costUsd: 0.54,
        inputTokens: 40_600,
        outputTokens: 5_600,
        contextTokens: 32_000,
        contextWindow: 272_000,
        updatedAt: now - minutes(11),
        seenAt: now - minutes(40),
        attention: { ...NO_ATTENTION, conflict: true },
        turns: 9,
        toolUses: 118,
        diff: { files: 3, insertions: 72, deletions: 18 },
    },
    {
        id: LATENCY_AGENT_ID,
        startIn: `api`,
        // CI job holding a control token; renders as the card's second provenance line.
        startedBy: `token:nightly CI`,
        sessionId: `ses_01j9latency`,
        title: `Investigate the p99 latency spike on /checkout`,
        modules: [`@acme/api`],
        status: `running`,
        provider: `codex`,
        harness: `native`,
        model: `gpt-5.2-codex`,
        effort: `medium`,
        account: `acc_claude_demo`,
        branch: `agent/latency-p99`,
        base: `4f1c8ab`,
        costUsd: 0.16,
        inputTokens: 18_600,
        outputTokens: 1_720,
        contextTokens: 11_400,
        contextWindow: 272_000,
        activity: { tool: `Bash`, target: `pnpm -C api bench:checkout --p99` },
        startedAt: now - minutes(1),
        updatedAt: now - 900,
        seenAt: now - minutes(1),
        attention: NO_ATTENTION,
        // Every item done and the turn still running: the rim's seal is what is in hand.
        checklist: { done: 4, total: 4 },
        turns: 2,
        toolUses: 19,
    },
    // Two steps of one workflow run: ordinary agents in every respect except sharing a `workflow` name.
    {
        id: `wf-a3f19c22-review-perf`,
        startIn: `web`,
        sessionId: `ses_01j9wfperf`,
        title: `Review the checkout change for performance regressions`,
        status: `running`,
        provider: `claude`,
        harness: `claude-code`,
        model: `claude-sonnet-5`,
        effort: `high`,
        account: `acc_claude_demo`,
        branch: `agent/wf-a3f19c22-review-perf`,
        base: `4f1c8ab`,
        costUsd: 0.13,
        inputTokens: 13_200,
        outputTokens: 1_180,
        contextTokens: 8_600,
        contextWindow: 200_000,
        activity: { tool: `Read`, target: `api/src/checkout/session.ts`, todo: `Trace the added round-trips` },
        startedAt: now - minutes(2),
        updatedAt: now - 1_100,
        seenAt: now - minutes(2),
        attention: NO_ATTENTION,
        turns: 2,
        toolUses: 21,
        loop: { state: `running`, iteration: 2, maxIterations: 6, goal: `no added round-trips on the hot path` },
        workflow: { runId: `a3f19c22`, name: `Ship a reviewed change`, step: `Review for performance`, index: 3, total: 4 },
    },
    {
        id: `wf-a3f19c22-review-security`,
        startIn: `web`,
        sessionId: `ses_01j9wfsec`,
        title: `Review the checkout change for security holes`,
        status: `running`,
        provider: `codex`,
        harness: `native`,
        model: `gpt-5.2-codex`,
        effort: `high`,
        account: `acc_claude_demo`,
        branch: `agent/wf-a3f19c22-review-security`,
        base: `4f1c8ab`,
        costUsd: 0.08,
        inputTokens: 9_800,
        outputTokens: 880,
        contextTokens: 6_400,
        contextWindow: 272_000,
        activity: { tool: `Grep`, target: `webhook signature verification`, todo: `Check the webhook is authenticated` },
        startedAt: now - minutes(2) + 1_400,
        updatedAt: now - 700,
        seenAt: now - minutes(2),
        attention: NO_ATTENTION,
        turns: 1,
        toolUses: 14,
        loop: { state: `running`, iteration: 1, maxIterations: 6, goal: `no unauthenticated path reaches the ledger` },
        workflow: { runId: `a3f19c22`, name: `Ship a reviewed change`, step: `Review for security`, index: 4, total: 4 },
    },
    {
        id: REVIEW_AGENT_ID,
        startIn: `api`,
        sessionId: `ses_01j9soft`,
        title: `Soft-delete the users table`,
        modules: [`@acme/db`, `@acme/api`],
        status: `ready`,
        provider: `claude`,
        harness: `claude-code`,
        model: `claude-sonnet-5`,
        account: `acc_claude_demo`,
        branch: `agent/soft-deletes`,
        base: `4f1c8ab`,
        autoLand: false,
        costUsd: 0.68,
        inputTokens: 52_000,
        outputTokens: 7_100,
        contextTokens: 40_000,
        contextWindow: 200_000,
        // Held for review and kept warm meanwhile: refreshed twice, so picking it up reads the cache instead of re-sending.
        promptCache: { at: now - minutes(6), ttlMs: minutes(60), keepableUntil: now + minutes(54 + 7 * 50) },
        keepWarm: { since: now - minutes(106), until: now + minutes(134), refreshes: 2, readTokens: 39_400 },
        updatedAt: now - minutes(18),
        seenAt: now - minutes(18),
        attention: NO_ATTENTION,
        checklist: { done: 3, total: 3 },
        turns: 12,
        toolUses: 164,
        diff: { files: 4, insertions: 68, deletions: 14 },
        // Somebody else's mark, waiting: work held on a branch is exactly what a teammate says 👀 about.
        reactions: [{ emoji: `👀`, by: [{ ...GRACE, at: now - minutes(16) }] }],
        jobs: SOFT_DELETES_JOBS(now).map(({ command: _command, ...job }) => job),
        proof: { at: now - minutes(18), verification: `verified`, check: `pnpm -C api test src/db` },
    },
    {
        id: RELEASE_NOTES_AGENT_ID,
        owner: { email: `ada@acme.dev`, name: `Ada Lovelace`, since: now - minutes(140) },
        startedBy: `ada@acme.dev`,
        sessionId: `ses_01j9notes`,
        title: `Draft the release notes for 2.4`,
        modules: [`docs`],
        status: `landed`,
        undoable: true,
        provider: `claude`,
        harness: `claude-code`,
        model: `claude-haiku-4-5-20251001`,
        account: `acc_claude_demo`,
        branch: `agent/release-notes`,
        base: `4f1c8ab`,
        costUsd: 0.04,
        inputTokens: 9_200,
        outputTokens: 1_180,
        contextTokens: 7_400,
        contextWindow: 200_000,
        updatedAt: now - minutes(34),
        seenAt: now - minutes(33),
        attention: NO_ATTENTION,
        checklist: { done: 4, total: 4 },
        turns: 2,
        toolUses: 11,
        diff: { files: 1, insertions: 22, deletions: 3 },
        // It reworded the changelog page's headings and never ran or opened it: pushed, it is what made `web`'s main CI fail.
        proof: { at: now - minutes(34), verification: `unproven`, unviewed: 1 },
        // It pushed the notes' branch itself from a clone outside the workspace: a push, so the card's corner glyph rather
        // than a line, the long path whole in its hover.
        reach: {
            at: now - minutes(34),
            published: [{ remote: `origin`, branch: `listing/release-notes-2.4`, dir: `/tmp/release-notes`, command: `git push origin` }],
        },
    },
    {
        id: DEP_AUDIT_AGENT_ID,
        owner: { email: `grace@acme.dev`, name: `Grace Hopper`, since: now - minutes(95) },
        startedBy: `ada@acme.dev`,
        sessionId: `ses_01j9audit`,
        title: `Nightly dependency audit`,
        modules: [`@acme/web`, `@acme/api`, `@acme/e2e`],
        status: `idle`,
        provider: `claude`,
        harness: `claude-code`,
        model: `claude-sonnet-5`,
        account: `ops@acme.dev`,
        branch: `agent/dep-audit`,
        base: `9b2d10e`,
        origin: { automationId: `nightly-audit`, provider: `discord`, channelId: `1180-eng-alerts`, author: `#eng-alerts` },
        costUsd: 0.14,
        inputTokens: 20_400,
        outputTokens: 2_360,
        contextTokens: 12_600,
        contextWindow: 200_000,
        updatedAt: now - minutes(392),
        seenAt: now - minutes(120),
        attention: NO_ATTENTION,
        // Finished with its list left short: the seal is closed, and two ticks stay open.
        checklist: { done: 3, total: 5 },
        turns: 4,
        toolUses: 46,
        diff: { files: 3, insertions: 14, deletions: 9 },
        proof: { at: now - minutes(392), verification: `verified`, check: `pnpm -C api test` },
        // The third advisory was in an installed extension, and it patched the installed copy in place: live in every
        // conversation, on no branch, and gone with that extension's next update.
        reach: {
            at: now - minutes(392),
            live: [{ path: `${STATE_DIR}/local/extensions/intentic-deployments`, extension: `intentic.deployments` }],
        },
    },
    // Started by the sandbox, not by anyone on the team, at the first failed job of the release notes' push to `web`'s
    // main, and sent the next push's failures on main too: its second turn is working on both.
    {
        id: WEB_MAIN_FIXER_ID,
        startIn: `web`,
        sessionId: `ses_01j9cifixweb`,
        title: `Fix CI: Draft the release notes for 2.4`,
        modules: [`docs`],
        status: `running`,
        provider: `claude`,
        harness: `claude-code`,
        model: `claude-sonnet-5`,
        effort: `high`,
        account: `acc_claude_demo`,
        branch: `agent/${WEB_MAIN_FIXER_ID}`,
        base: `9d20f6b`,
        costUsd: 0.11,
        inputTokens: 18_900,
        outputTokens: 1_640,
        contextTokens: 14_200,
        contextWindow: 200_000,
        activity: { tool: `Bash`, target: `pnpm -C web vitest run src/pages/changelog.test.ts`, todo: `Re-run only the failing tests` },
        startedAt: now - minutes(6),
        updatedAt: now - 1_300,
        seenAt: now - minutes(6),
        attention: NO_ATTENTION,
        turns: 2,
        toolUses: 23,
        diff: { files: 1, insertions: 6, deletions: 4 },
    },
    // `api`'s: it read the logs, found the failure outside the code, and finished without changing anything, so main's failure
    // was handed back and waits for you.
    {
        id: API_MAIN_FIXER_ID,
        startIn: `api`,
        sessionId: `ses_01j9cifixapi`,
        title: `Fix CI: Bump the Stripe SDK to 17`,
        status: `idle`,
        provider: `claude`,
        harness: `claude-code`,
        model: `claude-sonnet-5`,
        effort: `high`,
        account: `acc_claude_demo`,
        branch: `agent/${API_MAIN_FIXER_ID}`,
        base: `b3e9a07`,
        costUsd: 0.09,
        inputTokens: 15_300,
        outputTokens: 1_210,
        contextTokens: 11_800,
        contextWindow: 200_000,
        updatedAt: now - minutes(19),
        seenAt: now - minutes(40),
        attention: NO_ATTENTION,
        turns: 3,
        toolUses: 29,
    },
    {
        id: HELD_AGENT_ID,
        startIn: `web`,
        sessionId: `ses_01j9supportcard`,
        title: `Summary card for the support dashboard`,
        status: `error`,
        failureCode: `sandbox-memory-low`,
        failure: `Sandbox memory is low: 12.4 GiB resident + 3.6 GiB swapped, against 18.0 GiB.`,
        provider: `claude`,
        harness: `claude-code`,
        model: `claude-sonnet-5`,
        effort: `high`,
        account: `acc_claude_demo`,
        branch: `agent/support-card`,
        base: `4f1c8ab`,
        costUsd: 0.19,
        inputTokens: 16_800,
        outputTokens: 1_940,
        contextTokens: 12_600,
        contextWindow: 200_000,
        updatedAt: now - minutes(1),
        seenAt: now - minutes(1),
        attention: NO_ATTENTION,
        turns: 1,
        toolUses: 14,
        queue: {
            items: [
                {
                    id: HELD_MESSAGE_ID,
                    text: `Now put the same summary card on the support dashboard. Match this capture: counts on the left, the "Queue clear" pill top right.`,
                    attachments: [SUPPORT_SWEEP_PATH],
                    voice: `person`,
                    queuedAt: now - minutes(1),
                    revision: 3,
                    serves: { agent: `claude`, harness: `claude-code`, model: `claude-sonnet-5`, effort: `high`, account: `acc_claude_demo` },
                },
            ],
            revision: 3,
            paused: `refused`,
        },
    },
    {
        id: SCHEDULED_AGENT_ID,
        startIn: `web`,
        title: `Document the new checkout in the user guide`,
        status: `idle`,
        provider: `claude`,
        harness: `claude-code`,
        model: `claude-sonnet-5`,
        effort: `medium`,
        account: `acc_claude_demo`,
        branch: `agent/checkout-docs`,
        updatedAt: now - minutes(3),
        seenAt: now - minutes(3),
        attention: NO_ATTENTION,
        autoLand: true,
        queue: {
            items: [
                {
                    id: SCHEDULED_MESSAGE_ID,
                    text: `Once the Stripe checkout is in, document it in the user guide: the new plan picker, the checkout steps, and what a declined card shows.`,
                    voice: `person`,
                    queuedAt: now - minutes(3),
                    revision: 1,
                    after: FEATURED_AGENT_ID,
                    serves: { agent: `claude`, harness: `claude-code`, model: `claude-sonnet-5`, effort: `medium`, account: `acc_claude_demo` },
                },
            ],
            revision: 1,
            paused: `scheduled`,
            after: FEATURED_AGENT_ID,
        },
        next: { kind: `land`, after: FEATURED_AGENT_ID, count: 1 },
    },
    ...spawnedChildren(now),
    ...freshSessions(now),
    ...auditFamily(now),
    ...automationRuns(now),
    ...storefrontRuns(now),
];

// THE BUSY RECORDING'S EXTRA SESSIONS (mode.ts `busy`): the whole fleet plus a working day's worth more in Active, the
// board the Active lane's groups (activePhase.ts) were designed against. Seven turns at work, started a minute to two
// hours ago; messages booked for later today and tomorrow; two held on a spent allowance until it reopens; one waiting
// on memory; one watching CI. Listed shuffled, as a roster arrives, so the lane's order is the board's own.
const busyCard = (id: string, title: string, over: Omit<Partial<AgentSummary>, `id` | `title`> & Pick<AgentSummary, `status` | `updatedAt`>): AgentSummary => ({
    id,
    title,
    startIn: `web`,
    sessionId: `ses_${id}`,
    provider: `claude`,
    harness: `claude-code`,
    model: `claude-opus-5-5`,
    effort: `high`,
    account: `acc_claude_demo`,
    branch: `agent/${id.replace(`cnv_busy_`, ``)}`,
    base: `4f1c8ab`,
    attention: NO_ATTENTION,
    turns: 1,
    ...over,
});

const busyWorking = (now: number, id: string, title: string, startedMinutesAgo: number, tool: string, target: string): AgentSummary =>
    busyCard(id, title, {
        status: `running`,
        startedAt: now - minutes(startedMinutesAgo),
        updatedAt: now - 2_000,
        costUsd: Math.round(startedMinutesAgo * 4) / 100,
        activity: { tool, target },
    });

export const busyFleet = (now: number): AgentSummary[] => [
    busyCard(`cnv_busy_font`, `Add the shared agents font to the site`, {
        status: `idle`,
        updatedAt: now - minutes(40),
        next: { kind: `send`, at: now + minutes(185), count: 1 },
    }),
    // A turn that died with its process's log behind it, and a Continue booked for its account's reopen: the card says when it
    // goes on and offers it now, never the log.
    busyCard(`cnv_busy_compare`, `Rewrite the compare pages' content`, {
        status: `error`,
        failure: `Internal error. stderr: 2026-12-25T08:04:07Z ERROR responses API error status=402 Payment Required error_message=Grok Build usage balance exhausted`,
        provider: `grok`,
        model: `grok-4.7`,
        updatedAt: now - minutes(52 * 60),
        next: { kind: `send`, at: now + minutes(36 * 60), count: 1 },
        queue: {
            items: [{ id: `busy_compare_continue`, text: ``, voice: `person`, queuedAt: now - minutes(48 * 60), revision: 1, until: now + minutes(36 * 60), continues: true }],
            revision: 1,
            paused: `scheduled`,
            until: now + minutes(36 * 60),
        },
    }),
    busyWorking(now, `cnv_busy_access`, `Audit access denial UX patterns`, 138, `Read`, `web/src/features/access/AccessDenied.vue`),
    // The turn itself held behind the spent allowance (Codex's refusal, accounts.ts demoRefusals) and set to go again at the
    // reset: the chat whose one appointment is re-timed from its card.
    busyCard(`cnv_busy_icon`, `Add an icon to the shared agent header`, {
        status: `error`,
        failureCode: `rate_limit`,
        failure: `Usage limit reached.`,
        provider: `codex`,
        model: `gpt-5.2-codex`,
        updatedAt: now - minutes(25),
        limitResetsAt: seconds(now + minutes(45)),
        limitHeld: true,
        limitPolicy: `resend`,
        next: { kind: `rerun`, at: now + minutes(45) },
    }),
    busyWorking(now, `cnv_busy_search`, `Research workspace file search performance`, 29, `Bash`, `rg --stats "useSearch" web/src`),
    busyCard(`cnv_busy_mocks`, `Audit mocks and hardcoded values`, {
        status: `error`,
        failureCode: `rate_limit`,
        failure: `Usage limit reached.`,
        provider: `codex`,
        model: `gpt-5.2-codex`,
        updatedAt: now - minutes(31),
        limitResetsAt: seconds(now + minutes(46)),
        next: { kind: `rerun`, at: now + minutes(46) },
        // And a question besides: the corner says the limit, the press is still the one every waiting card has.
        diff: { files: 14, insertions: 3_712, deletions: 772 },
        attention: { ...NO_ATTENTION, leftOpen: true },
        leftOpen: {
            at: now - minutes(31),
            run: `run_busy_mocks`,
            items: [{ id: `open_busy_mocks`, kind: `owner`, asks: `yes-no`, ends: true, text: `Should the recorded fixtures go too?` }],
        },
    }),
    busyWorking(now, `cnv_busy_chips`, `Redesign the sandbox environment section with chips`, 12, `Edit`, `web/src/features/sandbox/EnvironmentSection.vue`),
    busyCard(`cnv_busy_ci`, `Fix the flaky upload test on main`, {
        status: `idle`,
        updatedAt: now - minutes(8),
        awaitingWake: true,
        watches: [{ id: `watch_busy_ci`, note: `CI run 4821 on main`, intervalSeconds: 60, deadlineAt: now + minutes(112) }],
    }),
    // Something asked of the reader while a watch still runs: the press, the facts and the watch's countdown on one card.
    busyCard(`cnv_busy_listener`, `Fix the unapproved listener imports in the chat daemon`, {
        status: `landed`,
        updatedAt: now - minutes(14),
        diff: { files: 21, insertions: 2_043, deletions: 496 },
        attention: { ...NO_ATTENTION, leftOpen: true },
        leftOpen: {
            at: now - minutes(14),
            run: `run_busy_listener`,
            items: [
                {
                    id: `open_busy_listener`,
                    kind: `owner`,
                    asks: `yes-no`,
                    text: `Should the old listener go in this release, or stay one more week for the clients that have not updated?`,
                },
            ],
        },
        watches: [{ id: `watch_busy_listener`, note: `Staging run 912 on the chat daemon`, intervalSeconds: 300, deadlineAt: now + minutes(23 * 60 + 25) }],
    }),
    // Work done and not landed while its agent still watches a release: Land now, and the watch on its own line.
    busyCard(`cnv_busy_release`, `Give the export endpoint its own rate limit`, {
        status: `ready`,
        updatedAt: now - minutes(11),
        seenAt: now - minutes(10),
        diff: { files: 6, insertions: 142, deletions: 31 },
        awaitingWake: true,
        // And a server left up for the reader: two things still running, folded into one line over the composer.
        jobs: [{ id: `job_busy_release`, label: `Serve the export preview`, session: `cnv_busy_release`, startedAt: now - minutes(13), handed: true, ports: [5173] }],
        watches: [{ id: `watch_busy_release`, note: `Release 2.4 reaching production`, intervalSeconds: 300, deadlineAt: now + minutes(5 * 60 + 12) }],
    }),
    // An orchestrator at rest while its fan-out works: what its workers brought waits on its branch for its next turn,
    // which lands it, so the card shows the figure and no press.
    busyCard(`cnv_busy_phone`, `Audit the phone app, view by view`, {
        status: `idle`,
        updatedAt: now - minutes(24),
        diff: { files: 41, insertions: 1_902, deletions: 807 },
        awaitingWake: true,
        landsWithNextTurn: true,
        subagents: { running: 4, total: 9 },
        scriptRuns: [{ id: `wfr-busy-phone`, name: `Phone audit`, calls: 9, working: 4, failed: 0, phase: `Views`, startedAt: now - minutes(150) }],
        watches: [{ id: `watch_busy_phone`, note: `Check the workers again`, intervalSeconds: 60, deadlineAt: now + minutes(36) }],
    }),
    // A closing that asked several things at once, a secret and the answer to another chat's card among them, and offered
    // more besides.
    busyCard(`cnv_busy_invites`, `Let admins resend expired invites`, {
        status: `landed`,
        updatedAt: now - minutes(21),
        diff: { files: 9, insertions: 318, deletions: 44 },
        attention: { ...NO_ATTENTION, leftOpen: true },
        leftOpen: {
            at: now - minutes(21),
            run: `run_busy_invites`,
            items: [
                { id: `open_invites_expire`, kind: `owner`, asks: `yes-no`, text: `Should invites that expired before this change be resendable too?` },
                { id: `open_invites_limit`, kind: `owner`, asks: `open`, text: `How many times may one invite be sent again before it is blocked?` },
                { id: `open_invites_sender`, kind: `owner`, ends: true, text: `Verify the sender address mail@acme.dev at the mail provider.` },
                { id: `open_invites_key`, kind: `owner`, secret: true, text: `Give the API key of the mail provider's acme-mail account.` },
                { id: `open_invites_ssh`, kind: `owner`, text: `Connect SSH for staging.acme.dev`, card: { conversationId: AWAITING_AGENT_ID, need: `need-3m9xd` } },
                { id: `open_invites_docs`, kind: `work`, text: `Describe the resend button in the admin guide.` },
                { id: `open_invites_metric`, kind: `work`, text: `Count resends on the usage dashboard.` },
            ],
        },
    }),
    busyWorking(now, `cnv_busy_i18n`, `Translate the onboarding checklist`, 3, `Write`, `web/src/app/i18n/locales/pl.json`),
    busyCard(`cnv_busy_room`, `Rebuild the search index after the schema change`, {
        status: `idle`,
        updatedAt: now - minutes(4),
        next: { kind: `room` },
    }),
    busyWorking(now, `cnv_busy_billing`, `Reconcile the October invoices`, 64, `Bash`, `pnpm -C api test billing`),
    busyCard(`cnv_busy_changelog`, `Write the changelog for 4.2`, {
        status: `landed`,
        updatedAt: now - minutes(90),
        next: { kind: `send`, at: midnightAfter(now) + minutes(9 * 60), count: 2 },
    }),
    busyWorking(now, `cnv_busy_capability`, `Redesign capability integration testing`, 47, `Grep`, `capabilities`),
    busyWorking(now, `cnv_busy_sitemap`, `Generate the docs sitemap`, 1, `Read`, `docs/README.md`),
];

// THE SAME RECORDING'S FINISHED LANE: more one-off work than its window holds over a foot of routines, each automation's
// earlier runs behind its row's fold. The lane is held to the board's height above Usage left (cornerFit.ts), so this is
// where its cut, its scroll and a routine's fold opening at the very foot are designed and checked.
const busyDone = (now: number, slug: string, title: string, agoMinutes: number, insertions: number, deletions: number): AgentSummary =>
    busyCard(`cnv_busy_done_${slug}`, title, {
        status: `landed`,
        undoable: true,
        updatedAt: now - minutes(agoMinutes),
        seenAt: now - minutes(agoMinutes),
        costUsd: Math.round(insertions / 4) / 100,
        diff: { files: 1 + Math.round(insertions / 60), insertions, deletions },
    });

const busyRuns = (
    now: number,
    automationId: string,
    titles: readonly string[],
    everyMinutes: number,
    sinceMinutes: number,
    account = `acc_claude_demo`,
): AgentSummary[] =>
    titles.map((title, at) => {
        const updatedAt = now - minutes(sinceMinutes + at * everyMinutes);
        return busyCard(`a-${automationId}-${updatedAt.toString(36)}`, title, {
            origin: { automationId, provider: `schedule` },
            model: `claude-sonnet-5`,
            account,
            status: `landed`,
            updatedAt,
            seenAt: updatedAt,
            costUsd: 0.06,
        });
    });

export const busyFinished = (now: number): AgentSummary[] => [
    busyDone(now, `avatars`, `Serve member avatars from the CDN`, 2, 118, 40),
    // The agents it started, in its own tray above the routines.
    ...[`Resize the uploaded originals`, `Cache the avatar headers`, `Backfill the old uploads`].map(
        (title, at): AgentSummary => ({
            ...busyDone(now, `avatars_${at}`, title, 6 + at * 4, 30 + at * 11, 4),
            startedBy: `agent:cnv_busy_done_avatars`,
            // Landed in the one that started it, whose own land it went out with.
            undoable: undefined,
        }),
    ),
    // Done, and offering more: a count in its corner, and the card stays a receipt.
    {
        ...busyDone(now, `exports`, `Stream large CSV exports`, 51, 264, 73),
        leftOpen: {
            at: now - minutes(51),
            run: `run_busy_exports`,
            items: [
                { id: `open_exports_xlsx`, kind: `work`, text: `Stream the Excel export the same way.` },
                { id: `open_exports_progress`, kind: `work`, text: `Show progress while a large export runs.` },
                { id: `open_exports_old`, kind: `work`, text: `Delete the old buffered exporter once nothing calls it.` },
            ],
        },
    },
    // Its hold stopped at the account's limit and the cache went cold ten minutes later.
    {
        ...busyDone(now, `retries`, `Retry webhook deliveries with backoff`, 76, 190, 12),
        contextTokens: 184_000,
        contextWindow: 200_000,
        freshPays: `now`,
        promptCache: { at: now - minutes(76), ttlMs: minutes(60) },
        keepWarm: { since: now - minutes(76), until: now + minutes(164), refreshes: 0, ended: { at: now - minutes(26), reason: `allowance`, detail: `99%` } },
    },
    // Done on another machine, its cache cold since: its next message is trimmed there.
    {
        ...busyDone(now, `empty`, `Rewrite the empty states on Reports`, 104, 88, 61),
        runner: `omen`,
        contextTokens: 212_000,
        contextWindow: 1_000_000,
        promptCache: { at: now - minutes(104), ttlMs: minutes(60) },
    },
    busyDone(now, `timezones`, `Show invoice dates in the reader's time zone`, 131, 47, 19),
    busyDone(now, `fixtures`, `Drop the unused billing fixtures`, 160, 4, 512),
    busyDone(now, `keyboard`, `Add keyboard shortcuts to the inbox`, 204, 231, 28),
    busyDone(now, `lighthouse`, `Cut the pricing page's first paint in half`, 251, 97, 143),
    // A long history: more runs than the lane has room for, whatever gives way.
    ...busyRuns(now, `uptime-probe`, Array.from({ length: 31 }, () => `Probe the public endpoints`), 60, 61),
    ...busyRuns(now, `docs-after-land`, [`Update the docs after "Stream large CSV exports"`, `Update the docs after "Retry webhook deliveries"`], 25, 49),
    // On the other account, which Usage left under the lane then draws too: reading it after another routine makes that
    // panel taller, and the lane shorter.
    ...busyRuns(now, `triage-issues`, [`Triage 4 new issues`, `Triage 2 new issues`, `Triage 7 new issues`, `Triage 1 new issue`], 240, 118, `acc_claude_demo_2`),
    ...busyRuns(now, `stripe-status`, [`Read the Stripe incident and check our webhooks`], 60, 422),
    ...busyRuns(
        now,
        `pipeline-failed`,
        [
            `Fix the failing upload test on main`,
            `Pin the browser version the e2e job installs`,
            `Repair the release workflow's cache key`,
            `Fix a type error merged from two green branches`,
            `Restore the deploy job's missing secret name`,
            `Fix the flaky signup e2e test`,
            `Update the snapshot after the copy change`,
            `Raise the memory limit of the web build`,
            `Skip the visual job on docs-only changes`,
        ],
        190,
        1_190,
    ),
];

// Words two conversations never sent, as the composer keeps them (the busy recording's Drafts group).
export const busyDrafts = (now: number): readonly { readonly id: string; readonly text: string; readonly since: number }[] => [
    { id: `cnv_busy_draft_deploy`, text: `Our deployment environment is still connected to the old cluster; move it to the new one and`, since: now - minutes(95) },
    { id: `cnv_busy_draft_agents`, text: `Sometimes in the /agents view in some lane I have ~20 sessions running`, since: now - minutes(6) },
];

// What a quiet recording (mode.ts `demoQuiet`) takes off a card: the marks of a busy moment rather than of the work.
// A teammate's reactions, a prompt cache counting down, a command still running past its turn, a helper tray, a queued
// message, a check that failed or never ran, work its last turn left outside its branch, and the token a CI job started
// it with. The title, model, branch, diff, cost, activity and lane stay, and so does a check that passed, which is the
// one mark a finished card should carry.
export const quietCard = ({
    reactions: _reactions,
    promptCache: _promptCache,
    keepWarm: _keepWarm,
    jobs: _jobs,
    subagents: _subagents,
    queue: _queue,
    proof,
    reach: _reach,
    startedBy,
    ...card
}: AgentSummary): AgentSummary => ({
    ...card,
    ...(proof?.verification === `verified` ? { proof } : {}),
    ...(startedBy === undefined || startedBy.startsWith(`token:`) ? {} : { startedBy }),
});
