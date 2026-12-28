import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CodexCredential } from "../../../agent/providers/agent-request.js";
import { opt } from "../../../opt.js";
import { modelCatalogConfig } from "./codex-model-row.js";

const hosted = (contextWindow?: number): CodexCredential => ({
    kind: "codex-endpoint",
    baseUrl: "https://api.z.ai/api",
    authToken: "zai-key",
    hosted: { id: "intentic-zai", path: "/v1", ...opt("contextWindow", contextWindow) },
});
const home = (): string => mkdtempSync(join(tmpdir(), "codex-home-"));

// A CLI that prints this catalog for `codex debug models --bundled`, as the installed one prints its own.
const cliShipping = (...models: object[]): (() => Promise<string>) => {
    const path = join(home(), "codex");
    writeFileSync(path, `#!/bin/sh\n[ "$*" = "debug models --bundled" ] && cat <<'JSON'\n${JSON.stringify({ models })}\nJSON\n`, { mode: 0o755 });
    return async () => path;
};
const noCli = async (): Promise<undefined> => undefined;

test("a model with more room than Codex allows an unknown one gets a row saying so, one file for every turn on it", async () => {
    const codexHome = home();
    const config = await modelCatalogConfig(codexHome, hosted(1_048_576), "glm-5.4");
    expect(await modelCatalogConfig(codexHome, hosted(1_048_576), "glm-5.4")).toEqual(config);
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

test("nothing is written where the plain setting is enough, the window is unknown, or Codex's own row is right", async () => {
    const codexHome = home();
    expect(await modelCatalogConfig(codexHome, hosted(200_000), "glm-5-turbo")).toEqual({});
    expect(await modelCatalogConfig(codexHome, hosted(), "glm-9")).toEqual({});
    expect(await modelCatalogConfig(codexHome, hosted(872_000), "relay/gpt-6-sol", cliShipping({ slug: "gpt-6-sol", input_modalities: ["text", "image"] }))).toEqual({});
    expect(await modelCatalogConfig(codexHome, hosted(872_000), "relay/gpt-6.3-astra", noCli)).toEqual({});
    expect(readdirSync(codexHome)).toEqual([]);
});

// OpenAI's own routes take audio, so Codex's row for GPT-6.3 Astra stands there; another provider's endpoint refuses it, and
// every later request of the thread with it (pingdotgg/t3code#54834).
test("one of OpenAI's models on another provider's endpoint keeps Codex's catalog, less audio; on OpenAI's own routes nothing is said", async () => {
    const cli = cliShipping({ slug: "gpt-6.3-astra", input_modalities: ["text", "image", "audio"], context_window: 272_000 }, { slug: "gpt-6-sol", input_modalities: ["text", "image"] });
    const config = await modelCatalogConfig(home(), hosted(872_000), "openai/gpt-6.3-astra", cli);
    expect(JSON.parse(readFileSync(String(config["model_catalog_json"]), "utf8"))).toEqual({
        models: [
            { slug: "gpt-6.3-astra", input_modalities: ["text", "image"], context_window: 272_000 },
            { slug: "gpt-6-sol", input_modalities: ["text", "image"] },
        ],
    });
    const plan: CodexCredential = { kind: "codex-endpoint", baseUrl: "http://127.0.0.1:8789", authToken: "translator" };
    expect(await modelCatalogConfig(home(), plan, "gpt-6.3-astra", cli)).toEqual({});
    expect(await modelCatalogConfig(home(), { kind: "container" }, "gpt-6.3-astra", cli)).toEqual({});
});

test("a text-only model inside the window Codex assumes still gets a row, since Codex sends any unknown model pictures", async () => {
    const small: CodexCredential = { kind: "codex-endpoint", baseUrl: "https://api.deepseek.com", authToken: "fixture", hosted: { id: "intentic-endpoint-work", path: "", acceptsImages: false } };
    const config = await modelCatalogConfig(home(), small, "deepseek-mini");
    expect(JSON.parse(readFileSync(String(config["model_catalog_json"]), "utf8"))).toMatchObject({ models: [{ slug: "deepseek-mini", input_modalities: ["text"], context_window: 272_000 }] });
});

test("a wide text-only model is not advertised to Codex as accepting pictures", async () => {
    const credential: CodexCredential = {
        kind: "codex-endpoint",
        baseUrl: "https://api.deepseek.com",
        authToken: "fixture",
        hosted: { id: "intentic-endpoint-work", path: "", contextWindow: 1_048_576, acceptsImages: false, efforts: ["low", "high", "max"] },
    };
    const config = await modelCatalogConfig(home(), credential, "deepseek-v4-pro");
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
