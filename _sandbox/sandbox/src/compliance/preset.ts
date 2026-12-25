import { documentRule } from "@intentic/sandbox-contract/policy/guardrails/resolve";
import { AUDIT_RETENTION_DAYS_PUBLIC_OFFICE, type RetentionSettings } from "@intentic/sandbox-contract/schemas/data-protection";
import { type AdmissionRule, AdmissionRuleSchema, type OwnWakeSource } from "@intentic/sandbox-contract/schemas/command-admission";
import type { PresetApplyResult, PresetGroup, PresetItem, PresetValue } from "@intentic/sandbox-contract/schemas/compliance";
import type { Guardrails, GuardrailUseCase } from "@intentic/sandbox-contract/schemas/guardrails";
import type { PrivacyShieldPolicy } from "@intentic/sandbox-contract/schemas/privacy";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { judgeModeOf } from "../guardrails/guardrail-gates.js";
import { admissionOf, loosestAnswer, ruleOfAdmission, tightenItem, tightenUseCase } from "../guardrails/guardrail-floors.js";

// The public-office preset: the stricter settings an office under GDPR, KRI and the AI Act switches on, one item each,
// so the owner picks which. The preset is never applied without being named; restore points already use its
// thirty-day period by default, converted documents its thirty and raw command output a shorter fourteen (an item
// proposes what is there when that is already stricter), while the other measures wait for the owner.
//
// No item ever loosens anything. Where the sandbox is already stricter than the preset (an action already refused, a
// shorter retention, a longer audit trail) the item proposes what is there, so applying the whole preset to a stricter
// sandbox changes nothing.
//
// Whatever waits for a person is the owner's guardrails, never settings.json, which an agent writes: since 2026-12-02 the
// safety judge (`sandbox.commands`), what strangers start (`outside.strangers`) and starting a subagent after outside
// content (`agents.spawnAfterOutside`), and since 2026-12-24 each outward action (`outward.actions`) and what a webhook
// or a chat message starts (`work.starts`). Each item kept the id it had as a settings key (an id is what an applied
// preset, a pin's drift and the page's words are filed under); the three admission keys for strangers became the one item
// `admission.strangers`, since one answer covers them.

export interface PresetState extends PresetDocuments {
    // Whether a local named-entity model is installed; `names: model` without one is the dictionary alone.
    readonly nameModel: boolean;
    // Every outward action the guardrails can hold here, as the enabled extensions declare them
    // (capabilities/broker/outward-actions.ts): one preset item each, starting a subagent beside them.
    readonly actionKeys: readonly string[];
}

// What a retention of zero means (keep forever) makes "shorter" the wrong comparison for it: zero is the longest.
const PUBLIC_OFFICE_RETENTION: RetentionSettings = {
    transcriptDays: 90,
    restorePointKeepDays: 30,
    privacyVaultDays: 90,
    cacheKeepDays: 30,
    rawOutputKeepDays: 30,
    activityKeepDays: 90,
    screenshotKeepDays: 30,
    recordingKeepDays: 7,
    cameraFrameKeepDays: 7,
};

// Work the owner's own setup starts on word from outside: a webhook, a team-chat message. A
// clock (`schedule`) and the workspace's own files are the office's own doing, and `workflow` takes no hold (a CI runner
// would time out waiting). What strangers start (a visitor's web chat, a bug report, another sandbox's contact request)
// is the guardrails' `outside.strangers`, the item STRANGERS_ITEM.
export const PUBLIC_OFFICE_ADMISSION_KEYS = ["event", "listener"] as const satisfies readonly OwnWakeSource[];

const SPAWN_ITEM = "actionRules.agents.spawn";
const STRANGERS_ITEM = "admission.strangers";
const JUDGE_ITEM = "commandJudge";

const STRICTNESS = { allow: 0, hold: 1, deny: 2 } as const satisfies Record<AdmissionRule, number>;
const stricter = (current: AdmissionRule, wanted: AdmissionRule): AdmissionRule => (STRICTNESS[current] >= STRICTNESS[wanted] ? current : wanted);

const shorterRetention = (current: number, wanted: number): number => (current > 0 && current < wanted ? current : wanted);

// The documents an item reads and writes, each in its own file and its own store: settings.json, the privacy shield's
// policy and the owner's guardrails.
export interface PresetDocuments {
    readonly settings: SandboxSettings;
    readonly privacy: PrivacyShieldPolicy;
    // As the daemon reads them.
    readonly guardrails: Guardrails;
}
export type PresetDocument = keyof PresetDocuments;

type Draft = { -readonly [K in PresetDocument]: PresetDocuments[K] };

interface PresetEntry {
    readonly id: string;
    readonly group: PresetGroup;
    readonly document: PresetDocument;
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
    current: ({ settings }) => settings.retention[key],
    proposed: ({ settings }) => shorterRetention(settings.retention[key], PUBLIC_OFFICE_RETENTION[key]),
    write: (draft, value) => {
        draft.settings = { ...draft.settings, retention: { ...draft.settings.retention, [key]: Number(value) } };
    },
});

