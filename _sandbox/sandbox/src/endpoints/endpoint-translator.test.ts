import { services, withTranslator } from "../harness/route-services.testing.js";
import { memoryCapabilitiesStore } from "../capabilities/capabilities-slice.testing.js";
import { endpointEntries, endpointsYaml } from "./endpoint-translator.js";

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
    expect(endpointsYaml(entries)).toBe(`openai-compatibility:
  - name: "ollama"
    prefix: "ollama"
    base-url: "http://host.docker.internal:11434/v1"
    api-key-entries:
      - api-key: ""
    models: []
  - name: "qwen"
    prefix: "qwen"
    base-url: "http://127.0.0.1:${port}/v1"
    api-key-entries:
      - api-key: ""
    models:
      - name: "m"
        alias: "m"
gemini-api-key:
  - api-key: "k"
    prefix: "gemini-2"
    base-url: "https://generativelanguage.googleapis.com"
    models:
      - name: "gemini-flash-latest"
        alias: "models/gemini-flash-latest"`);
});

// With an empty list the translator would serve Google's whole catalog on that key under bare ids.
test("a Gemini API key whose models could not be read is left out", async () => {
    expect((await entriesOf([])).gemini).toEqual([]);
});
