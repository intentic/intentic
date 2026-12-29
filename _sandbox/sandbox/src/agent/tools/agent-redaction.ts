import type { HookCallbackMatcher, HookEvent } from "@anthropic-ai/claude-agent-sdk";
import { errnoCode } from "@intentic/base/errors";
import { contextualEntries, maskValues, multilineParts, SECRET_VALUE_MIN } from "@intentic/output-cleaners/cleaners";
import { classifyCommand } from "@intentic/sandbox-contract/policy/command-classes";
import { maskCredentialMaterial } from "@intentic/sandbox-contract/policy/credential-material";
import { sealedSecretValues } from "../../seams/sealed-env.js";
import { type NamedSecret, secretReference, surfaceForms } from "../../secrets/secret-registry.js";
import { type Json, restoreStrings } from "../../privacy/gateway/protocols/walk.js";

// Masks every tool's PostToolUse output, not just Bash's, closing the gap where masking depended on how a value was
// fetched. Values mask to `{{secret:name}}`, not a blank, so a read-then-rewrite round-trips. A second, shape-based
// pass covers credential files the vault never stored, judged by the call's own input.

// The terminal filter's own floor and rule, so the two lanes mask the same: below it a value isn't distinctive enough to
// blank everywhere, and masks only where its context names a secret (output-cleaners' short-secrets.mjs).
const MIN_LENGTH = SECRET_VALUE_MIN;
const LINE_MASK = "***";

export interface MaskTarget {
    readonly target: string;
    readonly replacement: string;
    // Set on a value under the floor: masked only in a secret-like context, never split on wherever it stands.
    readonly name?: string;
    readonly contextual?: boolean;
}

const buildTargets = (secrets: readonly NamedSecret[], sealed: readonly string[]): readonly MaskTarget[] => {
    const byTarget = new Map<string, MaskTarget>();
    const add = (target: string, replacement: string): void => {
        const trimmed = target.trim();
        if (trimmed.length >= MIN_LENGTH && !byTarget.has(trimmed)) {
            byTarget.set(trimmed, { target: trimmed, replacement });
        }
    };
    for (const { name, value } of secrets) {
        // Derived from the trimmed value only, since encoding stored padding would register a target nothing produces.
        for (const form of surfaceForms(value.trim())) {
            add(form, secretReference(name));
        }
        for (const part of multilineParts(value)) {
            add(part, LINE_MASK);
        }
    }
    // The container's own keys, after the stored ones, so a value kept in both still reads as its reference: these stand
    // for nothing a command could spend.
    for (const value of sealed) {
        for (const form of surfaceForms(value)) {
            add(form, LINE_MASK);
        }
    }
    const short = contextualEntries(secrets, MIN_LENGTH, secretReference);
    return [...byTarget.values(), ...short].toSorted((a, b) => b.target.length - a.target.length);
};

let built:
    | { readonly secrets: readonly Pick<NamedSecret, "name" | "value">[]; readonly sealed: readonly string[]; readonly targets: readonly MaskTarget[] }
    | undefined;

// Masks to the reference in every surface form (escaped, encoded), not just raw. A multi-line credential's lines are
// also registered, but to the anonymous mask, since the reference would otherwise resolve to N copies. Longest first.
// Every tool result asks, and the stores change a few times a day: the same secrets are answered with the same list,
// which maskValues keeps its search by.
export const maskTargets = (secrets: readonly NamedSecret[]): readonly MaskTarget[] => {
    const last = built;
    const sealed = sealedSecretValues();
    const same =
        last !== undefined &&
        last.sealed === sealed &&
        last.secrets.length === secrets.length &&
        secrets.every(({ name, value }, at) => name === last.secrets[at]?.name && value === last.secrets[at]?.value);
    // Its own copy of what it was built from: held by reference, a list its owner added a secret to would be compared with
    // itself, and the new secret would reach the model.
    built = same ? last : { secrets: secrets.map(({ name, value }) => ({ name, value })), sealed, targets: buildTargets(secrets, sealed) };
    return built.targets;
};

