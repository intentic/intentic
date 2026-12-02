import type { AdmissionPolicy, AdmissionRule } from "@intentic/sandbox-contract/schemas/command-admission";
import { effectiveActionRule, type OutwardAction, outwardActionService } from "@intentic/sandbox-contract/schemas/data-protection";
import { type GuardrailRule, type Guardrails, parseGuardrailItemKey } from "@intentic/sandbox-contract/schemas/guardrails";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import type { PickerOption } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";

// What the agent may do out in the world without a person saying yes, one row per service, each answered in the guardrails
// document as an item of `outward.actions` (`<service>.*`, or `<service>.<type>` for one action set apart); and whether
// work the owner's own setup started may run at all (`settings.admission`). Both could only be tightened through the
// public-office preset on Data protection until 2026-10-16. The services' rules moved from settings.json's `actionRules`
// to the guardrails document on 2026-12-02, where the agent cannot write; a rule left in settings.json only tightens.

// (2026-11-25) The actions a daemon from before `GET /settings/outward-actions` gated, by the extension that brings each
// service: that daemon held its own fixed list and offered a service while the extension was switched on. Only for such
// a daemon (docs/architecture/app-plane.md, older daemons); a newer one serves what its enabled extensions declare.
const LEGACY_ACTIONS: readonly (readonly [extension: string, keys: readonly string[]])[] = [
    [`intentic.discord`, [`discord.message.send`, `discord.reaction.add`]],
    [`intentic.slack`, [`slack.message.send`, `slack.message.edit`, `slack.reaction.add`, `slack.reaction.remove`]],
    [`intentic.telegram`, [`telegram.message.send`, `telegram.message.edit`, `telegram.reaction.add`]],
    [`intentic.whatsapp`, [`whatsapp.message.send`]],
    [`intentic.imap`, [`imap.message.send`]],
    [`intentic.microsoft-365`, [`microsoft365.mail.send`, `microsoft365.calendar.write`, `microsoft365.files.upload`]],
    [
        `intentic.e-urzad`,
        [
            `ezdrp.document.register-incoming`,
            `ezdrp.document.register-outgoing`,
            `ezdrp.case.attach-draft`,
            `edoreczenia.delivery.send`,
            `edoreczenia.delivery.open`,
        ],
    ],
];

/** What an older daemon offered: its fixed list, for the extensions switched on. */
export const legacyOutwardActions = (enabled: ReadonlySet<string>): readonly OutwardAction[] =>
    LEGACY_ACTIONS.flatMap(([extension, keys]) => (enabled.has(extension) ? keys.map((key) => ({ key, extension })) : []));

type ActionRules = SandboxSettings["actionRules"];

export interface ServiceRow {
    readonly service: string;
    /** The actions it covers, in the order they were declared; empty for a service known only by an answer for all of it. */
    readonly keys: readonly string[];
}

// Starting subagents (`agents.spawn`, and a provider's own `agents.spawn.<provider>`) is a use case of its own, never a row.
const SPAWN_SERVICE = `agents`;
const WILDCARD = `.*`;

const grouped = (keys: Iterable<string>): Map<string, string[]> => {
    const byService = new Map<string, string[]>();
    for (const key of keys) {
        const service = outwardActionService(key);
        const held = byService.get(service) ?? [];
        if (service !== SPAWN_SERVICE && !held.includes(key)) {
            byService.set(service, key.endsWith(WILDCARD) ? held : [...held, key]);
        }
    }
    return byService;
};

/** What the guardrails document answers per outward action or service: its item keys under `outward.actions`, unprefixed. */
export const outwardItems = (items: Readonly<Guardrails[`items`]>): Readonly<Record<string, GuardrailRule>> =>
    Object.fromEntries(
        Object.entries(items).flatMap(([key, rule]) => {
            const parsed = parseGuardrailItemKey(key);
            return parsed?.useCase === `outward.actions` ? [[parsed.item, rule]] : [];
        }),
    );

/**
 * One row per service the enabled extensions declare actions for (`offered`, as the daemon serves them), then one per
 * service an answer still names (`named`: the guardrails document's items, and a rule left in the workspace's settings,
 * which the gate still reads to tighten): an answer outlives the extension it was given for.
 */
export const serviceRows = (offered: readonly OutwardAction[], named: Iterable<string>): readonly ServiceRow[] => {
    const byService = grouped(offered.map((action) => action.key));
    for (const [service, keys] of grouped(named)) {
        if (!byService.has(service)) {
            byService.set(service, keys);
        }
    }
    return [...byService].map(([service, keys]) => ({ service, keys }));
};

/** The guardrails item that answers for every action of a service. */
export const serviceItem = (row: Pick<ServiceRow, "service">): string => `${row.service}${WILDCARD}`;

/** The actions of a service given an answer of their own, apart from the service's, each with it. */
export const apartActions = (
    items: Readonly<Record<string, GuardrailRule>>,
    row: Pick<ServiceRow, "keys">,
): readonly { readonly key: string; readonly rule: GuardrailRule }[] =>
    row.keys.flatMap((key) => {
        const rule = items[key];
        return rule === undefined ? [] : [{ key, rule }];
    });

/**
 * The stricter rules a service still has in the workspace's settings (settings.json `actionRules`, the only place they
 * lived until 2026-12-02). The agent can write that file, so the gate reads them to tighten and never to loosen; the
 * row says which still hold, since an Allow here would not reach them.
 */
export const settingsHolds = (rules: Readonly<ActionRules>, row: ServiceRow): readonly { readonly key: string; readonly rule: AdmissionRule }[] => {
    const keys = row.keys.length > 0 ? row.keys : [serviceItem(row)];
    return keys.flatMap((key) => {
        const rule = key.endsWith(WILDCARD) ? rules[key] : effectiveActionRule(rules, key);
        return rule === undefined || rule === `allow` ? [] : [{ key, rule }];
    });
};

const ruleOptions = (): readonly PickerOption<AdmissionRule>[] => [
    { value: `allow`, label: t(`sandbox.guardrails.rule.allow`), icon: `check-circle` },
    { value: `hold`, label: t(`sandbox.guardrails.rule.hold`), icon: `lock` },
    { value: `deny`, label: t(`sandbox.guardrails.rule.deny`), icon: `times` },
];

// Work the owner's own setup starts: the ones the owner wired up, then the box's own: a clock, the workspace's own events,
// and a CI workflow, which takes no hold (a runner would time out waiting). What a stranger can start (a visitor, a bug
// report, a contact request) is the guardrails' `outside.strangers` since 2026-12-02, and not a row here.
export const ADMISSION_KEYS = [
    `listener`,
    `event`,
    `schedule`,
    `workspace`,
    `workflow`,
] as const satisfies readonly (keyof AdmissionPolicy)[];
export type AdmissionKey = (typeof ADMISSION_KEYS)[number];

export const admissionOptions = (key: AdmissionKey): readonly PickerOption<AdmissionRule>[] =>
    key === `workflow` ? ruleOptions().filter((option) => option.value !== `hold`) : ruleOptions();
