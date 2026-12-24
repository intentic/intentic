import type { SenderRule } from "@intentic/sandbox-contract/schemas/automations";
import { unwatchedPick } from "@intentic/sandbox-contract/schemas/roles";

// One row of who may talk to a listener, as typed: ids and groups as comma-separated text split only at save, like
// `allowedTools`; a blank `actsAs` is no role, the full toolbox reaching no account, exactly as the automation's own.
export interface SenderRuleDraft {
    label: string;
    ids: string;
    groups: string;
    actsAs: string;
    runAs: string;
    requireApproval: boolean;
}

export const emptySenderRule = (): SenderRuleDraft => ({ label: ``, ids: ``, groups: ``, actsAs: ``, runAs: ``, requireApproval: false });

// Comma- or newline-separated ids as a list; the same split `allowedTools` uses. Exported so the picker that adds a
// person to a rule reads the row exactly as the save will.
export const splitIds = (typed: string): string[] =>
    typed
        .split(/[\n,]/)
        .map((id) => id.trim())
        .filter((id) => id !== ``);

export const ruleDraftOf = (rule: SenderRule): SenderRuleDraft => ({
    label: rule.label ?? ``,
    ids: (rule.ids ?? []).join(`, `),
    groups: (rule.groups ?? []).join(`, `),
    actsAs: unwatchedPick(rule.actsAs) ?? ``,
    runAs: rule.runAs ?? ``,
    requireApproval: rule.requireApproval === true,
});

// The stored rule: every blank field absent rather than empty, so an unchanged edit round-trips to the same record.
export const ruleOf = (draft: SenderRuleDraft): SenderRule => {
    const ids = splitIds(draft.ids);
    const groups = splitIds(draft.groups);
    return {
        ...(draft.label.trim() !== `` ? { label: draft.label.trim() } : {}),
        ...(ids.length > 0 ? { ids } : {}),
        ...(groups.length > 0 ? { groups } : {}),
        ...(draft.actsAs !== `` ? { actsAs: draft.actsAs } : {}),
        ...(draft.runAs !== `` ? { runAs: draft.runAs } : {}),
        ...(draft.requireApproval ? { requireApproval: true } : {}),
    };
};
