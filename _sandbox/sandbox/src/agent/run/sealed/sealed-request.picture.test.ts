import { WORKSPACE_ROOT } from "@intentic/constants";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { ProviderRefusal } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import { unstubbed } from "@intentic/testing";
import { SETTLES, waitFor } from "@intentic/testing/bun";
import type { Services } from "../../../composition.js";
import { privacySliceFake } from "../../../privacy/privacy-slice.testing.js";
import type { TurnArmPlan, TurnContext } from "../../providers/adapter.js";
import type { AgentExecutionLease } from "../../../workload/agent-execution.js";
import { stateRelPath } from "../../../state-paths.js";
import { rootExecution } from "../../../workload/agent-execution.testing.js";
import { runSealedPicture, runSealedRequest, type SealedPictureAsk } from "./sealed-request.js";

// A picture asked as a sealed request (the `images` tool's): the same seam a helper's one line runs on, its loop's
// picture tool left on, its references handed over as the turn's attachments are, and what it answers read off the
// pictures its loop filed rather than off its prose. The arm and loop are faked; Codex's own suite pins how it draws.

type Adapter = ReturnType<Services["adapters"]["for"]>;

// Where Codex files a picture, workspace-relative.
const IMAGEGEN = stateRelPath(".intentic/records/artifacts/", "imagegen");

// One arm on Codex's runtime: records each context it was planned with, and answers with the frames its loop would send.
const arm = (frames: () => AsyncGenerator<AgentEvent>) => {
    const planned: TurnContext[] = [];
    const adapter: Adapter = {
        runtime: "codex",
        sealed: true,
        preflight: async (_deps, _input, context): Promise<TurnArmPlan> => {
            planned.push(context);
            const request = { ...context.base, credential: { kind: "container" as const } };
            return { ok: true, request, account: "chatgpt-one", run: frames };
        },
        health: unstubbed<Adapter>("adapter", {}).health,
        holdsSession: unstubbed<Adapter>("adapter", {}).holdsSession,
    };
    return { adapter, planned };
};

const services = (adapter: Adapter) => {
    const privacy = privacySliceFake({});
    const refusals = {
        record: jest.fn(async (_provider: string, _refusal: ProviderRefusal) => {}),
        settle: jest.fn(async () => {}),
        onFile: async () => ({}),
    };
    const fake = unstubbed<Services>("services", {
        privacyShield: privacy.privacyShield,
        adapters: { for: () => adapter, all: [adapter] },
        workspace: unstubbed<Services["workspace"]>("workspace", { root: WORKSPACE_ROOT }),
        cards: unstubbed<Services["cards"]>("cards", {}),
        providerRefusals: unstubbed<Services["providerRefusals"]>("providerRefusals", refusals),
        headroom: unstubbed<Services["headroom"]>("headroom", { refresh: async () => undefined, read: async () => ({}) }),
        claudeSeats: unstubbed<Services["claudeSeats"]>("claudeSeats", { clear: async () => {} }),
        accountUsage: unstubbed<Services["accountUsage"]>("accountUsage", { read: async () => ({}) }),
        logger: unstubbed<Services["logger"]>("logger", { warn: () => {} }),
    });
    return { fake, refusals };
};

let lease: AgentExecutionLease;
beforeEach(() => {
    lease = rootExecution({ localCwd: WORKSPACE_ROOT });
});
afterEach(() => {
    lease.release();
});

const ask = (fields: Partial<SealedPictureAsk> = {}): SealedPictureAsk => ({
    execution: lease.context,
    provider: "codex",
    harness: "codex",
    model: "gpt-5.5",
    prompt: "Make exactly one image: a red fox in snow.",
    signal: new AbortController().signal,
    ...fields,
});

// What Codex's loop sends for one generated picture (codex-agent.ts imageFrames), with a line of prose after it.
async function* drawing(path: string, said = ""): AsyncGenerator<AgentEvent> {
    yield { kind: "session", sessionId: "thread-1" };
    yield { kind: "tool_call", id: "ig-1", name: "Image generation", category: "other", status: "in_progress" };
    yield { kind: "tool_call_update", id: "ig-1", status: "completed", content: [{ type: "image", path }] };
    if (said !== "") {
        yield { kind: "delta", text: said };
    }
    yield { kind: "done" };
}

test("answers with the pictures its loop filed, its picture tool on and its references handed over as images", async () => {
    const { adapter, planned } = arm(() => drawing(`${IMAGEGEN}/ig_1.png`, "Here it is."));
    const { fake, refusals } = services(adapter);
    const references = [`${WORKSPACE_ROOT}/art/fox-sketch.png`];

    await expect(runSealedPicture(fake, ask({ references }))).resolves.toEqual({
        text: "Here it is.",
        pictures: [`${IMAGEGEN}/ig_1.png`],
    });

    const [context] = planned;
    expect(context?.base.policy).toEqual({ sealed: true, drawing: true });
    expect(context?.base.tools).toEqual({});
    expect(context?.attachmentPaths).toEqual(references);
    // Filed under the execution's root, the workspace's own view: not a worktree that goes away with its conversation.
    expect(context?.base.spec.cwd).toBe(WORKSPACE_ROOT);
    // A picture's deadline is minutes, not a helper's twenty seconds: the runtime's own cap sits just past five minutes.
    expect(context?.base.spec.turnCapMs).toBe(5 * 60_000 + 2_000);
    // A picture with no words at all still settles what the account last refused, as an answer does.
    await waitFor(() => expect(refusals.settle).toHaveBeenCalledWith("codex", expect.objectContaining({ account: "chatgpt-one" })), SETTLES);
});

test("a picture filed with no prose at all is still an answer", async () => {
    const { adapter } = arm(() => drawing(`${IMAGEGEN}/ig_2.png`));
    await expect(runSealedPicture(services(adapter).fake, ask())).resolves.toEqual({ text: "", pictures: [`${IMAGEGEN}/ig_2.png`] });
});

test("a run that made no picture is refused in the model's own words, or the tool's", async () => {
    const { adapter: declined } = arm(async function* () {
        yield { kind: "delta", text: "I can't create images of real people." };
        yield { kind: "done" };
    });
    await expect(runSealedPicture(services(declined).fake, ask())).rejects.toThrow("no picture was made: I can't create images of real people.");

    const { adapter: failed } = arm(async function* () {
        yield { kind: "tool_call", id: "ig-1", name: "Image generation", category: "other", status: "in_progress" };
        yield { kind: "tool_call_update", id: "ig-1", status: "failed", content: [{ type: "text", text: "Image generation failed" }] };
        yield { kind: "done" };
    });
    await expect(runSealedPicture(services(failed).fake, ask())).rejects.toThrow("no picture was made: Image generation failed");
});

test("a one-line ask keeps its tool off and its answer a string, whatever its loop filed", async () => {
    const { adapter, planned } = arm(() => drawing(`${IMAGEGEN}/ig_3.png`, "fix: tidy"));
    await expect(runSealedRequest(services(adapter).fake, ask())).resolves.toBe("fix: tidy");
    expect(planned[0]?.base.policy).toEqual({ sealed: true });
    expect(planned[0]?.attachmentPaths).toEqual([]);
});
