import { DEEPSEEK_ROOT } from "@intentic/sandbox-contract/models/key-providers";
import { mintedVariants } from "@intentic/sandbox-contract/models/provider-specs";
import { CLI_WIDE_WINDOW, windowEnv } from "./cli-window.js";

// What each GLM model takes in one request, off its own page (docs.z.ai/guides/llm, and docs.z.ai/devpack/tool/codex for
// the exact figure behind "1M"; read 2026-12-22), since /models lists ids alone. A model absent here is unknown, and each
// loop then assumes a window of its own.
const GLM_WINDOWS: ReadonlyMap<string, number> = new Map([
    ...["glm-5.4", "glm-5.3", "glm-5.3-flash", "glm-5.3-flashx", "glm-5.2"].map((id) => [id, 1_048_576] as const),
    ...["glm-5-turbo", "glm-5.1", "glm-5", "glm-4.7", "glm-4.6"].map((id) => [id, 200_000] as const),
]);

/** A GLM model's window by its id, however the id is cased; undefined for a model not listed above. */
export const glmWindow = (model: string): number | undefined => GLM_WINDOWS.get(model.toLowerCase());

// Z.ai's settings for Claude Code whatever the model (docs.z.ai/devpack/tool/claude, "Manual configuration", read
// 2026-12-22). Without the simple-prompt switch the CLI (2.1.353) sends a model it does not know its short tool
// descriptions, and its short prompt on a turn that keeps the CLI's own.
const GLM_CLI_ENV = {
    CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT: "0",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_TELEMETRY: "1",
    API_TIMEOUT_MS: "3000000",
} as const;

const isGlmHost = (baseUrl: string): boolean => (mintedVariants("zai") ?? []).some((variant) => variant.anthropicBase === baseUrl);

/** How Claude Code is set up for a model: the name it is given, and the env beside it. */
export interface ClaudeCodeSetup {
    readonly model: string;
    readonly env: Readonly<Record<string, string>>;
}

/**
 * Z.ai and DeepSeek use the CLI's [1m] suffix for wide models. The CLI strips it before sending requests.
 * The turn's own records keep the catalog id.
 */
export const claudeCodeSetup = (baseUrl: string, model: string): ClaudeCodeSetup => {
    // api-docs.deepseek.com/quick_start/agent_integrations/claude_code
    if (baseUrl === `${DEEPSEEK_ROOT}/anthropic` && (model === "deepseek-flash" || model === "deepseek-v4-pro")) {
        return { model: `${model}[1m]`, env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "786432" } };
    }
    if (!isGlmHost(baseUrl)) {
        return { model, env: {} };
    }
    const window = glmWindow(model);
    return { model: window !== undefined && window >= CLI_WIDE_WINDOW ? `${model}[1m]` : model, env: { ...GLM_CLI_ENV, ...windowEnv(window) } };
};
