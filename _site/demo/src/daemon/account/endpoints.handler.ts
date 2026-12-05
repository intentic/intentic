import type { EndpointToolCalls, ToolCallCheck, TrialStatusResponse } from "@intentic/sandbox-contract/contracts/endpoints.contract";
import { demoLocalModelFit, demoStartPrefetch } from "../../fixture/sandbox";
import { freshEdition, noModels } from "../../mode";
import { endpointBalance, endpointLargerWindow, endpointModels, ollamaConnection } from "./capabilities";
import type { Doors } from "../doors";

// A fresh sandbox has signed nothing in: the daemon-provisioned free trial is the one thing a chat can run on, with
// its whole day ahead of it. Every other recording runs on its connected Claude and has no trial to offer.
const DEMO_TRIAL: TrialStatusResponse = freshEdition && !noModels
    ? { available: true, allowance: 30, used: 0, remaining: 30, health: `healthy` }
    : { available: false, allowance: 0, used: 0, remaining: 0, health: `unknown` };

// Each model's tool-call test as the daemon keeps it: the open-weights pair splits (gpt-oss writes its call out in its
// own channel syntax), Ollama's second model is not tested yet, and anything else passed. A press marks the model as
// under way for a few seconds, then reads as passed, or failed again for gpt-oss.
const DEMO_FAILED = new Map([[`gpt-oss-120b`, `wrote the call as text instead of making it: <|channel|>commentary to=functions.get_weather <|constrain|>json<|message|>{"city":"Paris"}`]]);
const DEMO_UNTESTED = new Set([`llama3.2:latest`]);
const DEMO_TEST_MS = 4_000;
const pressedAt = new Map<string, number>();
const TESTED_AT = Date.now() - 3 * 86_400_000;

const demoCheck = (id: string, model: string): ToolCallCheck | undefined => {
    const pressed = pressedAt.get(`${id}/${model}`);
    if (pressed !== undefined && Date.now() - pressed < DEMO_TEST_MS) {
        return { model, testing: `now` };
    }
    if (pressed === undefined && DEMO_UNTESTED.has(model)) {
        return undefined;
    }
    const reason = DEMO_FAILED.get(model);
    const testedAt = pressed ?? TESTED_AT;
    return reason === undefined ? { model, verdict: `verified`, testedAt } : { model, verdict: `failed`, reason, testedAt };
};

const demoToolCalls = (id: string): EndpointToolCalls => ({
    checks: endpointModels(id).models.flatMap((row) => demoCheck(id, row.id) ?? []),
});

export const endpointsDoors = {
    trial: () => DEMO_TRIAL,
    // A connected model server's catalog, asked of the endpoint connection the Capabilities page holds.
    models: ({ id }) => endpointModels(id),
    // What a pasted key's vendor says is left on it, where it says anything.
    balance: ({ id }) => endpointBalance(id),
    toolCalls: ({ id }) => demoToolCalls(id),
    testToolCalls: ({ id, model }) => {
        pressedAt.set(`${id}/${model}`, Date.now());
        return demoToolCalls(id);
    },
    // What the connect view's local lane draws: a 32 GB laptop with nothing downloaded yet.
    localModelFit: () => demoLocalModelFit(),
    // Nothing is really fetched here; the press flips the fixture so the lane draws the state it has the most to say
    // about — a transfer under way, with the Stop that declines it.
    localModelPrefetch: ({ action }) => demoStartPrefetch(action === `start`),
    // Nothing is on disk here to delete: the press answers with the lane as it already was, the instant model's
    // transfer stopped.
    localModelDelete: () => {
        demoStartPrefetch(false);
        return demoLocalModelFit();
    },
    // Ollama on the laptop, serving two models: offered until a connection points at it, which the scan then names.
    hostServers: () => {
        const capability = ollamaConnection();
        const server = { kind: `ollama` as const, label: `Ollama`, baseUrl: `http://host.docker.internal:11434/v1`, models: [`qwen3:32b`, `llama3.2:latest`] };
        return { servers: [capability === undefined ? server : { ...server, capability }] };
    },
    // A copy of one of the laptop's models with a larger window: nothing is written anywhere, the list just grows.
    largerWindow: ({ id, model, tokens }) => endpointLargerWindow(id, model, tokens),
} satisfies Doors<`endpoints`>;
