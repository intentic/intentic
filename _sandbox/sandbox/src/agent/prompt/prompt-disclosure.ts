import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { PromptBase, PromptSection, PromptSectionSource, SystemPromptDisclosure } from "@intentic/sandbox-contract/schemas/system-prompt";
import type { SystemPromptMode } from "@intentic/sandbox-contract/schemas/settings";
import { ROLE_NOTE_HEADER, ROLE_NOTE_TITLE } from "../../roles/roles.js";
import { tmuxRunEnabled } from "../tools/agent-terminals.js";
import { intenticSystemPrompt } from "./intentic-prompt.js";
import { presetSystemPrompt } from "./preset-prompt.js";
import { GUIDANCE_HEADER, GUIDANCE_TITLE } from "./guidance.js";
import { harnessGuidance, type PromptRequest, promptInputOf, terminalMounted } from "./system-prompt.js";
import { MEMORY_NOTE_HEADER, MEMORY_NOTE_TITLE } from "../../sessions/vocabulary/prompt-envelope.js";

// Read off the request the adapter was handed, never recomposed from settings: what was sent, not what would be now.

// Each piece is found by the header it opens with, the same anchors sessions/vocabulary/prompt-envelope.ts splits at.
const APPENDED: readonly { readonly header: string; readonly title: string; readonly source: PromptSectionSource }[] = [
    { header: GUIDANCE_HEADER, title: GUIDANCE_TITLE, source: "guidance" },
    { header: ROLE_NOTE_HEADER, title: ROLE_NOTE_TITLE, source: "role" },
    { header: MEMORY_NOTE_HEADER, title: MEMORY_NOTE_TITLE, source: "memory" },
];

// A header counts only at the start of a line.
const marksIn = (append: string): { readonly at: number; readonly title: string; readonly source: PromptSectionSource }[] =>
    APPENDED.flatMap(({ header, title, source }) => {
        const at = append.indexOf(header);
        return at === -1 || (at > 0 && append[at - 1] !== "\n") ? [] : [{ at, title, source }];
    }).toSorted((left, right) => left.at - right.at);

// Only `claude-code` takes a base from here; every other runtime keeps its own.
const baseOf = (capabilities: AgentCapabilities, request: PromptRequest, mode: SystemPromptMode, own: string, replaced: boolean): PromptBase => {
    if (replaced) {
        // `trimmed`, not `custom`, for text the owner never wrote.
        return { kind: mode === "custom" ? "custom" : "trimmed", text: own };
    }
    if (capabilities.runtime !== "claude-code") {
        return { kind: "runtime" };
    }
    // Text is filled in on read (withBaseText), from a probe of the installed CLI for the model the turn ran on.
    return { kind: mode === "claude" ? "claude" : "intentic", ...(request.spec.model === undefined ? {} : { model: request.spec.model }) };
};

export interface DisclosureInput {
    readonly capabilities: AgentCapabilities;
    readonly request: PromptRequest;
    // Epoch ms of the turn this was composed for.
    readonly at: number;
}

// The owner's text under `custom`, or the lean prompt (context-trim.ts: a small window, a lean profile), stands in the base's place.
const baseReplaced = (request: PromptRequest, mode: SystemPromptMode): boolean => mode === "custom" || request.spec.contextTrim?.base === true;

// The Claude Code loop composes its guidance outside the append (harnessGuidance); unheaded append text is also ours.
const guidanceOf = ({ capabilities, request }: DisclosureInput, leading: string, replaced: boolean): string =>
    replaced
        ? ""
        : [
              ...(capabilities.runtime === "claude-code"
                  ? harnessGuidance({ ...promptInputOf(request, terminalMounted(tmuxRunEnabled(), request.spec.harnessProfile)), append: undefined })
                  : []),
              ...(leading === "" ? [] : [leading]),
          ].join("\n\n");

export const promptDisclosure = (input: DisclosureInput): SystemPromptDisclosure => {
    const { capabilities, request, at } = input;
    const mode = request.spec.systemPromptMode ?? "intentic";
    const replaced = baseReplaced(request, mode);
    // A replaced base on a replacing runtime carries the composition in the prompt itself, not the append.
    const append = (replaced ? request.spec.systemPrompt : undefined) ?? request.spec.systemAppend ?? "";
    const marks = marksIn(append);
    // Ahead of the first titled piece: the replacing prompt where there is one.
    const leading = append.slice(0, marks[0]?.at).trim();
    const base = baseOf(capabilities, request, mode, leading, replaced);
    const guidance = guidanceOf(input, leading, replaced);
    const sections: PromptSection[] = [
        ...(guidance === "" ? [] : [{ source: "guidance" as const, title: GUIDANCE_TITLE, text: guidance }]),
        ...marks.map(({ at: from, title, source }, index) => ({ source, title, text: append.slice(from, marks[index + 1]?.at).trim() })),
    ];
    return { at, runtime: capabilities.runtime, mode, base, sections };
};

/** The guidance block's length as the request carries it, read the way the disclosure finds it, for the lean
 *  experiment's stamp (run/decide/experiments.ts guidanceLean). Undefined where no block is in the system prompt: a
 *  window that trimmed it, a custom prompt, a runtime that takes it as an opening note. */
export const guidanceCharsOf = (capabilities: AgentCapabilities, request: PromptRequest): number | undefined =>
    promptDisclosure({ capabilities, request, at: 0 }).sections.find((section) => section.source === "guidance")?.text.length;

// Fetched only when a reader opens one; nothing for a runtime that keeps its prompt to itself.
export const withBaseText = async (disclosure: SystemPromptDisclosure, cwd: string): Promise<SystemPromptDisclosure> => {
    const { kind, model } = disclosure.base;
    if (kind !== "intentic" && kind !== "claude") {
        return disclosure;
    }
    const read = kind === "intentic" ? intenticSystemPrompt : presetSystemPrompt;
    const base = await read(cwd, model).catch(() => undefined);
    return base === undefined ? disclosure : { ...disclosure, base: { ...disclosure.base, text: base.text } };
};

/** A conversation's recorded system prompt with its base's own text, as GET /agents/{id}/system-prompt answers it: what a
 *  fleet door puts in a conversation's bundle. */
export const recordedPromptReader =
    (record: { readonly of: (id: string) => Promise<SystemPromptDisclosure | undefined> }, cwd: string) =>
    async (id: string): Promise<SystemPromptDisclosure | undefined> => {
        const recorded = await record.of(id);
        return recorded === undefined ? undefined : await withBaseText(recorded, cwd);
    };
