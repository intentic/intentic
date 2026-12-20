import { AUDIT_RETENTION_DAYS_PUBLIC_OFFICE, effectiveActionRule, type OutwardAction, type RetentionSettings } from "@intentic/sandbox-contract/schemas/data-protection";
import { type AdmissionPolicy, type AdmissionRule, AdmissionRuleSchema } from "@intentic/sandbox-contract/schemas/command-admission";
import type { PresetApplyResult, PresetGroup, PresetItem, PresetValue } from "@intentic/sandbox-contract/schemas/compliance";
import type { Guardrails, GuardrailUseCase } from "@intentic/sandbox-contract/schemas/guardrails";
import type { PrivacyShieldPolicy } from "@intentic/sandbox-contract/schemas/privacy";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { judgeModeOf } from "../guardrails/guardrail-gates.js";
import { admissionOf, loosestAnswer, ruleOfAdmission, tightenUseCase } from "./guardrail-items.js";

// The public-office preset: the stricter settings an office under GDPR, KRI and the AI Act switches on, one item each,
// so the owner picks which. The preset is never applied without being named; restore points already use its
// thirty-day period by default, converted documents its thirty and raw command output a shorter fourteen (an item
// proposes what is there when that is already stricter), while the other measures wait for the owner.
//
// No item ever loosens anything. Where the sandbox is already stricter than the preset (an action already refused, a
// shorter retention, a longer audit trail) the item proposes what is there, so applying the whole preset to a stricter
// sandbox changes nothing.
//
// (2026-12-02) Three of its measures are the owner's guardrails now (docs/architecture/guardrails.md), not settings.json:
// the safety judge (`sandbox.commands`), what strangers start (`outside.strangers`) and starting a subagent after outside
// content (`agents.spawnAfterOutside`). Their items read and write the guardrails document, each under the id it had
// (an id is what an applied preset, a pin's drift and the page's words are filed under); the three admission keys for
// strangers became the one item `admission.strangers`, since one answer covers them.

export interface PresetState {
    readonly settings: SandboxSettings;
    readonly privacy: PrivacyShieldPolicy;
    // The owner's guardrails, as the daemon reads them.
    readonly guardrails: Guardrails;
    // Whether a local named-entity model is installed; `names: model` without one is the dictionary alone.
    readonly nameModel: boolean;
    // Every outward action the action rules can hold here (publicOfficeActionKeys): one preset item each.
    readonly actionKeys: readonly string[];
}

// What a retention of zero means (keep forever) makes "shorter" the wrong comparison for it: zero is the longest.
export const PUBLIC_OFFICE_RETENTION: RetentionSettings = {
    transcriptDays: 90,
    restorePointKeepDays: 30,
    privacyVaultDays: 90,
    cacheKeepDays: 30,
    rawOutputKeepDays: 30,
};

// Every outward action the action rules gate: the ones the enabled extensions declare (capabilities/broker/outward-actions.ts).
// The preset holds all of them, and starting a subagent beside them (SPAWN_ITEM).
export const publicOfficeActionKeys = (offered: readonly OutwardAction[]): string[] => offered.map((action) => action.key);

// Work started from outside the sandbox that settings.json's admission policy holds: a webhook, a team-chat message. A
// clock (`schedule`) and the workspace's own files are the office's own doing, and `workflow` takes no hold (a CI runner
// would time out waiting). What strangers start (a visitor's web chat, a bug report, another sandbox's contact request)
// is the guardrails' `outside.strangers`, the item STRANGERS_ITEM.
export const PUBLIC_OFFICE_ADMISSION_KEYS = ["event", "listener"] as const satisfies readonly (keyof AdmissionPolicy)[];

// The guardrail-backed items' ids, kept from when each was a settings key.
const SPAWN_ITEM = "actionRules.agents.spawn";
const STRANGERS_ITEM = "admission.strangers";
const JUDGE_ITEM = "commandJudge";

const STRICTNESS = { allow: 0, hold: 1, deny: 2 } as const satisfies Record<AdmissionRule, number>;
const stricter = (current: AdmissionRule, wanted: AdmissionRule): AdmissionRule => (STRICTNESS[current] >= STRICTNESS[wanted] ? current : wanted);

const shorterRetention = (current: number, wanted: number): number => (current > 0 && current < wanted ? current : wanted);

interface Draft {
    settings: SandboxSettings;
    privacy: PrivacyShieldPolicy;
    guardrails: Guardrails;
}

// Which document an item writes: settings.json, the privacy shield's policy, or the owner's guardrails.
export type PresetDocument = keyof Draft;

interface PresetEntry {
    readonly id: string;
    readonly group: PresetGroup;
    readonly document: PresetDocument;
    readonly owner: boolean;
    readonly current: (state: PresetState) => PresetValue;
    readonly proposed: (state: PresetState) => PresetValue;
    readonly available?: (state: PresetState) => boolean;
    readonly write: (draft: Draft, value: PresetValue) => void;
}

