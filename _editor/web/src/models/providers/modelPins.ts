import type { ModelChoice } from "@intentic/sandbox-contract/models/model-pins";
import { accessKnown, providerReady } from "./access";
import { modelLabelFor, providerDisplayLabel } from "./providerCatalog";
import { shortModelLabel } from "./shortModelLabel";

// Naming a stored pin, shared by the settings rows that keep one (Quick model, Agent runs, the automatic tier's
// cheaper model): all draw the list the user wrote, not the resolved one. A pin whose account is disconnected
// stays visible, greyed, rather than disappearing, so this describes what the resolver has already discarded.

// What a resolved choice is called, provider included: a label like "GPT-OSS 120B" doesn't name its vendor, and
// the account a click spends is the point. The provider leads, so the model's own brand word is not said twice.
export const modelChoiceLabel = (choice: ModelChoice): string => `${providerDisplayLabel(choice.provider)} · ${shortModelLabel(modelLabelFor(choice.provider, choice.model))}`;

export interface DescribedPin {
    readonly choice: ModelChoice | undefined;
    readonly label: string;
    readonly ready: boolean;
}

// One entry of a stored list: the parsed pair when the list's own shape yielded one, raw text otherwise (two lists
// store `provider:model` keys, one stores full pins). A key that fails to parse still gets a row. Ready until the
// sandbox's accounts have been read (access.ts `accessKnown`): an account nobody has looked at yet is no evidence of a
// missing one, and every pin said "Not connected" in warning ink while the sandbox woke, then dropped it (2026-12-03).
export const describePin = (choice: ModelChoice | undefined, raw: string): DescribedPin =>
    choice === undefined
        ? { choice: undefined, label: raw, ready: false }
        : { choice, label: modelChoiceLabel(choice), ready: !accessKnown.value || providerReady(choice.provider) };
