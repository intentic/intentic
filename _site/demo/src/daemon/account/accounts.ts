import type { LoginStart, Model, OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import type { ProviderRefusals, TranslatorAccounts } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import {
    allowanceGroups,
    GOOGLE_GEMINI_GROUP,
    GOOGLE_THIRD_PARTY_GROUP,
    type GroupSpec,
    PLAN_GROUP,
} from "@intentic/sandbox-contract/models/allowances";
import { homeRecording, seatsOff } from "../../mode";
import { STARTED_AT } from "../board/roster";
import { SEAT_OFF } from "./seatOff";

// The connected accounts and model catalogs the Agent tab reads: two Claude subscriptions, the translator's rows in
// every state it can show, and one catalog per provider the picker lists.

const HOUR_S = 3_600;
const DAY_S = 86_400;
const PLAN: GroupSpec = { id: PLAN_GROUP, gates: `all` };
const THIRD_PARTY: GroupSpec = { id: GOOGLE_THIRD_PARTY_GROUP, label: `Claude and GPT models`, gates: { models: [`claude`, `gpt`] } };
const GEMINI_GROUP: GroupSpec = { id: GOOGLE_GEMINI_GROUP, label: `Gemini models`, gates: { models: [`gemini`] } };

// Every Claude account turned off by its organization under `?seats=off` (mode.ts seatsOff), and when it was done.
const seatOff = (account: OauthAccount): OauthAccount => (seatsOff ? { ...account, seatRefusal: SEAT_OFF } : account);
const SEAT_OFF_AGO_MS = 52 * 60_000;

// Built on first read rather than at load: they read the roster's clock, and the roster's own imports reach this module
// (through platform.ts's catalogs) before that clock is set.
export const demoClaudeAccount = (): OauthAccount => seatOff({
    id: `acc_claude_demo`,
    label: `Claude Max`,
    email: `ada@acme.dev`,
    organization: `Acme`,
    connectedAt: STARTED_AT - 30 * 24 * 3_600_000,
    // Who on this sandbox signed it in: the demo's own reader, so the Models page says "Connected by you".
    connectedBy: `ada@acme.dev`,
    // A plan's pools as the tree the Usage tab and chat rail draw: the session and the Opus slice inside the week.
    usage: {
        measuredAt: STARTED_AT - 4 * 60_000,
        groups: allowanceGroups([
            { group: PLAN, periodSeconds: 7 * DAY_S, utilization: 29, resetsAt: Math.round(STARTED_AT / 1000) + 3 * DAY_S },
            { group: PLAN, periodSeconds: 5 * HOUR_S, utilization: 50, resetsAt: Math.round(STARTED_AT / 1000) + 2 * HOUR_S },
            {
                group: PLAN,
                periodSeconds: 7 * DAY_S,
                gates: { models: [`Opus`] },
                label: `Opus`,
                utilization: 64,
                resetsAt: Math.round(STARTED_AT / 1000) + 3 * DAY_S,
                runsOutAt: Math.round(STARTED_AT / 1000) + 30 * HOUR_S,
            },
        ]),
    },
});

export const demoClaudeAccountSecond = (): OauthAccount => seatOff({
    id: `acc_claude_demo_2`,
    label: `Claude Pro`,
    email: `work@acme.dev`,
    organization: `Acme`,
    connectedAt: STARTED_AT - 12 * 24 * 3_600_000,
    // Signed in by a colleague, so a reader with AI accounts of their own (`?manages=ownAccounts`) sees it but cannot change it.
    connectedBy: `jo@acme.dev`,
    // A spent week with a fresh session inside it: the rail and the hover card leave the session out, the Usage tab shows it waiting on the week.
    usage: {
        measuredAt: STARTED_AT - 4 * 60_000,
        groups: allowanceGroups([
            { group: PLAN, periodSeconds: 7 * DAY_S, utilization: 100, resetsAt: Math.round(STARTED_AT / 1000) + 26 * HOUR_S },
            { group: PLAN, periodSeconds: 5 * HOUR_S, utilization: 8, resetsAt: Math.round(STARTED_AT / 1000) + 4 * HOUR_S },
        ]),
    },
});

// A Cursor key: a model account that is a key that does not rotate, so the connections hub can keep it on the owner's
// computer for their other sandboxes (hub.handler.ts). Cursor publishes no plan meter, so it carries no usage.
export const demoCursorAccount = (): OauthAccount => ({
    id: `cur_demo`,
    label: `Cursor Pro`,
    email: `ada@acme.dev`,
    connectedAt: STARTED_AT - 6 * 24 * 3_600_000,
    connectedBy: `ada@acme.dev`,
});

export const demoTranslatorAccounts = (): TranslatorAccounts => ({
    codex: [
        {
            name: `chatgpt-ada`,
            label: `ada@acme.dev`,
            usage: homeRecording ? {
                measuredAt: STARTED_AT - 4 * 60_000,
                groups: allowanceGroups([
                    { group: PLAN, periodSeconds: 7 * DAY_S, utilization: 18, resetsAt: Math.round(STARTED_AT / 1000) + 4 * DAY_S },
                    { group: PLAN, periodSeconds: 5 * HOUR_S, utilization: 24, resetsAt: Math.round(STARTED_AT / 1000) + 3 * HOUR_S },
                ]),
            } : undefined,
            models: CODEX_MODELS.map((model) => model.id),
        },
        // A ChatGPT Free sign-in with its whole month left, whose plan runs GPT-5.2 but not GPT-5.2 Codex: under Codex the
        // picker sets it apart as not on plan, under GPT-5.2 it is one more account the turns spread over.
        ...(homeRecording ? [] : [{
            name: `chatgpt-ada-free`,
            label: `ada.personal@example.com`,
            usage: {
                measuredAt: STARTED_AT - 4 * 60_000,
                groups: allowanceGroups([{ group: PLAN, periodSeconds: 30 * DAY_S, utilization: 0, resetsAt: Math.round(STARTED_AT / 1000) + 30 * DAY_S }]),
            },
            models: [`gpt-5.2`],
        }]),
    ],
    grok: [],
    kimi: [],
    // One of every state a Google row can be in, so the Agent tab shows what each says: serving, waiting on its owner
    // to verify it, its allowance spent, and benched by the proxy until an instant.
    gemini: homeRecording ? [] : [
        {
            name: `antigravity-ada.json`,
            label: `ada@acme.dev`,
            usage: {
                measuredAt: STARTED_AT - 6 * 60_000,
                groups: allowanceGroups([
                    { group: THIRD_PARTY, periodSeconds: 7 * DAY_S, utilization: 29, resetsAt: Math.round(STARTED_AT / 1000) + 3 * DAY_S },
                    { group: THIRD_PARTY, periodSeconds: 5 * HOUR_S, utilization: 36, resetsAt: Math.round(STARTED_AT / 1000) + 2 * HOUR_S },
                    { group: GEMINI_GROUP, periodSeconds: 7 * DAY_S, utilization: 58, resetsAt: Math.round(STARTED_AT / 1000) + 5 * DAY_S },
                    { group: GEMINI_GROUP, periodSeconds: 5 * HOUR_S, utilization: 3, resetsAt: Math.round(STARTED_AT / 1000) + 88 * 60 },
                ]),
            },
        },
        {
            name: `antigravity-lin.json`,
            label: `lin@acme.dev`,
            cooling: { reason: `Verify your account to continue.`, verify: `https://accounts.google.com/signin/continue` },
        },
        {
            name: `antigravity-grace.json`,
            label: `grace@acme.dev`,
        },
        {
            name: `antigravity-alan.json`,
            label: `alan@acme.dev`,
            cooling: { until: Math.round(STARTED_AT / 1000) + 40 * 60, reason: `Resource has been exhausted.` },
        },
    ],
});

const CLAUDE_MODELS: Model[] = [
    { id: `claude-opus-5`, label: `Claude Opus 5`, efforts: [`low`, `medium`, `high`, `max`], badges: [`reasoning`] },
    { id: `claude-sonnet-5`, label: `Claude Sonnet 5`, efforts: [`low`, `medium`, `high`] },
    { id: `claude-haiku-4-5-20251001`, label: `Claude Haiku 4.5`, badges: [`fast`] },
];

// GPT-5.2 is the one model refused on every credential for a while (demoRefusals below), so the picker shows it waiting.
const CODEX_MODELS: Model[] = [
    { id: `gpt-5.2-codex`, label: `GPT-5.2 Codex`, efforts: [`low`, `medium`, `high`], badges: [`reasoning`] },
    { id: `gpt-5.2`, label: `GPT-5.2`, efforts: [`low`, `medium`, `high`] },
];

// Google's routed lane serves other makers' models, so its catalog is mixed rather than Gemini-only.
const GEMINI_MODELS: Model[] = [
    { id: `claude-opus-4-6`, label: `Claude Opus 4.6 (Thinking)`, efforts: [`low`, `medium`, `high`], badges: [`reasoning`] },
    { id: `gemini-3-1-pro`, label: `Gemini 3.1 Pro`, efforts: [`low`, `medium`, `high`], badges: [`reasoning`] },
    { id: `gemini-3-5-flash`, label: `Gemini 3.5 Flash`, efforts: [`low`, `medium`, `high`], badges: [`fast`] },
    { id: `gpt-oss-120b`, label: `GPT-OSS 120B`, efforts: [`low`, `medium`, `high`] },
];

// Claude and Codex are connected; Google is listed while still locked, which is what a new user meets first
// and the only state where the picker's whole locked band is on screen.
export const DEMO_CATALOGS: Readonly<Record<string, { models: Model[]; default: string }>> = {
    claude: { models: CLAUDE_MODELS, default: `claude-sonnet-5` },
    codex: { models: CODEX_MODELS, default: `gpt-5.2-codex` },
    gemini: { models: GEMINI_MODELS, default: `gemini-3-1-pro` },
};

// What the providers have refused, as the daemon's ledger holds it (agent.refusals): the verdict on every account and
// model is the editor's to judge from these beside each account's usage. A spent week on one Google account, and one
// Codex model refused on every credential until a little after load.
export const demoRefusals = (): ProviderRefusals => ({
    refusals: homeRecording ? {} : {
        gemini: [
            {
                at: STARTED_AT - 20 * 60_000,
                kind: `limit`,
                message: `Resource has been exhausted (e.g. check quota).`,
                account: `antigravity-grace.json`,
                resetsAt: Math.round(STARTED_AT / 1000) + 3 * 24 * 3600,
            },
        ],
        // The organization's refusal on file under `?seats=off`, which dates the account rows' "Off" line.
        claude: seatsOff
            ? [`acc_claude_demo`, `acc_claude_demo_2`].map((account) => ({ at: STARTED_AT - SEAT_OFF_AGO_MS, kind: `entitlement` as const, message: SEAT_OFF, account }))
            : [],
        codex: [
            {
                at: Date.now() - 5 * 60_000,
                kind: `limit`,
                message: `You've hit your usage limit for this model.`,
                model: `gpt-5.2`,
                resetsAt: Math.floor(Date.now() / 1000) + 45 * 60,
            },
        ],
    },
    switchOffs: {},
});

// A provider-account sign-in, started: the shape each provider would really take, so the connect panel can be seen in each.
// Devin's is a redirect two of the owner's machines watch, Claude's a paste-back, every other one a device code. None lands.
export const demoSignInStart = (provider: string, variant: string | undefined, state: string): LoginStart => ({
    url: `https://example.com/demo-sign-in?provider=${provider}`,
    code: provider === `devin` || provider === `claude` ? `` : `DEMO-4821`,
    state: provider === `devin` ? state : ``,
    flow: provider === `devin` ? `redirect` : provider === `claude` ? `paste` : `device`,
    variant: variant ?? ``,
    handshake: `demo-handshake-${provider}`,
    expiresAt: Date.now() + 15 * 60 * 1000,
    catchers:
        provider === `devin`
            ? [
                  { kind: `device`, label: `omen` },
                  { kind: `device`, label: `rog` },
              ]
            : [],
});
