import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { writeFileAtomic } from "@intentic/base/fs";
import type { CodexCredential } from "../../../agent/providers/agent-request.js";
import type { JsonValue } from "../codex-app-server.js";
import { isCodexModel } from "../codex-models.js";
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

/**
 * The config that gives a hosted model its whole window, where that is more than Codex allows a model it does not know;
 * empty where `model_context_window` says it already, and for a model of OpenAI's own, whose row Codex holds. The row is a
 * file under CODEX_HOME, named by its content, so turns on one model share it and none rewrites another's.
 */
export const wideWindowConfig = async (codexHome: string, credential: CodexCredential, model: string | undefined): Promise<Readonly<Record<string, JsonValue>>> => {
    const hosted = credential.kind === "codex-endpoint" ? credential.hosted : undefined;
    const window = hosted?.contextWindow;
    if (model === undefined || window === undefined || window <= UNKNOWN_MODEL_CEILING || isCodexModel(model.split("/").at(-1) ?? model)) {
        return {};
    }
    const text = JSON.stringify({ models: [modelRow(model, window, hosted?.acceptsImages, hosted?.efforts)] });
    const dir = join(codexHome, "model-rows");
    const path = join(dir, `${createHash("sha256").update(text).digest("hex").slice(0, 16)}.json`);
    await mkdir(dir, { recursive: true });
    await writeFileAtomic(path, text, 0o600);
    return { model_catalog_json: path };
};
