import { services, withTranslator } from "../harness/route-services.testing.js";
import { memoryCapabilitiesStore } from "../capabilities/capabilities-slice.testing.js";
import type { Config } from "../env.config.js";
import { endpointEntries, endpointsYaml, NO_ENDPOINTS } from "./endpoint-translator.js";

// The translator serves the owner's own endpoints and nothing else. Until 2026-12-21 a sandbox on a platform also got
// the free trial's entry; the trial is retired, so a platform adds no entry of its own.

const platformConfig = { ...withTranslator, platform: { url: `https://platform.test/` }, connectToken: `tok` } as Config;

const ollama = { id: `ollama`, kind: `endpoint`, config: { baseUrl: `http://host.docker.internal:11434/v1`, protocol: `openai` } } as const;

test("a sandbox on a platform routes only its owner's endpoints", async () => {
    const entries = await endpointEntries({
        ...services({ config: platformConfig }),
        capabilities: memoryCapabilitiesStore([ollama]),
        endpointModels: { models: async () => ({ models: [{ id: `qwen3`, label: `qwen3` }], default: `qwen3` }), voices: async () => [], forget: async () => {} },
    });

    expect(entries.compat.map((entry) => ({ prefix: entry.prefix, models: entry.models }))).toEqual([
        { prefix: `ollama`, models: [{ name: `qwen3`, alias: `qwen3` }] },
    ]);
    expect(entries.gemini).toEqual([]);
});

test("a sandbox with no endpoints routes none", async () => {
    const entries = await endpointEntries({
        ...services({ config: platformConfig }),
        capabilities: memoryCapabilitiesStore(),
        endpointModels: { models: async () => ({ models: [], default: `` }), voices: async () => [], forget: async () => {} },
    });

    expect(entries).toEqual(NO_ENDPOINTS);
    expect(endpointsYaml(entries)).toBe(``);
});

const gemini = {
    id: `gemini-2`,
    kind: `endpoint`,
    config: { baseUrl: `https://generativelanguage.googleapis.com/v1beta/openai`, protocol: `openai`, apiKey: `k` },
} as const;

const geminiEntries = (models: { id: string; label: string }[]) =>
    endpointEntries({
        ...services({ config: withTranslator }),
        capabilities: memoryCapabilitiesStore([gemini, ollama]),
        endpointModels: { models: async (id) => ({ models: id === `gemini-2` ? models : [], default: `` }), voices: async () => [], forget: async () => {} },
    });

// Gemini refuses a tool call sent back without its thought signature, which only the native route carries.
test("a Gemini API key rides the translator's native Gemini route, named as Google lists its models", async () => {
    const entries = await geminiEntries([{ id: `models/gemini-flash-latest`, label: `Gemini Flash Latest` }]);

    expect(entries.gemini).toEqual([
        {
            "api-key": `k`,
            prefix: `gemini-2`,
            "base-url": `https://generativelanguage.googleapis.com`,
            headers: {},
            models: [{ name: `gemini-flash-latest`, alias: `models/gemini-flash-latest` }],
        },
    ]);
    expect(entries.compat.map((entry) => entry.prefix)).toEqual([`ollama`]);
    expect(endpointsYaml(entries)).toBe(
        [
            `openai-compatibility:`,
            `  - name: "ollama"`,
            `    prefix: "ollama"`,
            `    base-url: "http://host.docker.internal:11434/v1"`,
            `    api-key-entries:`,
            `      - api-key: ""`,
            `    models: []`,
            `gemini-api-key:`,
            `  - api-key: "k"`,
            `    prefix: "gemini-2"`,
            `    base-url: "https://generativelanguage.googleapis.com"`,
            `    models:`,
            `      - name: "gemini-flash-latest"`,
            `        alias: "models/gemini-flash-latest"`,
        ].join(`\n`),
    );
});

// With an empty list the translator would serve Google's whole catalog on that key under bare ids.
test("a Gemini API key whose models could not be read is left out", async () => {
    expect((await geminiEntries([])).gemini).toEqual([]);
});
