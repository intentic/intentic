import { WORKSPACE_ROOT } from "@intentic/constants";
import type { LandedMessageDraft } from "@intentic/sandbox-contract/schemas/agents";
import { unstubbed } from "@intentic/testing";
import type { Services } from "../../../composition.js";
import { isolatedAgent } from "../../registry/agents-store.testing.js";
import { AgentDomainRefusedError, assertAgentExecutionContext, createAgentExecutionService, type AgentExecutionContext, type AgentExecutionService } from "../../../workload/agent-execution.js";
import { rootExecutionService } from "../../../workload/agent-execution.testing.js";

const ask = jest.fn<() => Promise<{ value: { subject: string; note: string; breaking: string } }>>();
// Whether a model is set for commit messages; checked before the report opens, not caught by the walk.
const modelSet = jest.fn<() => boolean>(() => true);
const executions: AgentExecutionContext[] = [];
jest.doMock("../../../git/changes/contract-shrink.js", () => ({ claimedContractShrink: async () => [], contractShrinkBetween: async () => [] }));
const { describeLanding } = await import("./landed-subject.js");
const { messageAnswer } = await import("./landing-message.js");

// Order the user is told in while a landing's sentence writes: the report may only end once there's something to show;
// ending it first would show 'ready' over an empty box.

// Events announced, in order.
const steps: string[] = [];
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
                executions.push(context);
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
    executions.length = 0;
    modelSet.mockReturnValue(true);
    steps.length = 0;
    warned.length = 0;
    described.length = 0;
});

// Checked before the report opens: an owner-disabled job must stay silent, not open a chip that then ends failed.
test("writes nothing and opens no report when no model is set for commit messages", async () => {
    modelSet.mockReturnValue(false);

    await describeLanding(servicesWith(), "c1");

    expect(steps).toEqual([]);
    expect(ask).not.toHaveBeenCalled();
    // Said all the same: a commit queued on this message would wait on it for good.
    expect(described).toEqual(["withdrawn, after nothing"]);
});

test("opens the report at the land, writes the sentence, and only then says the draft ended", async () => {
    ask.mockResolvedValue({ value: { subject: "fix: cascading markers", note: "", breaking: "" } });
    await describeLanding(servicesWith(), "c1");
    expect(steps).toEqual([`opened`, `wrote fix: cascading markers`, `ended written`]);
    // A commit queued on this message reads it off the card, so it hears only once the card holds it.
    expect(described).toEqual([`written, after ended written`]);
});

test("the Test-Note the conversation ended its last word on rides with the drafted message", async () => {
    ask.mockResolvedValue({ value: { subject: "refactor: rows", note: "", breaking: "" } });
    await describeLanding(servicesWith("Kept the looser assertion.\nTest-Note: rows became a table"), "c1");
    expect(steps).toEqual([`opened`, `wrote refactor: rows | rows became a table`, `ended written`]);
});

// Every road out of the model call ends the report, `failed` with nothing written; only the job being unset opens no
// report at all (above).
test.each([
    ["every account the job named being gone", "every model set for this job names an account this sandbox no longer has"],
    ["a rung that wrote a tool call", "gemini-3.5-flash: wrote a tool call instead of a commit subject"],
])("%s ends the report as failed, with nothing written", async (_case, message) => {
    ask.mockRejectedValue(new Error(message));
    await expect(describeLanding(servicesWith(), "c1")).rejects.toThrow(message);
    expect(steps).toEqual([`opened`, `ended failed`]);
    expect(described).toEqual([`failed, after ended failed`]);
});

