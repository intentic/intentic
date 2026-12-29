import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import type { Model } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { NATIVE_PROVIDERS } from "@intentic/sandbox-contract/models/provider-specs";
import { setupsFromRoleLists } from "@intentic/sandbox-contract/models/model-setups";
import type { ModelRole } from "@intentic/sandbox-contract/models/model-roles";
import { unstubbed } from "@intentic/testing";
import { advanceTimersByTimeAsync, SETTLES, waitFor } from "@intentic/testing/bun";
import type { Services } from "../../composition.js";
import type { DecisionAnswers, DecisionRequest } from "../../engines/decision.js";
import { type RoleAsk, UnusableAnswerError } from "../../engines/role-answer.js";
import { privacySliceFake } from "../../privacy/privacy-slice.testing.js";
import { rootExecution } from "../../workload/agent-execution.testing.js";

// A job whose answer is one of a fixed list, put to a decision model: this sandbox's own first, then its setup. The two
// wires are faked where they leave the daemon; the walk, the shield and the questions are the real ones.

const { DecisionServerAsleepError } = await import("../../endpoints/decisions/systemone.js");
const decide = jest.fn<(model: string, request: DecisionRequest, signal: AbortSignal) => Promise<DecisionAnswers>>();
jest.doMock("../../endpoints/decisions/systemone.js", () => ({
    DecisionServerAsleepError,
    askSystemOne: (_config: unknown, model: string, request: DecisionRequest, options: { signal: AbortSignal }) => decide(model, request, options.signal),
}));
const write = jest.fn<(model: string) => Promise<string>>();
jest.doMock("../run/sealed/sealed-request.js", () => ({
    runSealedRequest: (_services: unknown, request: { model: string }) => write(request.model),
}));
const { askRoleModel, presetListsNow, roleModelIsSet, roleModels, textPins } = await import("./role-model.js");

const D1 = "/cache/models/d1-2B-Q4_K_M.gguf";
const LLAMA: ModelPin = { provider: "endpoint/llama", model: "llama" };
const DECIDER: ModelPin = { provider: "endpoint/quick", model: D1 };

const CARDS: readonly Capability[] = [
    { id: "quick", kind: "localmodel", config: { model: "LiquidAI/d1-2B-GGUF/d1-2B-Q4_K_M.gguf", context: "65536" } },
    { id: "llama", kind: "endpoint", config: { baseUrl: "http://127.0.0.1:9000/v1", protocol: "openai" } },
];
const SERVED: Readonly<Record<string, { models: Model[]; others?: Model[]; default: string }>> = {
    quick: { models: [], others: [{ id: D1, label: "d1 2B", contextWindow: 2_048, produces: ["decisions"] }], default: "" },
    llama: { models: [{ id: "llama", label: "llama" }], default: "llama" },
};

const wake = jest.fn<(id: string) => Promise<boolean>>();
const services = (role: ModelRole, pins: readonly ModelPin[], cards: readonly Capability[] = CARDS): Services =>
    unstubbed<Services>("services", {
        privacyShield: privacySliceFake().privacyShield,
        providerReadiness: async () => Object.fromEntries(NATIVE_PROVIDERS.map((provider) => [provider, false])) as Awaited<ReturnType<Services["providerReadiness"]>>,
        sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", {
            get: async () => setupsFromRoleLists({ [role]: [...pins] }, [{ id: role, setup: "low" }]) as Awaited<ReturnType<Services["sandboxSettings"]["get"]>>,
        }),
        capabilities: unstubbed<Services["capabilities"]>("capabilities", {
            list: async () => [...cards],
            get: async (id) => cards.find((card) => card.id === id),
        }),
        endpointModels: unstubbed<Services["endpointModels"]>("endpointModels", { models: async (id) => SERVED[id] ?? { models: [], default: "" } }),
        wakeLocalModel: (id) => wake(id),
        logger: unstubbed<Services["logger"]>("logger", { debug: () => {}, info: () => {}, warn: () => {} } as unknown as Partial<Services["logger"]>),
        perf: unstubbed<Services["perf"]>("perf", { record: () => {} }),
    });