// The item's id is its measure's name, kept when the setting under it is renamed: an id is what an applied preset, a
// pin's drift and the page's words are filed under (restore points' is still `retention.restorePointDays`, converted
// documents' and raw output's `retention.cacheDays` and `retention.rawOutputDays`).
const retentionEntry = (key: keyof RetentionSettings, id = `retention.${key}`): PresetEntry => ({
    id,
    group: "retention",
    document: "settings",
    owner: false,
    current: ({ settings }) => settings.retention[key],
    proposed: ({ settings }) => shorterRetention(settings.retention[key], PUBLIC_OFFICE_RETENTION[key]),
    write: (draft, value) => {
        draft.settings = { ...draft.settings, retention: { ...draft.settings.retention, [key]: Number(value) } };
    },
});

const actionEntry = (key: string): PresetEntry => ({
    id: `actionRules.${key}`,
    group: "actions",
    document: "settings",
    owner: false,
    current: ({ settings }) => effectiveActionRule(settings.actionRules, key) ?? null,
    proposed: ({ settings }) => stricter(effectiveActionRule(settings.actionRules, key) ?? "allow", "hold"),
    write: (draft, value) => {
        draft.settings = { ...draft.settings, actionRules: { ...draft.settings.actionRules, [key]: AdmissionRuleSchema.parse(value) } };
    },
});

const admissionEntry = (key: (typeof PUBLIC_OFFICE_ADMISSION_KEYS)[number]): PresetEntry => ({
    id: `admission.${key}`,
    group: "admission",
    document: "settings",
    owner: false,
    current: ({ settings }) => settings.admission[key],
    proposed: ({ settings }) => stricter(settings.admission[key], "hold"),
    write: (draft, value) => {
        draft.settings = { ...draft.settings, admission: { ...draft.settings.admission, [key]: AdmissionRuleSchema.parse(value) } };
    },
});

// A use case of the owner's guardrails, in the admission policy's words (allow, hold, deny): what it answers at its
// loosest, an item set for it included, held at least, and written so that neither the use case nor any item of it is
// looser (guardrail-items.ts).
const guardrailEntry = (id: string, group: PresetGroup, useCase: GuardrailUseCase): PresetEntry => ({
    id,
    group,
    document: "guardrails",
    owner: false,
    current: ({ guardrails }) => admissionOf(loosestAnswer(guardrails, useCase)),
    proposed: ({ guardrails }) => stricter(admissionOf(loosestAnswer(guardrails, useCase)), "hold"),
    write: (draft, value) => {
        draft.guardrails = tightenUseCase(draft.guardrails, useCase, ruleOfAdmission(useCase, AdmissionRuleSchema.parse(value)));
    },
});

// The items before the action rules, which are one per declared action; TRAILING follows them.
const LEADING: readonly PresetEntry[] = [
    // The shield first: it is what keeps a citizen's data from a provider outside the EEA.
    {
        id: "privacy.mode",
        group: "privacy",
        document: "privacy",
        owner: true,
        current: ({ privacy }) => privacy.mode,
        proposed: () => "on",
        write: (draft) => {
            draft.privacy = { ...draft.privacy, mode: "on" };
        },
    },
    {
        id: "privacy.images",
        group: "privacy",
        document: "privacy",
        owner: true,
        current: ({ privacy }) => privacy.images,
        proposed: () => "mask",
        write: (draft) => {
            draft.privacy = { ...draft.privacy, images: "mask" };
        },
    },
    {
        id: "privacy.names",
        group: "privacy",
        document: "privacy",
        owner: true,
        current: ({ privacy }) => privacy.names,
        proposed: () => "model",
        // Without the model, `model` finds names by the dictionary alone, so offering it would promise what it can't do.
        available: ({ nameModel }) => nameModel,
        write: (draft) => {
            draft.privacy = { ...draft.privacy, names: "model" };
        },
    },
    retentionEntry("transcriptDays"),
    retentionEntry("restorePointKeepDays", "retention.restorePointDays"),
    retentionEntry("privacyVaultDays"),
    retentionEntry("cacheKeepDays", "retention.cacheDays"),
    retentionEntry("rawOutputKeepDays", "retention.rawOutputDays"),
    {
        id: "audit.retentionDays",
        group: "audit",
        document: "settings",
        owner: false,
        current: ({ settings }) => settings.audit.retentionDays,
        // Longer is the stricter direction for a log: KRI asks for two years, and more is never trimmed.
        proposed: ({ settings }) => Math.max(settings.audit.retentionDays, AUDIT_RETENTION_DAYS_PUBLIC_OFFICE),
        write: (draft, value) => {
            draft.settings = { ...draft.settings, audit: { ...draft.settings.audit, retentionDays: Number(value) } };
        },
    },
    {
        id: "audit.recordReads",
        group: "audit",
        document: "settings",
        owner: false,
        current: ({ settings }) => settings.audit.recordReads,
        proposed: () => true,
        write: (draft) => {
            draft.settings = { ...draft.settings, audit: { ...draft.settings.audit, recordReads: true } };
        },
    },
    {
        id: "productAnalytics",
        group: "analytics",
        document: "settings",
        owner: false,
        current: ({ settings }) => settings.productAnalytics,
        proposed: () => false,
        write: (draft) => {
            draft.settings = { ...draft.settings, productAnalytics: false };
        },
    },
    {
        id: "aiNotice.show",
        group: "notice",
        document: "settings",
        owner: false,
        current: ({ settings }) => settings.aiNotice.show,
        proposed: () => true,
        write: (draft) => {
            draft.settings = { ...draft.settings, aiNotice: { ...draft.settings.aiNotice, show: true } };
        },
    },
];

