import type { TurnSpec } from "../../agent/providers/agent-request.js";
import { opt } from "../../opt.js";
import type { CodexInstructions, JsonValue } from "./codex-app-server.js";
import { CODEX_IMAGE_DIR } from "./codex-image-artifacts.js";

// Where Codex's own pictures are to be looked for. Codex tells the model the file it saved under CODEX_HOME, which in
// a sandbox is the credentials folder: a subagent handed its parent that path (2026-12-14), while the daemon had already
// filed the same picture, by the same name, in the workspace (codex-agent.ts imageFrames). Said only on a turn whose
// image generation is on.
export const IMAGEGEN_NOTE = `Pictures you make with image generation are copied into the workspace as \`${CODEX_IMAGE_DIR}/<same file name>\`: name and use that path, never the one under CODEX_HOME.`;

// The daemon's additions, with the picture note after them on a turn that can draw.
const developer = (append: string | undefined, imageGeneration: boolean): string | undefined =>
    imageGeneration ? [append, IMAGEGEN_NOTE].filter((part) => part !== undefined && part !== "").join("\n\n") : append;

// The owner's standing instructions, as Codex takes them: the two first-class fields of thread/start and thread/resume
// (codex-cli 0.162), sent with every turn, so a resumed thread takes the current wording rather than its first.
// - baseInstructions replaces Codex's base prompt, the role model_instructions_file used to play through a file on disk
// - developerInstructions adds a developer message ahead of Codex's skills, leaving the base prompt alone
// An empty prompt is still legal and sent like any other, distinct from asking for nothing.
export const codexInstructions = (spec: Pick<TurnSpec, "systemPrompt" | "systemAppend">, imageGeneration: boolean): CodexInstructions => ({
    ...opt("base", spec.systemPrompt),
    ...opt("developer", developer(spec.systemAppend, imageGeneration)),
});

// Codex reads the workspace's AGENTS.md on its own, and the daemon already composes it into the developer instructions
// above (system-prompt.ts), so a byte budget of zero keeps the model from reading the owner's rules twice. CODEX_HOME's
// own AGENTS.md is a different file and still loads.
export const PROJECT_DOC_CONFIG = { project_doc_max_bytes: 0 } as const satisfies Readonly<Record<string, JsonValue>>;
