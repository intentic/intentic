import { WORKSPACE_ROOT } from "@intentic/constants";
import type { LandedMessageDraft } from "@intentic/sandbox-contract/schemas/agents";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { AgentDomainRefusedError, assertAgentExecutionContext, createAgentExecutionService, type AgentExecutionService } from "../../../workload/agent-execution.js";
import { rootExecutionService } from "../../../workload/agent-execution.testing.js";

const ask = jest.fn<() => Promise<{ value: { subject: string; note: string; breaking: string } }>>();
// Whether a model is set for commit messages; checked before the report opens, not caught by the walk.
const modelSet = jest.fn<() => boolean>(() => true);
jest.doMock("../../../git/changes/contract-shrink.js", () => ({ claimedContractShrink: async () => [], contractShrinkBetween: async () => [] }));
const { describeLanding } = await import("./landed-subject.js");
const { messageAnswer } = await import("./landing-message.js");

// Order the user is told in while a landing's sentence writes: the report may only end once there's something to show;
// ending it first would show 'ready' over an empty box.

// Events announced, in order.
const steps: string[] = [];
const reports: LandedMessageDraft[] = [];
// What the daemon's log was warned of.
const warned: string[] = [];
// How each drafting ended as the daemon announced it, and which step it followed.
const described: string[] = [];

// Reduces the report's edges to words: opened (no outcome yet), and each outcome as it lands.
const noteDraft = (draft: LandedMessageDraft | undefined): void => {
    if (draft === undefined) {
        steps.push(`withdrawn`);
        return;
    }
    reports.push(draft);
    if (draft.outcome !== undefined) {
        steps.push(`ended ${draft.outcome}`);
        return;
    }
    if (steps.length === 0) {
        steps.push(`opened`);
    }
};

const servicesWith = (said?: string, execution: AgentExecutionService = rootExecutionService(), origins: Record<string, string[]> = { "a.ts": ["c1"] }): Services =>
    unstubbed<Services>("services", {
        agentExecution: execution,
        turnEngine: unstubbed<Services["turnEngine"]>("turnEngine", {
            askRoleModel: async (_services, context) => {
                assertAgentExecutionContext(context);
                // SAFETY: the only ask here is the commit-message one, whose answer `ask` fakes.
                return ask() as never;
            },
            roleModelIsSet: async () => modelSet(),
        }),
        workspace: unstubbed<Services["workspace"]>("workspace", { root: WORKSPACE_ROOT }),
        agents: unstubbed<Services["agents"]>("agents", {
            entry: () => isolatedAgent([{ repo: "root", base: "a".repeat(40) }]),
            setLandedMessageDraft: (_id, draft) => noteDraft(draft),
            setLandedSubject: async (_id, draft) =>
                void steps.push(`wrote ${draft.subject}${draft.testNote === undefined ? `` : ` | ${draft.testNote}`}`),
        }),
        transcripts: unstubbed<Services["transcripts"]>("transcripts", {
            lastSaid: async () => said,
        }),
        agentWorktrees: unstubbed<Services["agentWorktrees"]>("agentWorktrees", { mainDir: () => WORKSPACE_ROOT }),
        agentOrigins: unstubbed<Services["agentOrigins"]>("agentOrigins", { forRepo: async () => origins }),
        git: unstubbed<Services["git"]>("git", {
            collectRepoDiff: async () => ({ repo: "root", subjects: [], summary: "a.ts | 2 +-", blocks: [] }),
        }),
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", { get: async () => ({ changelogRepos: [] }) as never }),
        // How each drafting ended, as a commit queued on its message hears it (git/ops/queued-commits.ts).
        events: unstubbed<Services["events"]>("events", {
            // SAFETY: the only event a drafting publishes is `landing.described`, whose payload carries `outcome`.
            publish: ((_event: string, payload: { readonly outcome: string }) => void described.push(`${payload.outcome}, after ${steps.at(-1) ?? `nothing`}`)) as never,
        }),
        perf: unstubbed<Services["perf"]>("perf", { track: async (_op, _fields, run) => run() }),
        logger: unstubbed<Services["logger"]>("logger", { debug: () => undefined, warn: ((_fields: unknown, message: string) => void warned.push(message)) as never }),
    });

beforeEach(() => {
    ask.mockReset();
    modelSet.mockReturnValue(true);
    steps.length = 0;
    reports.length = 0;
    warned.length = 0;
    described.length = 0;
});