// An answer of the owner's guardrails, in the words allow, hold and deny: held at least.
const heldEntry = (
    id: string,
    group: PresetGroup,
    current: (guardrails: Guardrails) => AdmissionRule,
    tighten: (guardrails: Guardrails, rule: AdmissionRule) => Guardrails,
): PresetEntry => ({
    id,
    group,
    document: "guardrails",
    current: ({ guardrails }) => current(guardrails),
    proposed: ({ guardrails }) => stricter(current(guardrails), "hold"),
    write: (draft, value) => {
        draft.guardrails = tighten(draft.guardrails, AdmissionRuleSchema.parse(value));
    },
});

// One item of a use case (one outward action, one source of work).
const itemEntry = (id: string, group: PresetGroup, useCase: GuardrailUseCase, item: string): PresetEntry =>
    heldEntry(
        id,
        group,
        (guardrails) => admissionOf(documentRule(guardrails, useCase, item).rule),
        (guardrails, rule) => tightenItem(guardrails, useCase, item, ruleOfAdmission(useCase, rule, item)),
    );

// A whole use case: what it answers at its loosest, an item set for it included, and written so that neither the use case
// nor any item of it is looser (guardrails/guardrail-floors.ts).
const guardrailEntry = (id: string, group: PresetGroup, useCase: GuardrailUseCase): PresetEntry =>
    heldEntry(
        id,
        group,
        (guardrails) => admissionOf(loosestAnswer(guardrails, useCase)),
        (guardrails, rule) => tightenUseCase(guardrails, useCase, ruleOfAdmission(useCase, rule)),
    );

const privacyEntry = <K extends "mode" | "images" | "names">(key: K, proposed: PrivacyShieldPolicy[K]): PresetEntry => ({
    id: `privacy.${key}`,
    group: "privacy",
    document: "privacy",
    current: ({ privacy }) => privacy[key],
    proposed: () => proposed,
    write: (draft) => {
        draft.privacy = { ...draft.privacy, [key]: proposed };
    },
});

// The items before the outward actions, one per declared action; TRAILING follows them.
const LEADING: readonly PresetEntry[] = [
    // The shield first: it is what keeps a citizen's data from a provider outside the EEA.
    privacyEntry("mode", "on"),
    privacyEntry("images", "mask"),
    // Without the model, `model` finds names by the dictionary alone, so offering it would promise what it can't do.
    { ...privacyEntry("names", "model"), available: ({ nameModel }) => nameModel },
    retentionEntry("transcriptDays"),
    retentionEntry("restorePointKeepDays", "retention.restorePointDays"),
    retentionEntry("privacyVaultDays"),
    retentionEntry("cacheKeepDays", "retention.cacheDays"),
    retentionEntry("rawOutputKeepDays", "retention.rawOutputDays"),
    retentionEntry("activityKeepDays"),
    retentionEntry("screenshotKeepDays"),
    retentionEntry("recordingKeepDays"),
    retentionEntry("cameraFrameKeepDays"),
    {
        id: "audit.retentionDays",
        group: "audit",
        document: "settings",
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
    ...PUBLIC_OFFICE_ADMISSION_KEYS.map((source) => itemEntry(`admission.${source}`, "admission", "work.starts", source)),
    guardrailEntry(STRANGERS_ITEM, "admission", "outside.strangers"),
    {
        id: JUDGE_ITEM,
        group: "judge",
        document: "guardrails",
        current: ({ guardrails }) => judgeModeOf(loosestAnswer(guardrails, "sandbox.commands")),
        proposed: () => "on",
        write: (draft) => {
            draft.guardrails = tightenUseCase(draft.guardrails, "sandbox.commands", "ask");
        },
    },
];

// Every item, in preset order, for the outward actions in force.
const entriesOf = (actionKeys: readonly string[]): readonly PresetEntry[] => [
    ...LEADING,
    ...actionKeys.map((key) => itemEntry(`actionRules.${key}`, "actions", "outward.actions", key)),
    ...TRAILING,
];

// The items an organisation pins by naming their groups (compliance/org-pins.ts), in preset order, by the document each
// writes, since each lives in its own file and is read through its own store.
export const presetItemsOfGroups = (groups: readonly PresetGroup[], document: PresetDocument, actionKeys: readonly string[]): readonly string[] =>
    entriesOf(actionKeys).flatMap((entry) => (entry.document === document && groups.includes(entry.group) ? [entry.id] : []));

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
        // The shield is the owner's to change; the route floors there.
        owner: entry.document === "privacy",
    };
};

export const presetPreview = (state: PresetState): PresetItem[] => entriesOf(state.actionKeys).map((entry) => itemOf(entry, state));

interface PresetOutcome extends PresetApplyResult, PresetDocuments {
    // The documents the applied items wrote.
    readonly changed: ReadonlySet<PresetDocument>;
}

// The named items applied to a copy of the state, the rest left alone.
export const applyPreset = (state: PresetState, ids: readonly string[]): PresetOutcome => {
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
        changed,
    };
};