// Starting a subagent after outside content, then what starts work, then the safety judge, whose item speaks in the
// judge's own words (off, on): on while it reads a flagged command anywhere, which every answer but allow means.
const TRAILING: readonly PresetEntry[] = [
    guardrailEntry(SPAWN_ITEM, "actions", "agents.spawnAfterOutside"),
    ...PUBLIC_OFFICE_ADMISSION_KEYS.map(admissionEntry),
    guardrailEntry(STRANGERS_ITEM, "admission", "outside.strangers"),
    {
        id: JUDGE_ITEM,
        group: "judge",
        document: "guardrails",
        owner: false,
        current: ({ guardrails }) => judgeModeOf(loosestAnswer(guardrails, "sandbox.commands")),
        proposed: () => "on",
        write: (draft) => {
            draft.guardrails = tightenUseCase(draft.guardrails, "sandbox.commands", "ask");
        },
    },
];

// Every item, in preset order, for the outward actions in force.
const entriesOf = (actionKeys: readonly string[]): readonly PresetEntry[] => [...LEADING, ...actionKeys.map(actionEntry), ...TRAILING];

export const presetItemIds = (actionKeys: readonly string[]): readonly string[] => entriesOf(actionKeys).map((entry) => entry.id);

// The items an organisation pins by naming their groups (compliance/org-pins.ts), in preset order, by the document each
// writes, since each lives in its own file and is read through its own store.
export interface PinnedPresetItems {
    readonly settings: readonly string[];
    readonly privacy: readonly string[];
    readonly guardrails: readonly string[];
}
export const presetItemsOfGroups = (groups: readonly PresetGroup[], actionKeys: readonly string[]): PinnedPresetItems => {
    const named = entriesOf(actionKeys).filter((entry) => groups.includes(entry.group));
    const of = (document: PresetDocument) => named.filter((entry) => entry.document === document).map((entry) => entry.id);
    return { settings: of("settings"), privacy: of("privacy"), guardrails: of("guardrails") };
};

const itemOf = (entry: PresetEntry, state: PresetState): PresetItem => {
    const current = entry.current(state);
    const proposed = entry.proposed(state);
    return {
        id: entry.id,
        group: entry.group,
        current,
        proposed,
        changes: current !== proposed,
        available: entry.available?.(state) ?? true,
        owner: entry.owner,
    };
};

export const presetPreview = (state: PresetState): PresetItem[] => entriesOf(state.actionKeys).map((entry) => itemOf(entry, state));

export interface PresetOutcome extends PresetApplyResult {
    readonly settings: SandboxSettings;
    readonly privacy: PrivacyShieldPolicy;
    readonly guardrails: Guardrails;
    readonly settingsChanged: boolean;
    readonly privacyChanged: boolean;
    readonly guardrailsChanged: boolean;
}

// The named items applied to a copy of the state, the rest left alone. `owner` says whether the caller may change the
// privacy shield; the route floors at the owner, so a false here is a program's call (a test, a future maintainer door).
export const applyPreset = (state: PresetState, ids: readonly string[], owner: boolean): PresetOutcome => {
    const draft: Draft = { settings: state.settings, privacy: state.privacy, guardrails: state.guardrails };
    const applied: string[] = [];
    const skipped: PresetApplyResult["skipped"] = [];
    const changed = new Set<PresetDocument>();
    const entries = entriesOf(state.actionKeys);
    for (const id of new Set(ids)) {
        const entry = entries.find((candidate) => candidate.id === id);
        if (entry === undefined) {
            skipped.push({ id, reason: "unknown" });
            continue;
        }
        const item = itemOf(entry, state);
        if (!item.available) {
            skipped.push({ id, reason: "unavailable" });
        } else if (entry.owner && !owner) {
            skipped.push({ id, reason: "owner" });
        } else if (!item.changes) {
            skipped.push({ id, reason: "unchanged" });
        } else {
            entry.write(draft, item.proposed);
            applied.push(id);
            changed.add(entry.document);
        }
    }
    return {
        applied,
        skipped,
        ...draft,
        settingsChanged: changed.has("settings"),
        privacyChanged: changed.has("privacy"),
        guardrailsChanged: changed.has("guardrails"),
    };
};
