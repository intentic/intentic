import type { EndpointConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import { refusedFetchError } from "@intentic/testing/real-failures";
import { UnusableAnswerError } from "../../engines/role-answer.js";
import type { DecisionRequest } from "../../engines/decision.js";
import { askSystemOne, DecisionServerAsleepError } from "./systemone.js";

// The wire of a decision model, as llama.cpp b13665 answers it.

const CONFIG: EndpointConfig = { baseUrl: "http://127.0.0.1:4048/v1", protocol: "openai", apiKey: "local" };
const REQUEST: DecisionRequest = {
    state: "TASK: run the test suite",
    questions: { size: { instructions: "Heavy or light?", options: { heavy: "Runs tests", light: null } } },
};

const sent: { url: string; body: unknown; headers: Headers }[] = [];
const answering = (status: number, body: unknown): typeof fetch =>
    Object.assign(
        async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
            sent.push({ url: String(url), body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers) });
            return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
        },
        { preconnect: () => undefined },
    );
const failing = (error: Error): typeof fetch =>
    Object.assign(
        async (): Promise<Response> => {
            throw error;
        },
        { preconnect: () => undefined },
    );
const ask = (fetchImpl: typeof fetch, signal = new AbortController().signal) => askSystemOne(CONFIG, "/models/d1.gguf", REQUEST, { signal, fetchImpl });

beforeEach(() => {
    sent.length = 0;
});

test("the questions go out typed, and each answer comes back with the chosen option's own probability", async () => {
    const answers = await ask(answering(200, { answers: { size: { type: "choice", choice: "heavy", probabilities: { heavy: 0.93, light: 0.07 }, confidence: 0.86 } } }));
    expect(answers).toEqual({ size: { choice: "heavy", probability: 0.93 } });
    expect(sent[0]?.url).toBe("http://127.0.0.1:4048/v1/systemone");
    expect(sent[0]?.headers.get("authorization")).toBe("Bearer local");
    expect(sent[0]?.body).toEqual({
        model: "/models/d1.gguf",
        state: "TASK: run the test suite",
        questions: { size: { type: "choice", instructions: "Heavy or light?", criteria: { heavy: "Runs tests", light: null } } },
    });
});

test("an answer naming no option of the question, or no answer at all, is unusable rather than guessed at", async () => {
    await expect(ask(answering(200, { answers: { size: { type: "choice", choice: "enormous" } } }))).rejects.toThrow(UnusableAnswerError);
    await expect(ask(answering(200, { answers: {} }))).rejects.toThrow(`gave no answer to "size"`);
    await expect(ask(answering(200, { choices: [] }))).rejects.toThrow("answered in a shape no decision comes in");
});

test("a server loading its model or not up is worth asking again; one that has no decisions says so itself", async () => {
    await expect(ask(answering(503, { error: { message: "Loading model" } }))).rejects.toThrow(DecisionServerAsleepError);
    await expect(ask(failing(await refusedFetchError()))).rejects.toThrow("the server is not answering (");
    const refused = ask(answering(501, { error: { code: 501, message: "This model does not support decisions" } }));
    await expect(refused).rejects.toThrow("This model does not support decisions");
    await expect(refused).rejects.not.toBeInstanceOf(UnusableAnswerError);
});

test("a question too long for one read is the question's fault, not the model's", async () => {
    const long = ask(answering(400, { error: { message: "input is larger than the max batch size" } }));
    await expect(long).rejects.toBeInstanceOf(UnusableAnswerError);
    await expect(long).rejects.toThrow("input is larger than the max batch size");
});

test("a cancel is the caller's, never a server asleep", async () => {
    const stop = new AbortController();
    stop.abort();
    await expect(ask(failing(new Error("aborted")), stop.signal)).rejects.toMatchObject({ name: "AbortError" });
});

test("missing, unscored and invalid optional answers keep the main decision without asking again", async () => {
    const extra = { ...REQUEST.questions["size"]!, optional: true as const };
    const request = { ...REQUEST, questions: { ...REQUEST.questions, absent: extra, unscored: extra, invalid: extra } };
    const fetchImpl = answering(200, {
        answers: {
            size: { type: "choice", choice: "light", confidence: 0.93 },
            unscored: { type: "choice", choice: "heavy" },
            invalid: { type: "choice", choice: "medium", confidence: 0.99 },
        },
    });
    expect(await askSystemOne(CONFIG, "d1", request, { signal: new AbortController().signal, fetchImpl })).toEqual({
        size: { choice: "light", probability: 0.93 },
    });
    expect(sent).toHaveLength(1);
});