test("the failed report names its reason", async () => {
    const reports: (LandedMessageDraft | undefined)[] = [];
    const services = servicesWith();
    (services.agents.setLandedMessageDraft as unknown) = (_id: string, draft: LandedMessageDraft | undefined): void => void reports.push(draft);
    ask.mockRejectedValue(new Error("gemini-3-flash: usage limit; gpt-5.6: usage limit"));

    await expect(describeLanding(services, "c1")).rejects.toThrow();

    expect(reports.at(-1)?.outcome).toBe(`failed`);
    expect(reports.at(-1)?.reason).toContain(`usage limit`);
    expect(reports.at(-1)?.finishedAt).toEqual(expect.any(Number));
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

test.each([false, true])("owns and releases independent landing execution when the model fails=%s", async (fails) => {
    const service = rootExecutionService();
    const admit = jest.spyOn(service, "admit");
    const close = jest.spyOn(service, "close");
    const acquire = jest.spyOn(service, "acquire");
    const failure = new Error("landing model unavailable");
    if (fails) { ask.mockRejectedValue(failure); }
    else { ask.mockResolvedValue({ value: { subject: "fix: rows", note: "", breaking: "" } }); }

    const describing = describeLanding(servicesWith(undefined, service), "c1");
    if (fails) { await expect(describing).rejects.toBe(failure); }
    else { await describing; }

    expect(executions).toHaveLength(1);
    expect(executions[0]?.cwd).toBe("/work");
    expect(() => assertAgentExecutionContext(executions[0]!)).toThrow(AgentDomainRefusedError);
    const admission = acquire.mock.calls[0]![0];
    expect(admit).toHaveBeenCalledTimes(1);
    expect(acquire).toHaveBeenCalledWith(admission, { localCwd: "/work" });
    expect(close).toHaveBeenCalledWith(admission);
    expect(() => service.acquire(admission, { localCwd: "/work" })).toThrow(AgentDomainRefusedError);
});

test("an unplaced unprivileged landing refuses and never asks a root model", async () => {
    const readProtectedPolicy = async () => ({ agentDomain: "unprivileged" as const });
    const service = createAgentExecutionService(readProtectedPolicy, () => undefined);
    const close = jest.spyOn(service, "close");
    await expect(describeLanding(servicesWith(undefined, service), "c1")).rejects.toBeInstanceOf(AgentDomainRefusedError);
    expect(steps).toEqual(["opened", "ended failed"]);
    expect(ask).not.toHaveBeenCalled();
    // Its caller logs a refusal (version-landed.ts), so this does not say it twice.
    expect(warned).toEqual([]);
    expect(close).toHaveBeenCalledTimes(1);
});

test("landing domain refusal is not replaced by the draft failure report", async () => {
    const refusal = new AgentDomainRefusedError("landing context was released");
    ask.mockRejectedValue(refusal);
    await expect(describeLanding(servicesWith(), "c1")).rejects.toBe(refusal);
    expect(steps).toEqual(["opened", "ended failed"]);
    expect(() => assertAgentExecutionContext(executions[0]!)).toThrow(AgentDomainRefusedError);
});

test("an unset landing role or an absorbed claim never admits an independent helper", async () => {
    const service = rootExecutionService();
    const admit = jest.spyOn(service, "admit");
    const services = servicesWith(undefined, service);
    modelSet.mockReturnValue(false);
    await describeLanding(services, "c1");
    expect(steps).toEqual([]);
    modelSet.mockReturnValue(true);
    await describeLanding(servicesWith(undefined, service, {}), "c1");
    expect(steps).toEqual(["opened", "withdrawn"]);
    // No message is coming either way, no model being set or nothing being claimed: a commit queued on one lets go.
    expect(described).toEqual(["withdrawn, after nothing", "withdrawn, after withdrawn"]);
    expect(admit).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
});

// What a model's reply is judged by before it may head a commit: refused here, the ask moves to the next model.
describe("a drafted subject", () => {
    const judged = (reply: string, recent: readonly string[] = []): string | undefined => {
        const answer = messageAnswer(false, recent);
        return answer.unusable(answer.read(reply));
    };

    // Both were real subjects of commits in this workspace.
    test.each([
        "Reviewing key changes in the truncated diff to craft an accurate commit message.",
        "Reviewing key diffs to identify the unifying change theme.",
        "Now drafting a subject from what changed",
        "Let me look at what changed",
        "feat(web): summarize the diff above as a commit message",
    ])("that narrates the drafting is refused: %s", (reply) => {
        expect(judged(reply)).toBe("narrated its own work instead of writing a commit subject");
    });

    test("that copies a subject the prompt showed as vocabulary is refused", () => {
        const recent = ["feat(sandbox): add job-fates resolveTurnJobs and stopJob for handed background jobs"];
        expect(judged("feat(sandbox): add job-fates resolveTurnJobs and stopJob for handed background jobs", recent)).toBe(
            "copied a recent commit's subject instead of describing this change",
        );
    });

    test.each(["feat(sandbox): add landCheck on Services", "fix: stop rereading the diff cache", "Update the changelog"])(
        "that describes a change is taken: %s",
        (reply) => {
            expect(judged(reply, ["fix: something else"])).toBeUndefined();
        },
    );
});
