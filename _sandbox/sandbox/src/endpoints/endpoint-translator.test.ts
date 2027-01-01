import { waitFor } from "@intentic/testing/bun";
import { services, withTranslator } from "../harness/route-services.testing.js";
import { memoryCapabilitiesStore } from "../capabilities/capabilities-slice.testing.js";
import { endpointEntries, endpointsYaml, syncEndpointCompat } from "./endpoint-translator.js";

const entriesOf = (geminiModels: { id: string; label: string }[]) =>
    endpointEntries({
        ...services({ config: withTranslator }),
        capabilities: memoryCapabilitiesStore([
            { id: `gemini-2`, kind: `endpoint`, config: { baseUrl: `https://generativelanguage.googleapis.com/v1beta/openai`, protocol: `openai`, apiKey: `k` } },
            { id: `ollama`, kind: `endpoint`, config: { baseUrl: `http://host.docker.internal:11434/v1`, protocol: `openai` } },
            { id: `qwen`, kind: `localmodel`, config: { model: `owner/repo/m.gguf`, context: `65536` } },
            // The harness dials an Anthropic endpoint itself.
            { id: `direct`, kind: `endpoint`, config: { baseUrl: `https://x.example.com/v1`, protocol: `anthropic` } },
        ]),
        endpointModels: {
            models: async (id) => ({ models: id === `gemini-2` ? geminiModels : id === `qwen` ? [{ id: `m`, label: `m` }] : [], default: `` }),
            voices: async () => [],
            forget: async () => {},
        },
    });

// Gemini refuses a tool call sent back without its thought signature, which only the native route carries.
test("a Gemini key rides the translator's native route, every other OpenAI endpoint the compatibility one", async () => {
    const entries = await entriesOf([{ id: `models/gemini-flash-latest`, label: `Gemini Flash Latest` }]);
    const port = new URL(entries.compat[1]?.["base-url"] ?? ``).port;
    expect(endpointsYaml(entries)).toBe(`api-keys:
  openai-compatibility:
    - name: "ollama"
      prefix: "ollama"
      base-url: "http://host.docker.internal:11434/v1"
      keys:
        - api-key: ""
      models: []
    - name: "qwen"
      prefix: "qwen"
      base-url: "http://127.0.0.1:${port}/v1"
      keys:
        - api-key: ""
      models:
        - name: "m"
          alias: "m"
  gemini:
    - prefix: "gemini-2"
      base-url: "https://generativelanguage.googleapis.com"
      keys:
        - api-key: "k"
      models:
        - name: "gemini-flash-latest"
          alias: "models/gemini-flash-latest"`);
});

// With an empty list the translator would serve Google's whole catalog on that key under bare ids.
test("a Gemini API key whose models could not be read is left out", async () => {
    expect((await entriesOf([])).gemini).toEqual([]);
});

// The translator drops an earlier turn's thinking and guesses a model's efforts unless its entry says otherwise, and what
// it writes Mistral refuses: the entry says both, and its requests pass the daemon's relay on their way (mistral/).
test("a Mistral key's requests go through the daemon's relay, each model with the efforts it takes", async () => {
    const mistral = { baseUrl: `https://api.mistral.ai/v1`, protocol: `openai` as const, apiKey: `k` };
    const sandbox = services({
        config: withTranslator,
        capabilities: memoryCapabilitiesStore([{ id: `mistral-2`, kind: `endpoint`, config: mistral }]),
        endpointModels: {
            models: async () => ({
                models: [
                    { id: `mistral-small-2603`, label: `mistral-small-2603`, badges: [`reasoning`], efforts: [`high`] },
                    { id: `ministral-8b-2512`, label: `ministral-8b-2512` },
                ],
                default: `mistral-small-2603`,
            }),
            voices: async () => [],
            forget: async () => {},
        },
    });
    expect(endpointsYaml(await endpointEntries(sandbox))).toBe(`api-keys:
  openai-compatibility:
    - name: "mistral-2"
      prefix: "mistral-2"
      base-url: "http://127.0.0.1:${String(withTranslator.sandbox.port)}/mistral-relay/mistral-2/v1"
      keys:
        - api-key: "k"
      models:
        - name: "mistral-small-2603"
          alias: "mistral-small-2603"
          is-compat: true
          thinking:
            levels: ["none","high"]
        - name: "ministral-8b-2512"
          alias: "ministral-8b-2512"
          is-compat: true`);
});

