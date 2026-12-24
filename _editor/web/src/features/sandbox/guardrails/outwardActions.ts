import { type OutwardAction, outwardActionService } from "@intentic/sandbox-contract/schemas/data-protection";
import { type GuardrailRule, type Guardrails, parseGuardrailItemKey } from "@intentic/sandbox-contract/schemas/guardrails";

// What the agent may do out in the world without a person saying yes, one row per service, each answered in the guardrails
// document as an item of `outward.actions` (`<service>.*`, or `<service>.<type>` for one action set apart).

// (2026-11-25) The actions a daemon from before `GET /settings/outward-actions` gated, by the extension that brings each
// service: that daemon held its own fixed list and offered a service while the extension was switched on. Only for such
// a daemon; a newer one serves what its enabled extensions declare.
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
 * service an answer still names (`named`: the guardrails document's items): an answer outlives the extension it was given for.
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
