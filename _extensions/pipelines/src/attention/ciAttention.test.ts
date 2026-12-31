import type { ViewBadge } from "@intentic/extension-api";
import { extensionIdOf } from "@intentic/extension-manifest";
import { registerExtensionMessages } from "@intentic/extension-ui/i18n";
import { ciFixConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { AgentSummary } from "@intentic/sandbox-contract/schemas/agents";
import type { CiMainFailure, PipelineRun } from "@intentic/sandbox-contract/schemas/ci";
import { messages } from "../i18n";
import { manifest } from "../manifest";
import { agentCard, pipelineRun } from "../testing";
import { attentionBadge } from "./ciAttention";

// The move's words are the extension's own catalog, which the host mounts before anything reads it.
await registerExtensionMessages(extensionIdOf(manifest), messages);

// THE TILE: what CI owes the reader is the count, and what needs nobody (a fix working, CI running) rides the running mark
// beside it rather than turning the tile red.
type Feed = Parameters<typeof attentionBadge>[0];
const feed = (runs: PipelineRun[], agents: readonly AgentSummary[] = [], over: Partial<Feed["ci"]> = {}): Feed => ({
    ci: { repos: [], runs, ...over },
    agents,
});

const failed = pipelineRun({ runId: 1 });
const other = pipelineRun({ runId: 3, branch: "feature" });
const release = pipelineRun({ runId: 1, branch: "v1.413.0", workflow: "webstore publish" });
const fixing = (run: PipelineRun, status: AgentSummary["status"]) => agentCard(ciFixConversationId(run.repo, run.runId), { status });
const step = (conversationId: string) => ({ ownerSteps: [{ conversationId, step: "Rotate the deploy key.", at: 1 }] });
const owed = (tone: ViewBadge["tone"], tooltip: string): ViewBadge => ({ count: 1, tone, tooltip });

// A failing main line is read through the backend's failure: its fix agent owns it until main passes (2026-12-04), so
// between its turns nothing is owed unless a person stopped it.
const FIXER = "ci-fix-web-1";
const main = (over: Partial<CiMainFailure>) => ({
    failures: [
        { repo: "web", branch: "main", since: 0, runId: 1, jobs: ["unit"], fixer: FIXER, decision: { kind: "fix-up" as const, at: 0 }, ...over },
    ],
});

it.each<[string, Feed, ViewBadge | undefined]>([
    ["nothing broken or moving", feed([pipelineRun({ runId: 1, status: "success" })]), undefined],
    [
        "queued work apart from running",
        feed([pipelineRun({ runId: 1, status: "running" }), pipelineRun({ runId: 2, status: "queued" })]),
        { running: "1 running, 1 queued" },
    ],
    ["a failure nobody is on", feed([failed]), owed("danger", "web main · failed, nobody is on it")],
    [
        "a failure beside a run going",
        feed([failed, pipelineRun({ runId: 2, status: "running" })]),
        { ...owed("danger", "web main · failed, nobody is on it"), running: "1 running" },
    ],
    ["a failure a fix agent works", feed([failed], [fixing(failed, "running")]), { running: "1 being fixed" }],
    ["a landed fix", feed([failed], [fixing(failed, "landed")]), owed("info", "web main · fix applied: commit and push it")],
    ["a release's landed fix", feed([release], [fixing(release, "landed")]), owed("info", "web v1.413.0 · fix applied: release again to check it")],
    // 2026-11-12: the rail said "1 failed" over a tag whose fix was a field in a store's dashboard, and offered a third agent.
    [
        "a release's step outside the repository",
        feed([release], [fixing(release, "landed")], step(fixing(release, "landed").id)),
        owed("warning", "web v1.413.0 · needs a step outside the repository"),
    ],
    ["several", feed([failed, other], [fixing(other, "landed")]), { count: 2, tone: "danger", tooltip: "2 CI failures need you" }],
    ["main's agent retrying by itself", feed([failed], [agentCard(FIXER, { status: "error" })], main({ retryAt: 10 })), { running: "1 being fixed" }],
    [
        "main's agent after its own push",
        feed([failed], [agentCard(FIXER, { status: "idle" })], main({ pushed: { sha: "9f8e7d6c5b4a", at: 5 } })),
        { running: "1 being fixed" },
    ],
    [
        "main's agent a person stopped",
        feed([failed], [agentCard(FIXER, { status: "stopped" })], main({ decision: { kind: "spent", reason: "stopped", at: 0 } })),
        owed("danger", "web main · the fix agent stopped without a fix"),
    ],
    [
        "main's agent's step outside the repository",
        feed([failed], [agentCard(FIXER, { status: "idle" })], { ...main({}), ...step(FIXER) }),
        owed("warning", "web main · needs a step outside the repository"),
    ],
])("the tile over %s", (_, given, expected) => {
    expect(attentionBadge(given)).toEqual(expected);
});

it("counts only the open project's repositories, as the board shows them", () => {
    expect(attentionBadge(feed([failed]), (repo) => repo !== "web")).toBeUndefined();
});

// 2026-12-15: two registry pull requests, squash-merged while their last check failed, left their branches failing with
// nobody on them, and the tile said "2 CI failures need you" for a week over nothing to do.
it("stops counting a branch nothing has run on for a week, unless a fix agent's work on it still waits", () => {
    const day = 24 * 60 * 60_000;
    const now = 30 * day;
    const old = pipelineRun({ runId: 1, createdAt: now - 8 * day });
    const count = (...args: Parameters<typeof feed>) => attentionBadge(feed(...args), undefined, now)?.count;
    expect(count([old])).toBeUndefined();
    expect(count([{ ...old, createdAt: now - 6 * day }])).toBe(1);
    // Quiet is measured by the branch's newest run of any kind, not by its failure.
    expect(count([old, pipelineRun({ runId: 2, status: "canceled", createdAt: now - day })])).toBe(1);
    expect(count([old], [fixing(old, "landed")])).toBe(1);
});