// Names which stored secrets fall under the length floor, so they mask only in a secret-like context and reach the model
// in full anywhere else. Names only, never values, since this is read by things that log and the Secrets view.
export const unmaskableSecrets = (secrets: readonly NamedSecret[]): readonly string[] =>
    secrets
        .filter(({ value }) => value.trim().length < MIN_LENGTH)
        .map(({ name }) => name)
        .toSorted();

const maskString = (text: string, targets: readonly MaskTarget[]): string => maskValues(text, targets, secretReference);

// Gates the shape pass on the call's input, via the same classifier the command gate uses, not the output (shape
// inference on arbitrary text). An oversized field drops rather than truncates, read as ordinary.
const FIELD_MAX = 4096;

export const namesCredentialMaterial = (toolInput: unknown): boolean => {
    try {
        const asked = JSON.stringify(toolInput, (_key, value: unknown) => (typeof value === "string" && value.length > FIELD_MAX ? "" : value));
        // Locus is required by the classifier but changes nothing here: this is about a path, not a machine.
        return asked !== undefined && classifyCommand(asked, { locus: "sandbox" }).includes("secrets.access");
    } catch {
        // An input that won't serialize can't be read, and an unreadable input isn't evidence of a credential.
        return false;
    }
};

// Walks a result generically since its shape belongs to the tool (a string, `{file:{content}}`, an MCP array). Keys are
// left alone; returns the same reference when nothing matched, avoiding a copy on the common no-op case.
const mapStrings = (value: unknown, transform: (text: string) => string): unknown => {
    if (typeof value === "string") {
        return transform(value);
    }
    if (Array.isArray(value)) {
        const items = value.map((item) => mapStrings(item, transform));
        return items.some((item, index) => item !== value[index]) ? items : value;
    }
    if (value !== null && typeof value === "object") {
        const source = value as Record<string, unknown>;
        const entries = Object.entries(source).map(([key, item]) => [key, mapStrings(item, transform)] as const);
        return entries.some(([key, item]) => item !== source[key]) ? Object.fromEntries(entries) : value;
    }
    return value;
};

export const maskDeep = (value: unknown, targets: readonly MaskTarget[]): unknown => mapStrings(value, (text) => maskString(text, targets));

// The same over a value already parsed as JSON (a message an MCP server sent, mcp-remote.ts), its type kept; the same
// value back when nothing matched.
export const maskJson = (value: Json, targets: readonly MaskTarget[]): Json => restoreStrings(value, (text) => maskString(text, targets));

export const WITHHELD =
    "[intentic withheld this tool's output: the sandbox's secrets could not be read to mask it. Check the secrets stores (the sandbox's own secrets, the capability vault) and try again.]";

// Names what failed without quoting it: a message could carry a slice of the secrets file it choked on.
export const withheld = (error: unknown): string =>
    `${WITHHELD} (${errnoCode(error) ?? (error instanceof Error ? error.name : "unknown failure")})`;

export const redactionHooks = (secrets: () => Promise<readonly NamedSecret[]>): Partial<Record<HookEvent, HookCallbackMatcher[]>> => ({
    // No matcher: covers every tool, including ones nobody has written yet, rather than a remembered list.
    PostToolUse: [
        {
            hooks: [
                async (input) => {
                    if (input.hook_event_name !== "PostToolUse") {
                        return {};
                    }
                    // Guarded whole and failing closed: a result that could not be checked against the secrets is
                    // withheld, never shown as it came.
                    try {
                        const targets = maskTargets(await secrets());
                        // Exact pass first, so a stored value becomes its reference before the shape pass runs;
                        // reversed, the shape pass would blank a stored credential to `***` before it could keep its
                        // name.
                        const aimed = namesCredentialMaterial(input.tool_input);
                        if (targets.length === 0 && !aimed) {
                            return {};
                        }
                        const masked = mapStrings(input.tool_response, (text) => {
                            const valueMasked = maskString(text, targets);
                            return aimed ? maskCredentialMaterial(valueMasked) : valueMasked;
                        });
                        return masked === input.tool_response
                            ? {}
                            : { hookSpecificOutput: { hookEventName: "PostToolUse" as const, updatedToolOutput: masked } };
                    } catch (error) {
                        return { hookSpecificOutput: { hookEventName: "PostToolUse" as const, updatedToolOutput: withheld(error) } };
                    }
                },
            ],
        },
    ],
});