// No message is coming where no model is set for the job or nothing is left to claim, and no helper is started for it;
// a commit queued on one hears that, or it would wait for good. An unset job opens no report either: it must stay
// silent, not open a chip that then ends failed.
test("no model set, or a claim already absorbed, asks nothing and lets a queued commit go", async () => {
    const service = rootExecutionService();
    const admit = jest.spyOn(service, "admit");
    modelSet.mockReturnValue(false);
    await describeLanding(servicesWith(undefined, service), "c1");
    expect(steps).toEqual([]);
    modelSet.mockReturnValue(true);
    await describeLanding(servicesWith(undefined, service, {}), "c1");
    expect(steps).toEqual(["opened", "withdrawn"]);
    expect(described).toEqual(["withdrawn, after nothing", "withdrawn, after withdrawn"]);
    expect(admit).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
});

test("opens the report at the land, writes the sentence with the conversation's Test-Note, and only then says the draft ended", async () => {
    ask.mockResolvedValue({ value: { subject: "fix: cascading markers", note: "", breaking: "" } });
    await describeLanding(servicesWith("Kept the looser assertion.\nTest-Note: rows became a table"), "c1");
    expect(steps).toEqual([`opened`, `wrote fix: cascading markers | rows became a table`, `ended written`]);
    // A commit queued on this message reads it off the card, so it hears only once the card holds it.
    expect(described).toEqual([`written, after ended written`]);
});

test("a model that fails ends the report as failed, naming why, with nothing written", async () => {
    ask.mockRejectedValue(new Error("gemini-3-flash: usage limit"));
    await expect(describeLanding(servicesWith(), "c1")).rejects.toThrow("usage limit");
    expect(steps).toEqual([`opened`, `ended failed`]);
    expect(reports.at(-1)).toMatchObject({ reason: expect.stringContaining("usage limit"), finishedAt: expect.any(Number) });
    expect(described).toEqual([`failed, after ended failed`]);
});

// The draft's failure the owner was shown for weeks while the log held it only at debug: git dying while the change
// was read (@intentic/base/git runner.ts). Now it is a warning, and the report still ends.
test("a change that cannot be read ends the report as failed, asks no model, and is warned of", async () => {
    const services = servicesWith();
    const crash = Object.assign(new Error("Command failed: git diff --name-only HEAD -- :(attr:merge=derived)"), { stderr: "double free or corruption (!prev)\n" });
    (services.agentOrigins.forRepo as unknown) = async (): Promise<never> => {
        throw crash;
    };

    await expect(describeLanding(services, "c1")).rejects.toBe(crash);

    expect(steps).toEqual([`opened`, `ended failed`]);
    expect(ask).not.toHaveBeenCalled();
    expect(warned).toEqual([`landed subject: the draft failed before any model was asked`]);
});

test("an unplaced unprivileged landing refuses and never asks a root model", async () => {
    const service = createAgentExecutionService(async () => ({ agentDomain: "unprivileged" as const }), () => undefined);
    await expect(describeLanding(servicesWith(undefined, service), "c1")).rejects.toBeInstanceOf(AgentDomainRefusedError);
    expect(steps).toEqual(["opened", "ended failed"]);
    expect(ask).not.toHaveBeenCalled();
    // Its caller logs a refusal (version-landed.ts), so this does not say it twice.
    expect(warned).toEqual([]);
});

// What a model's reply is judged by before it may head a commit: refused here, the ask moves to the next model.
const COPIED = "feat(sandbox): add job-fates resolveTurnJobs and stopJob for handed background jobs";
const NARRATED = "narrated its own work instead of writing a commit subject";
test.each([
    // A real subject of a commit in this workspace.
    ["Reviewing key changes in the truncated diff to craft an accurate commit message.", NARRATED],
    ["Now drafting a subject from what changed", NARRATED],
    ["feat(web): summarize the diff above as a commit message", NARRATED],
    [COPIED, "copied a recent commit's subject instead of describing this change"],
    ["feat(sandbox): add landCheck on Services", undefined],
    ["fix: stop rereading the diff cache", undefined],
    ["Update the changelog", undefined],
])("the drafted subject %j is judged %j", (reply, verdict) => {
    const answer = messageAnswer(false, [COPIED]);
    expect(answer.unusable(answer.read(reply))).toBe(verdict);
});
