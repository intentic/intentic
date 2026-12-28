import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "@intentic/base/fs";
import { parseJsonOr } from "@intentic/base/json";
import { z } from "zod";
import type { CodexCredential, CodexHostedProvider } from "../../../agent/providers/agent-request.js";
import { runCheck } from "../../../workload/run-check.js";
import type { JsonValue } from "../codex-app-server.js";
import { codexBaseEnv } from "../codex-config.js";
import { isCodexModel } from "../codex-models.js";
import { codexBinary } from "../codex-path.js";
import { UNKNOWN_MODEL_PROMPT } from "./codex-unknown-model-prompt.js";

// The window Codex gives a model outside its own catalog, and the most `model_context_window` can raise it to: told
// 1,048,576 for GLM-5.4, codex-cli 0.179 still counted 258,400 (95% of this) and compacted by it. Only a model row of its
// own says more, which is how Z.ai sets its models up for Codex too (docs.z.ai/devpack/tool/codex).
const UNKNOWN_MODEL_CEILING = 272_000;

// Keep Codex's fallback tools and prompt. Use the window, image support and reasoning levels the endpoint published.
const modelRow = (slug: string, window: number, acceptsImages = true, efforts: readonly string[] = []) => ({
    slug,
    display_name: slug,
    description: null,
    supported_reasoning_levels: efforts.map((effort) => ({ effort, description: effort })),
    shell_type: "default",
    visibility: "none",
    supported_in_api: true,
    priority: 99,
    availability_nux: null,
    upgrade: null,
    base_instructions: UNKNOWN_MODEL_PROMPT,
    // DeepSeek accepts the reasoning object for effort but generates no summary.
    supports_reasoning_summaries: efforts.length > 0,
    default_reasoning_summary: efforts.length > 0 ? "none" : "auto",
    support_verbosity: false,
    default_verbosity: null,
    apply_patch_tool_type: null,
    truncation_policy: { mode: "bytes", limit: 10_000 },
    supports_parallel_tool_calls: false,
    context_window: window,
    max_context_window: window,
    effective_context_window_percent: 95,
    experimental_supported_tools: [],
    input_modalities: acceptsImages ? ["text", "image"] : ["text"],
});

// Codex's own catalog as the installed CLI ships it; only the modalities are read, every other field passes through.
const BundledCatalogSchema = z.looseObject({ models: z.array(z.looseObject({ slug: z.string(), input_modalities: z.array(z.string()).optional() })) });
type BundledCatalog = z.infer<typeof BundledCatalogSchema>;

const CATALOG_TIMEOUT_MS = 5_000;
// The catalog is about 1 MB; one cut short would not parse, and is read as none.
const CATALOG_MAX_BYTES = 32 * 1024 * 1024;

// Read per turn that needs it (about 40 ms), not kept: an engine update swaps the CLI, and its catalog, under a running
// daemon. Undefined where the CLI will not say, which leaves the turn on Codex's own rows.
const bundledCatalog = async (codexHome: string, binaryPath: () => Promise<string | undefined>): Promise<BundledCatalog | undefined> => {
    const binary = await binaryPath();
    if (binary === undefined) {
        return undefined;
    }
    const printed = await runCheck({
        argv: [binary, "debug", "models", "--bundled"],
        env: { ...codexBaseEnv(), CODEX_HOME: codexHome },
        timeoutMs: CATALOG_TIMEOUT_MS,
        workload: { class: "command" },
        kind: "probe",
        captureBytes: CATALOG_MAX_BYTES,
    });
    return printed.exitCode === 0 ? BundledCatalogSchema.safeParse(parseJsonOr(printed.stdout, undefined)).data : undefined;
};

/* AUDIO ONLY WHERE OPENAI SERVES THE MODEL. Codex's row for GPT-6.3 Astra takes audio, so a tool that returns a recording
   (code mode's `audio()`, an MCP server's audio block) puts it in the thread, and Codex sends it whatever endpoint the
   thread is on. One that takes no audio refuses that request and, the recording being in the history, every later one of
   the thread (pingdotgg/t3code#54834). Off the row, Codex hands the model a line of text in the recording's place. No
   endpoint's catalog read here says it takes audio, so no hosted route is sent any. */
const withoutAudio = (catalog: BundledCatalog): BundledCatalog | undefined =>
    catalog.models.some((row) => row.input_modalities?.includes("audio") === true)
        ? {
              ...catalog,
              models: catalog.models.map((row) =>
                  row.input_modalities === undefined ? row : { ...row, input_modalities: row.input_modalities.filter((modality) => modality !== "audio") },
              ),
          }
        : undefined;

// What Codex has to be told of a hosted model, as a catalog standing in for its own; undefined where its own reading of
// the model is right. One of OpenAI's own keeps Codex's row, less audio. Any other gets a row of its own where its window
// is more than Codex allows a model it does not know, or where it takes no pictures, which Codex assumes every one does.
const hostedCatalog = async (
    codexHome: string,
    hosted: CodexHostedProvider,
    model: string,
    binaryPath: () => Promise<string | undefined>,
): Promise<object | undefined> => {
    if (isCodexModel(model.split("/").at(-1) ?? model)) {
        const bundled = await bundledCatalog(codexHome, binaryPath);
        return bundled === undefined ? undefined : withoutAudio(bundled);
    }
    const window = hosted.contextWindow ?? UNKNOWN_MODEL_CEILING;
    return window > UNKNOWN_MODEL_CEILING || hosted.acceptsImages === false ? { models: [modelRow(model, window, hosted.acceptsImages, hosted.efforts)] } : undefined;
};

/**
 * The config that tells Codex what a hosted model takes, where Codex's own reading of it is wrong (hostedCatalog); empty
 * otherwise, and on OpenAI's own routes. The catalog is a file under CODEX_HOME, named by its content, so turns on one
 * model share it and none rewrites another's.
 */
export const modelCatalogConfig = async (
    codexHome: string,
    credential: CodexCredential,
    model: string | undefined,
    binaryPath: () => Promise<string | undefined> = codexBinary,
): Promise<Readonly<Record<string, JsonValue>>> => {
    const hosted = credential.kind === "codex-endpoint" ? credential.hosted : undefined;
    const catalog = hosted === undefined || model === undefined ? undefined : await hostedCatalog(codexHome, hosted, model, binaryPath);
    if (catalog === undefined) {
        return {};
    }
    const text = JSON.stringify(catalog);
    const dir = join(codexHome, "model-rows");
    const path = join(dir, `${createHash("sha256").update(text).digest("hex").slice(0, 16)}.json`);
    await mkdir(dir, { recursive: true });
    await writeFileAtomic(path, text, 0o600);
    return { model_catalog_json: path };
};
