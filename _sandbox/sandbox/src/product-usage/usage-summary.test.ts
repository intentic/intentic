import {
    SandboxUsageSchema,
    USAGE_CONNECTION_KINDS,
    USAGE_HARNESSES,
    USAGE_PROVIDERS,
    USAGE_RUN_OUTCOMES,
    USAGE_RUNTIMES,
    USAGE_STARTERS,
    USAGE_TRIGGER_KINDS,
    USAGE_TURN_OUTCOMES,
} from "@intentic/api-contract/ingress";
import type { ApprovalSummary } from "@intentic/sandbox-contract/schemas/approvals";
import type { UsageTurn } from "@intentic/sandbox-contract/schemas/providers/usage";
import { automationRecord } from "../harness/route-stores.testing.js";
import { type DayRecords, summarizeDay } from "./usage-summary.js";

// The daily usage summary names only what Intentic named. Everything the workspace or its owner named here (an
// extension, a skill, an automation, an approval, a custom provider, a person, a job) appears in the records handed in,
// and none of it may appear in what is sent, by name or as a key.

const DAY = "2026-12-14";
const AT = Date.parse(`${DAY}T10:00:00Z`);
const NOW = Date.parse("2026-12-15T09:00:00Z");

// Every string the owner chose below; none may survive into the summary.
const OWNER_NAMES = [
    "acme.secret-billing",
    "intentic.my-fork",
    "GET /acme/invoices",
    "client-acme-notes",
    "Invoice ACME weekly",
    "acme-invoice-1",
    "acme-invoices",
    "Pay ACME's invoice",
    "my-ollama-box",
    "alice@acme.test",
    "token:ci-bot",
    "acme-nightly-report",
    "conv-123",
];

const turn = (fields: Partial<UsageTurn>): UsageTurn => ({
    at: AT,
    day: DAY,
    provider: "claude",
    harness: "claude-code",
    runtime: "claude-code",
    outcome: "ok",
    turns: 1,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    costUsd: 0,
    durationMs: 1_000,
    conversationId: "conv-123",
    ...fields,
});

const records = (): DayRecords => ({
    day: DAY,
    version: "1.400.0",
    tally: {
        counts: {
            "approvals.approved.action": 2,
            "approvals.rejected.post": 1,
            "approvals.filed.post": 1,
            "hookSets.approved": 1,
            "heldWakes.countdown": 3,
            "automations.runs.schedule.completed": 4,
            "automations.runs.listener.error": 1,
        },
        extensionCalls: {
            "intentic.approvals": { "GET /approvals": 5, "POST /approvals": 2 },
            "acme.secret-billing": { "GET /acme/invoices": 7 },
            // Named like Intentic's, written in the workspace: not vouched for, so only counted.
            "intentic.my-fork": { "GET /settings": 1 },
        },
    },
    turns: [
        turn({ actor: "alice@acme.test" }),
        turn({ provider: "my-ollama-box", harness: "opencode", runtime: "opencode", actor: "token:ci-bot", outcome: "error", job: "acme-nightly-report" }),
        turn({ actor: "agent:conv-123", extension: "intentic.approvals" }),
        turn({ runtime: undefined, outcome: undefined, extension: "acme.secret-billing" }),
    ],
    skillLoads: new Map([
        ["approvals", 2],
        ["webq", 1],
        ["client-acme-notes", 4],
    ]),
    approvals: [
        { id: "acme-invoice-1", kind: "action", summary: "Pay ACME's invoice", instructions: "Pay ACME's invoice", status: "proposed", createdAt: AT } satisfies ApprovalSummary,
        { id: "post-1", kind: "post", platform: "x", content: "Pay ACME's invoice", status: "done", createdAt: AT - 86_400_000, finishedAt: AT } satisfies ApprovalSummary,
    ],
    automations: [
        automationRecord("acme-invoices", { trigger: { kind: "schedule", cron: "0 3 * * 1" }, prompt: "Invoice ACME weekly" }),
        automationRecord("acme-chat", { trigger: { kind: "schedule", cron: "0 4 * * 1" }, prompt: "Invoice ACME weekly", enabled: false }),
    ],
    capabilities: [{ kind: "ssh" }, { kind: "browser" }, { kind: "browser" }],
    extensions: [
        { identity: "intentic.approvals", enabled: true },
        { identity: "intentic.automations", enabled: true },
        { identity: "acme.secret-billing", enabled: true },
        { identity: "intentic.my-fork", enabled: true },
    ],
    firstParty: { extensions: new Set(["intentic.approvals", "intentic.automations"]), skills: new Set(["approvals", "webq", "intentic"]) },
    now: NOW,
});

