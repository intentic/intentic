import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CodexCredential } from "../../../agent/providers/agent-request.js";
import { opt } from "../../../opt.js";
import { wideWindowConfig } from "./codex-model-row.js";

const hosted = (contextWindow?: number): CodexCredential => ({
    kind: "codex-endpoint",
    baseUrl: "https://api.z.ai/api",
    authToken: "zai-key",
    hosted: { id: "intentic-zai", path: "/v1", ...opt("contextWindow", contextWindow) },
});
const home = (): string => mkdtempSync(join(tmpdir(), "codex-home-"));

test("a model with more room than Codex allows an unknown one gets a row saying so, one file for every turn on it", async () => {
    const codexHome = home();
    const config = await wideWindowConfig(codexHome, hosted(1_048_576), "glm-5.4");
    expect(await wideWindowConfig(codexHome, hosted(1_048_576), "glm-5.4")).toEqual(config);
    const [file, ...rest] = readdirSync(join(codexHome, "model-rows"));
    expect(rest).toEqual([]);
    expect(config).toEqual({ model_catalog_json: join(codexHome, "model-rows", file ?? "") });
    const { models } = JSON.parse(readFileSync(join(codexHome, "model-rows", file ?? ""), "utf8")) as { models: unknown[] };
    expect(models).toEqual([
        expect.objectContaining({
            slug: "glm-5.4",
            context_window: 1_048_576,
            max_context_window: 1_048_576,
            base_instructions: expect.stringMatching(/^You are a coding agent running in the Codex CLI/),
        }),
    ]);
});

test("nothing is written where the plain setting is enough, the window is unknown, or Codex holds the model's own row", async () => {
    const codexHome = home();
    expect(await wideWindowConfig(codexHome, hosted(200_000), "glm-5-turbo")).toEqual({});
    expect(await wideWindowConfig(codexHome, hosted(), "glm-9")).toEqual({});
    expect(await wideWindowConfig(codexHome, hosted(872_000), "relay/gpt-6-sol")).toEqual({});
    expect(await wideWindowConfig(codexHome, { kind: "container" }, "gpt-6-sol")).toEqual({});
    expect(readdirSync(codexHome)).toEqual([]);
});

test("a wide text-only model is not advertised to Codex as accepting pictures", async () => {
    const credential: CodexCredential = {
        kind: "codex-endpoint",
        baseUrl: "https://api.deepseek.com",
        authToken: "fixture",
        hosted: { id: "intentic-endpoint-work", path: "", contextWindow: 1_048_576, acceptsImages: false, efforts: ["low", "high", "max"] },
    };
    const config = await wideWindowConfig(home(), credential, "deepseek-v4-pro");
    const catalog: unknown = JSON.parse(readFileSync(String(config["model_catalog_json"]), "utf8"));
    expect(catalog).toMatchObject({
        models: [{
            slug: "deepseek-v4-pro",
            input_modalities: ["text"],
            supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }, { effort: "max" }],
            default_reasoning_summary: "none",
        }],
    });
});
