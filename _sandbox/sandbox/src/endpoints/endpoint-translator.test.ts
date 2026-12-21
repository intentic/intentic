import { services, withTranslator } from "../harness/route-services.testing.js";
import { memoryCapabilitiesStore } from "../capabilities/capabilities-slice.testing.js";
import type { Config } from "../env.config.js";
import { endpointCompatEntries } from "./endpoint-translator.js";

// The translator serves the owner's own endpoints and nothing else. Until 2026-12-21 a sandbox on a platform also got
// the free trial's entry; the trial is retired, so a platform adds no entry of its own.

const platformConfig = { ...withTranslator, platform: { url: `https://platform.test/` }, connectToken: `tok` } as Config;

const ollama = { id: `ollama`, kind: `endpoint`, config: { baseUrl: `http://host.docker.internal:11434/v1`, protocol: `openai` } } as const;

test("a sandbox on a platform routes only its owner's endpoints", async () => {
    const entries = await endpointCompatEntries({
        ...services({ config: platformConfig }),
        capabilities: memoryCapabilitiesStore([ollama]),
        endpointModels: { models: async () => ({ models: [{ id: `qwen3`, label: `qwen3` }], default: `qwen3` }), forget: async () => {} },
    });

    expect(entries.map((entry) => ({ prefix: entry.prefix, models: entry.models }))).toEqual([{ prefix: `ollama`, models: [{ name: `qwen3`, alias: `qwen3` }] }]);
});

test("a sandbox with no endpoints routes none", async () => {
    const entries = await endpointCompatEntries({
        ...services({ config: platformConfig }),
        capabilities: memoryCapabilitiesStore(),
        endpointModels: { models: async () => ({ models: [], default: `` }), forget: async () => {} },
    });

    expect(entries).toEqual([]);
});