const ASK: RoleAsk<string> = {
    prompt: "Heavy or light?",
    answer: { what: "a verdict", read: (reply) => reply.trim().toLowerCase(), unusable: () => undefined },
    decision: {
        request: { state: "Run the tests", questions: { size: { instructions: "Heavy or light?", options: { heavy: null, light: null } } } },
        patienceMs: 40,
        read: (answers) => {
            const answer = answers["size"];
            if (answer === undefined || answer.probability < 0.6) {
                throw new UnusableAnswerError("was not sure");
            }
            return answer.choice;
        },
    },
};

let lease: ReturnType<typeof rootExecution>;
const asking = (from: Services, ask: RoleAsk<string> = ASK, role: ModelRole = "subagent-sizing") =>
    askRoleModel(from, lease.context, role, ask, new AbortController().signal);
const sure = (choice: string): DecisionAnswers => ({ size: { choice, probability: 0.95 } });

beforeEach(() => {
    jest.resetAllMocks();
    lease = rootExecution({ localCwd: "/view" });
    decide.mockResolvedValue(sure("heavy"));
    write.mockResolvedValue("light");
    wake.mockResolvedValue(true);
});
afterEach(() => lease.release());

test("this sandbox's own decision model answers a job that takes one, with no list edited", async () => {
    const answer = await asking(services("subagent-sizing", [LLAMA]));
    expect(answer.value).toBe("heavy");
    expect(answer.choice).toEqual(DECIDER);
    expect(decide.mock.calls[0]?.[1]).toEqual(ASK.decision!.request);
    expect(write).not.toHaveBeenCalled();
});

test("an unsure answer goes to the next model, and the decision model is asked again the next time", async () => {
    const from = services("subagent-sizing", [LLAMA]);
    decide.mockResolvedValueOnce({ size: { choice: "heavy", probability: 0.51 } });
    const answer = await asking(from);
    expect(answer.value).toBe("light");
    expect(answer.skipped.map((refusal) => refusal.reason)).toEqual(["was not sure"]);
    expect((await asking(from)).value).toBe("heavy");
});

test("one put to sleep is started for the next ask while the next model answers this one", async () => {
    decide.mockRejectedValue(new DecisionServerAsleepError("the server is not answering"));
    const answer = await asking(services("subagent-sizing", [LLAMA]));
    expect(answer.value).toBe("light");
    expect(wake).toHaveBeenCalledWith("quick");
    expect(answer.skipped[0]?.reason).toBe("was not running, and is starting now");
});

test("the only model of the job is waited for while it loads", async () => {
    decide.mockRejectedValueOnce(new DecisionServerAsleepError("the server is not answering"));
    const answer = await asking(services("subagent-sizing", [DECIDER]));
    expect(answer.value).toBe("heavy");
    expect(decide).toHaveBeenCalledTimes(2);
});

test("one put to sleep is waited for ahead of the next model by a job nobody waits on", async () => {
    decide.mockRejectedValueOnce(new DecisionServerAsleepError("the server is not answering"));
    const patient: RoleAsk<string> = { ...ASK, decision: { ...ASK.decision!, patienceMs: 60_000, waitsForLoad: true } };
    const answer = await asking(services("file-downloads", [LLAMA]), patient, "file-downloads");
    expect(answer).toMatchObject({ value: "heavy", choice: DECIDER, skipped: [] });
    expect(write).not.toHaveBeenCalled();
    wake.mockResolvedValue(false);
    decide.mockRejectedValueOnce(new DecisionServerAsleepError("the server is not answering"));
    expect(await asking(services("file-downloads", [LLAMA]), patient, "file-downloads")).toMatchObject({ value: "light", choice: LLAMA });
});