// Told nothing, the translator takes a model for low to high: DeepSeek's Max reached it as High.
test("a DeepSeek key's models carry the efforts DeepSeek takes, Max among them", async () => {
    const sandbox = services({
        config: withTranslator,
        capabilities: memoryCapabilitiesStore([{ id: `work`, kind: `endpoint`, config: { baseUrl: `https://api.deepseek.com/v1`, protocol: `openai`, apiKey: `k` } }]),
        endpointModels: {
            models: async () => ({
                models: [{ id: `deepseek-flash`, label: `DeepSeek Flash`, efforts: [`low`, `high`, `max`] }],
                default: `deepseek-flash`,
            }),
            voices: async () => [],
            forget: async () => {},
        },
    });
    expect(endpointsYaml(await endpointEntries(sandbox))).toBe(`api-keys:
  openai-compatibility:
    - name: "work"
      prefix: "work"
      base-url: "https://api.deepseek.com/v1"
      keys:
        - api-key: "k"
      models:
        - name: "deepseek-flash"
          alias: "deepseek-flash"
          is-compat: true
          thinking:
            levels: ["low","high","max"]`);
});

describe("what the translator is told of", () => {
    const adding = (answers: readonly ("refused" | "taken")[]) => {
        const pushed: (readonly string[])[] = [];
        const added = [`first`];
        const base = services({ config: withTranslator });
        const sandbox: typeof base = {
            ...base,
            capabilities: {
                ...base.capabilities,
                list: async () => added.map((id) => ({ id, kind: `endpoint` as const, config: { baseUrl: `https://${id}.example.com/v1`, protocol: `openai` as const } })),
            },
            endpointModels: { models: async () => ({ models: [], default: `` }), voices: async () => [], forget: async () => {} },
            cliProxy: {
                ...base.cliProxy,
                putEndpoints: async ({ compat }) => {
                    pushed.push(compat.map(({ name }) => name));
                    if ((answers[pushed.length - 1] ?? answers.at(-1)) === "refused") {
                        throw new TypeError("fetch failed");
                    }
                    return { ok: true, status: 200 };
                },
            },
        };
        return { sandbox, pushed, added };
    };

    // It read what it serves as it started, and does not listen for a moment yet: nothing else tells it of one added then.
    it("reaches one that is starting once it listens, with what was added meanwhile", async () => {
        const { sandbox, pushed, added } = adding(["refused", "refused", "taken"]);
        const synced = syncEndpointCompat(sandbox, { running: () => true, askedAgainMs: 20 });
        added.push(`second`);
        await synced;
        expect(pushed.length).toBe(3);
        expect(pushed.at(-1)).toEqual([`first`, `second`]);
    });

    it("is left to its next start where none runs, and given up on where one never listens", async () => {
        const stopped = adding(["refused"]);
        await syncEndpointCompat(stopped.sandbox, { running: () => false });
        expect(stopped.pushed.length).toBe(1);
        const deaf = adding(["refused"]);
        await syncEndpointCompat(deaf.sandbox, { running: () => true, askedAgainMs: 10, listensWithinMs: 60 });
        expect(deaf.pushed.length).toBeGreaterThan(1);
    });

    // Adding one asks for this twice: as its models are read, before it is kept, and as it is kept. The first had read the
    // list without it, arrived last, and the endpoint was unknown to the translator until its next start.
    it("goes one at a time, so none that read the list earlier is the last to arrive", async () => {
        const { sandbox, pushed, added } = adding(["taken"]);
        const { putEndpoints } = sandbox.cliProxy;
        const held = Promise.withResolvers<void>();
        const arrived: (readonly string[])[] = [];
        const slowFirst = {
            ...sandbox,
            cliProxy: {
                ...sandbox.cliProxy,
                putEndpoints: async (entries: Parameters<typeof putEndpoints>[0]) => {
                    const answer = await putEndpoints(entries);
                    await (pushed.length === 1 ? held.promise : undefined);
                    arrived.push(entries.compat.map(({ name }) => name));
                    return answer;
                },
            },
        };
        const first = syncEndpointCompat(slowFirst);
        await waitFor(() => expect(pushed.length).toBe(1));
        added.push(`second`);
        const later = [syncEndpointCompat(slowFirst), syncEndpointCompat(slowFirst)];
        held.resolve();
        await Promise.all([first, ...later]);
        expect(arrived).toEqual([[`first`], [`first`, `second`]]);
        // And one asked for after all that starts at once.
        await syncEndpointCompat(slowFirst);
        expect(arrived.length).toBe(3);
    });
});