test("a day's summary names only what Intentic named, and counts the rest", () => {
    const summary = summarizeDay(records());
    if (summary === undefined) {
        throw new Error("a day with turns in it was summarized as nothing");
    }
    expect(SandboxUsageSchema.parse(summary)).toEqual(summary);
    const text = JSON.stringify(summary);
    for (const name of OWNER_NAMES) {
        expect(text, name).not.toContain(name);
    }
    // Neither as a value nor as a key, at any depth: the text holds both.
    expect(text.toLowerCase()).not.toContain("acme");

    // The closed sets, and nothing else, as keys of the counts keyed by them.
    const closed = (keys: readonly string[], set: readonly string[]) => expect(keys.filter((key) => !set.includes(key))).toEqual([]);
    closed(Object.keys(summary.turns.runtime), USAGE_RUNTIMES);
    closed(Object.keys(summary.turns.harness), USAGE_HARNESSES);
    closed(Object.keys(summary.turns.provider), USAGE_PROVIDERS);
    closed(Object.keys(summary.turns.outcome), USAGE_TURN_OUTCOMES);
    closed(Object.keys(summary.turns.startedBy), USAGE_STARTERS);
    closed(Object.keys(summary.automations.runs), USAGE_TRIGGER_KINDS);
    closed(Object.values(summary.automations.runs).flatMap((runs) => Object.keys(runs)), USAGE_RUN_OUTCOMES);
    closed(Object.keys(summary.automations.enabled), USAGE_TRIGGER_KINDS);
    closed(Object.keys(summary.connections), USAGE_CONNECTION_KINDS);
    closed(Object.keys(summary.extensions.calls), ["intentic.approvals"]);
    closed(Object.keys(summary.skills.loads), ["approvals", "webq"]);
});

test("a day's summary counts what happened", () => {
    expect(summarizeDay(records())).toEqual({
        day: DAY,
        version: "1.400.0",
        turns: {
            runtime: { "claude-code": 2, opencode: 1, other: 1 },
            harness: { "claude-code": 3, opencode: 1 },
            provider: { claude: 3, other: 1 },
            outcome: { ok: 2, error: 1, unknown: 1 },
            startedBy: { person: 1, program: 1, agent: 1, sandbox: 1 },
            extension: { "intentic.approvals": 1 },
            otherExtension: 1,
        },
        extensions: {
            calls: { "intentic.approvals": { "GET /approvals": 5, "POST /approvals": 2 } },
            otherCalls: 8,
            enabled: ["intentic.approvals", "intentic.automations"],
            otherEnabled: 2,
        },
        skills: { loads: { approvals: 2, webq: 1 }, otherLoads: 4 },
        automations: { runs: { schedule: { completed: 4 }, listener: { error: 1 } }, enabled: { schedule: 1 } },
        approvals: {
            filed: { post: 1, action: 1 },
            approved: { post: 0, action: 2 },
            rejected: { post: 1, action: 0 },
            done: { post: 1, action: 0 },
            failed: { post: 0, action: 0 },
            waiting: { post: 0, action: 1 },
        },
        hookSets: { approved: 1, dismissed: 0 },
        heldWakes: { approved: 0, rejected: 0, countdown: 3 },
        connections: { ssh: 1, browser: 2 },
    });
});

test("a day on which nothing was done sends nothing, whatever stands configured", () => {
    const quiet: DayRecords = { ...records(), tally: { counts: {}, extensionCalls: {} }, turns: [], skillLoads: new Map(), approvals: [] };
    expect(summarizeDay(quiet)).toBeUndefined();
});