test("the models a job would be put to are named in the order it asks them, and none where it is off", async () => {
    const from = services("file-downloads", [LLAMA]);
    expect(await roleModels(from, "file-downloads", { kind: "pins", pins: [{ provider: "claude", model: "haiku" }, LLAMA] })).toEqual([DECIDER, LLAMA]);
    expect(await roleModels(from, "folder-lines", { kind: "pins", pins: [DECIDER, LLAMA] })).toEqual([LLAMA]);
    expect(await roleModels(from, "file-downloads", { kind: "pins", pins: [] })).toEqual([]);
});

test("a slow one is given its share of the time where another model is left, and all of it where none is", async () => {
    jest.useFakeTimers();
    try {
        decide.mockImplementation(
            (_model, _request, signal) =>
                new Promise((resolve, reject) => {
                    setTimeout(() => resolve(sure("heavy")), 10 * ASK.decision!.patienceMs!);
                    signal.addEventListener("abort", () => reject(signal.reason as Error));
                }),
        );
        const shared = asking(services("subagent-sizing", [LLAMA]));
        await waitFor(() => expect(decide).toHaveBeenCalledTimes(1), SETTLES);
        await advanceTimersByTimeAsync(ASK.decision!.patienceMs!);
        expect(await shared).toMatchObject({ value: "light", skipped: [{ reason: "the model did not answer within 0.04s" }] });
        const alone = asking(services("subagent-sizing", [DECIDER]));
        await waitFor(() => expect(decide).toHaveBeenCalledTimes(2), SETTLES);
        await advanceTimersByTimeAsync(10 * ASK.decision!.patienceMs!);
        expect((await alone).value).toBe("heavy");
    } finally {
        jest.useRealTimers();
    }
});

test("a job that writes something is never put to it, and a setup holding nothing else says so", async () => {
    const answer = await asking(services("commit-message", [DECIDER, LLAMA]), { prompt: "draft", answer: ASK.answer }, "commit-message");
    expect(answer.choice).toEqual(LLAMA);
    expect(decide).not.toHaveBeenCalled();
    await expect(asking(services("commit-message", [DECIDER]), { prompt: "draft", answer: ASK.answer }, "commit-message")).rejects.toThrow(
        `No model on this job's setup can do it: ${D1} writes no text.`,
    );
});

test("a question longer than it reads at once goes to the next model without being sent", async () => {
    const long: RoleAsk<string> = { ...ASK, decision: { ...ASK.decision!, request: { ...ASK.decision!.request, state: "x".repeat(9_000) } } };
    const answer = await asking(services("subagent-sizing", [LLAMA]), long);
    expect(answer.value).toBe("light");
    expect(answer.skipped[0]?.reason).toMatch(/^this question is about 2,\d{3} tokens and the model reads 2,048 at once\.$/u);
    expect(decide).not.toHaveBeenCalled();
});

test("a chat's own list leaves it out, since no turn runs on a model that writes nothing", async () => {
    expect(await textPins(services("subagent-sizing", []), [DECIDER, LLAMA])).toEqual([LLAMA]);
});

test("with nothing else connected the job is on for as long as the model is installed", async () => {
    const preset = (cards: readonly Capability[]): Services =>
        unstubbed<Services>("services", {
            ...services("subagent-sizing", [], cards),
            sandboxSettings: unstubbed<Services["sandboxSettings"]>("sandboxSettings", {
                get: async () => ({ modelSetups: [] }) as unknown as Awaited<ReturnType<Services["sandboxSettings"]["get"]>>,
            }),
        });
    expect(await roleModelIsSet(preset(CARDS), "subagent-sizing")).toBe(true);
    expect(await roleModelIsSet(preset([]), "subagent-sizing")).toBe(false);
    expect(await presetListsNow(preset(CARDS))).toEqual({ low: [], medium: [], high: [] });
});
