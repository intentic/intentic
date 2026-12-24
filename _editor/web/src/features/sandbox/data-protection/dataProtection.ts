import {
    DATA_FLOW_GROUPS,
    type DataFlow,
    type DataFlowGroup,
    type DataFlowKind,
    type Measure,
    type MeasureCategory,
    type MeasureId,
    type MeasureStatus,
    type PersonalDataReach,
    type PresetItem,
    type PresetValue,
    type ShieldCover,
} from "@intentic/sandbox-contract/schemas/compliance";
import type { IconName, Tone } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { here, page, type PageLink } from "../../../lib/routes/links";

// The data protection page's wording and grouping, kept out of the component so the mapping reads as a table and is
// tested as one. Ids from the daemon are kebab-case (`model-provider`); catalog keys are camelCase.

export const keyOf = (id: string): string => id.replace(/[-.]([a-z])/gu, (_, letter: string) => letter.toUpperCase());

/* ---- Step 1: protections, with what the public-office preset recommends filed under each ---- */

// The protection a preset item changes. The page used to list the preset as a second list below the protections, so
// the same switch was read twice in two vocabularies; filed under its protection, a recommendation is read once, where
// what it protects is explained. Exhaustive over the contract's groups, so a new group fails this file's typecheck.
const measureOfItem = (item: PresetItem): MeasureId => {
    switch (item.group) {
        case `privacy`: {
            return item.id === `privacy.images` ? `privacy-images` : item.id === `privacy.names` ? `privacy-names` : `privacy-shield`;
        }
        case `retention`: {
            return `retention`;
        }
        case `audit`: {
            return item.id === `audit.recordReads` ? `audit-reads` : `audit`;
        }
        case `analytics`: {
            return `product-analytics`;
        }
        case `notice`: {
            return `ai-notice`;
        }
        case `actions`: {
            return `action-rules`;
        }
        case `admission`: {
            return `admission`;
        }
        case `judge`: {
            return `command-judge`;
        }
    }
};

export interface Recommendation {
    readonly measure: Measure;
    /** What applying would change here, each one ticked to start with. */
    readonly changes: readonly PresetItem[];
    /** What the preset would change but this sandbox cannot take as it runs now, with the reason worded per item. */
    readonly unavailable: readonly PresetItem[];
}

// Every protection by what the reader can do about it: apply the preset's change here, switch on more where it lives, or
// nothing, since it is in place. In the documents' category order.
export interface ProtectionPlan {
    /** What the public-office preset would change: recommended under Secure, on offer under Comfort (useRecommends.ts). */
    readonly preset: readonly Recommendation[];
    /** Not on, and nothing here to apply: changed where it lives, or out of this sandbox's reach (`unavailable` says why). */
    readonly more: readonly Pick<Recommendation, "measure" | "unavailable">[];
    readonly inPlace: readonly Measure[];
}

const CATEGORY_ORDER: readonly MeasureCategory[] = [`confidentiality`, `minimisation`, `integrity`, `accountability`, `transparency`, `availability`];

// Recommended, a protection the preset would tighten is still to do, so it is listed there alone. Otherwise one that is on
// is in place as it stands, and the tighter value is only on offer beside it.
export const planProtections = (measures: readonly Measure[], items: readonly PresetItem[], recommends: boolean): ProtectionPlan => {
    const ordered = measures.toSorted((a, b) => CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category));
    const pending = items.filter((item) => item.changes);
    const preset: Recommendation[] = [];
    const more: Pick<Recommendation, "measure" | "unavailable">[] = [];
    const inPlace: Measure[] = [];
    for (const measure of ordered) {
        const mine = pending.filter((item) => measureOfItem(item) === measure.id);
        const changes = mine.filter((item) => item.available);
        const unavailable = mine.filter((item) => !item.available);
        if (changes.length > 0) {
            preset.push({ measure, changes, unavailable });
        }
        if (measure.status === `on`) {
            if (changes.length === 0 || !recommends) {
                inPlace.push(measure);
            }
        } else if (changes.length === 0) {
            more.push({ measure, unavailable });
        }
    }
    return { preset, more, inPlace };
};

/* ---- Step 2: where data goes ---- */

export interface FlowList {
    /** In use now, in the page's group order. */
    readonly inUse: readonly DataFlow[];
    /** Listed because one switch would open them. */
    readonly idle: readonly DataFlow[];
}

export const sortFlows = (flows: readonly DataFlow[]): FlowList => {
    const ordered = flows.toSorted((a, b) => DATA_FLOW_GROUPS.indexOf(a.group) - DATA_FLOW_GROUPS.indexOf(b.group));
    return { inUse: ordered.filter((flow) => flow.active), idle: ordered.filter((flow) => !flow.active) };
};

// A glyph per kind of place, so a long list is scanned by shape before it is read.
export const GROUP_ICON = {
    models: `sparkles`,
    messaging: `comments`,
    connectors: `link`,
    speech: `volume-up`,
    web: `globe`,
    platform: `cloud`,
    maintenance: `refresh`,
    analytics: `eye`,
} as const satisfies Record<DataFlowGroup, IconName>;

const kindName = (flow: DataFlow): string => t(`sandbox.dataProtection.kind.${keyOf(flow.kind)}`);

// The kinds with nobody to name: the daemon's word for them (`push`, `web chat`) is an id, so they go by their kind.
const NAMED_BY_KIND: ReadonlySet<DataFlowKind> = new Set([`web-search`, `web-fetch`, `browser`, `webchat`, `push-notifications`]);

// Who a place is: its operator, or its own name where it has one, which for an address of the office's own is that
// address. A provider whose operator the sandbox does not know (Cursor, Devin) still has a name: until 2026-12-22 each was
// a row reading only "AI model provider".
const whoRuns = (flow: DataFlow): string | undefined =>
    flow.operator ?? (flow.kind === `ingress` ? flow.hosts[0] : NAMED_BY_KIND.has(flow.kind) ? undefined : flow.name);

// A place's name: the kind of place, and who runs it where that adds something. A name that is only the kind again
// (`web search`) adds nothing; a provider's or connector's own name does.
export const flowTitle = (flow: DataFlow): string => {
    const kind = kindName(flow);
    const who = whoRuns(flow);
    return who === undefined || kind.toLowerCase().includes(who.toLowerCase()) ? kind : `${kind} · ${who}`;
};

/** One destination on a group's row: who receives it, and the country or "stays on this server" where that is known. */
export interface Place {
    readonly flow: DataFlow;
    readonly name: string;
    readonly where: string | undefined;
}

export interface PlaceGroup {
    readonly group: DataFlowGroup;
    readonly places: readonly Place[];
}

const placeOf = (flow: DataFlow): Place => ({
    flow,
    name: whoRuns(flow) ?? kindName(flow),
    where: flow.shield === `local` ? t(`sandbox.dataProtection.shield.local`) : flow.region,
});

// The places in use as one row per kind of place, each naming who receives it: twenty places are seven rows. Two
// connections to one service (a second GitHub account) are one name, since the data goes to one place.
export const groupPlaces = (inUse: readonly DataFlow[]): readonly PlaceGroup[] =>
    DATA_FLOW_GROUPS.flatMap((group): PlaceGroup[] => {
        const places = inUse.filter((flow) => flow.group === group).map(placeOf);
        const distinct = places.filter((place, index) => places.findIndex((other) => other.name === place.name && other.where === place.where) === index);
        return distinct.length === 0 ? [] : [{ group, places: distinct }];
    });

export interface FlowFact {
    readonly text: string;
    readonly tone: Tone;
}

// How each fact reads. Quiet unless it says something: the shield's cover in green where it holds, and a transfer
// outside the EEA as the one warning, since that is what needs a legal basis. "Personal data" on a model or a chat is
// what a sandbox is for, and a list of amber dots for it said nothing the row's own words did not.
const PERSONAL_TONE = { yes: `info`, possible: `neutral`, no: `neutral` } as const satisfies Record<PersonalDataReach, Tone>;
const SHIELD_TONE = { masked: `success`, local: `success`, blocked: `success`, trusted: `info`, watched: `warning`, none: `neutral` } as const satisfies Record<
    ShieldCover,
    Tone
>;

// A place's three facts in reading order: whether personal data rides it, what the privacy shield does on it (left out
// where nothing personal travels), and where it is processed when that is known. Only where the page recommends the
// stricter settings is any of them a warning; under Comfort each is a plain fact, and the shield's cover stays green.
export const flowFacts = (flow: DataFlow, recommends: boolean): readonly FlowFact[] => {
    const facts: FlowFact[] = [{ text: t(`sandbox.dataProtection.personal.${flow.personalData}`), tone: PERSONAL_TONE[flow.personalData] }];
    if (flow.personalData !== `no`) {
        facts.push({ text: t(`sandbox.dataProtection.shield.${flow.shield}`), tone: SHIELD_TONE[flow.shield] });
    }
    if (flow.thirdCountry === true) {
        const text =
            flow.region === undefined ? t(`sandbox.dataProtection.outsideEea`) : t(`sandbox.dataProtection.outsideEeaIn`, { region: flow.region });
        facts.push({ text, tone: `warning` });
    } else if (flow.region !== undefined) {
        facts.push({ text: flow.region, tone: `neutral` });
    }
    return recommends ? facts : facts.map((fact) => (fact.tone === `success` ? fact : { ...fact, tone: `neutral` }));
};

/* ---- What each step's tile says before it is opened ---- */

export interface StepCounts {
    readonly protectionsOn: number;
    readonly protections: number;
    /** The preset's changes this sandbox can take: what Apply would do with every box ticked. */
    readonly changes: number;
    readonly places: number;
    readonly outsideEea: number;
    /** What only the office can answer, about the places in use. */
    readonly questions: number;
}

export const stepCounts = (measures: readonly Measure[], flows: readonly DataFlow[], items: readonly PresetItem[]): StepCounts => {
    const inUse = flows.filter((flow) => flow.active);
    return {
        protectionsOn: measures.filter((measure) => measure.status === `on`).length,
        protections: measures.length,
        changes: items.filter((item) => item.changes && item.available).length,
        places: inUse.length,
        outsideEea: inUse.filter((flow) => flow.thirdCountry === true).length,
        questions: inUse.filter((flow) => flow.question !== undefined).length,
    };
};

const STATUS_TONE = { on: `success`, partial: `info`, off: `warning`, unavailable: `neutral`, unknown: `neutral` } as const satisfies Record<
    MeasureStatus,
    Tone
>;

// Off is a warning only where the page recommends switching it on; under Comfort it is a choice like any other.
export const statusTone = (status: MeasureStatus, recommends: boolean): Tone => (status === `off` && !recommends ? `neutral` : STATUS_TONE[status]);

const tab = (name: string): PageLink => page.sandboxSettings(name);
const SHIELD = tab(`privacy-shield`);
// What the shield is told is the Privacy shield page's Advanced side: a link to it lands on the shield's card, which opens
// Advanced for the visit (parts/sandbox/pageDetail.ts).
const SHIELD_TOLD = page.sandboxSettings(`privacy-shield`, { hash: `setting-privacy-shield-personal-data` });
// When a secret asks first is Secrets' Advanced side, opened the same way.
const SECRET_RULES = page.sandboxSettings(`secrets`, { hash: `setting-secrets-new-host` });
const GUARDRAILS = tab(`guardrails`);
const RETENTION = tab(`retention`);
// How the audit trail is kept, its period first, is Keeping's Advanced side, opened the same way.
const AUDIT_KEEPING = page.sandboxSettings(`retention`, { hash: `setting-retention-audit` });

// Where each measure is changed in the editor; one with no link here and a preset item points at the panel below on this
// page instead, and those set outside the editor (the key file, backups) have none. Until 2026-10-16 the shield's and the
// judge's went to Agent ▸ Safety, retention's to Agent ▸ Finishing, and the two approval floors had no page at all: the
// box-wide ones are this page's siblings under Privacy & safety now, and a measure about one thing (a member, an area,
// a secret, a model) still goes to that thing. Every setting of the audit trail is Keeping's (Retention until 2026-12-20):
// its period always was, and whether reads are recorded and where a copy goes were the audit log's own "How it is kept"
// until 2026-10-17. Running the agent without administrator rights has no control in the
// editor (only its route, Full access's), so it has no link: it went to Agent, which says nothing about it.
const MEASURE_LINKS = new Map<MeasureId, PageLink>([
    [`privacy-shield`, SHIELD],
    [`privacy-images`, SHIELD_TOLD],
    [`privacy-names`, SHIELD_TOLD],
    [`trusted-providers`, SHIELD_TOLD],
    [`product-analytics`, SHIELD],
    [`command-judge`, GUARDRAILS],
    [`action-rules`, GUARDRAILS],
    [`admission`, GUARDRAILS],
    [`retention`, RETENTION],
    [`audit`, AUDIT_KEEPING],
    [`audit-reads`, AUDIT_KEEPING],
    [`audit-forward`, AUDIT_KEEPING],
    [`local-models`, tab(`models`)],
    [`member-roles`, tab(`access`)],
    [`guest-jail`, tab(`access`)],
    [`sign-in`, tab(`access`)],
    [`ai-notice`, tab(`access`)],
    [`areas`, page.sandboxSettings(`access`, { query: { section: `shared` } })],
    [`credential-gates`, SECRET_RULES],
    [`host-guards`, SECRET_RULES],
]);

/** Where a measure is changed, in the frame the reader is in (lib/routes/links.ts `here`); none for one set elsewhere. */
export const measureHref = (id: MeasureId): string | undefined => {
    const link = MEASURE_LINKS.get(id);
    return link === undefined ? undefined : here(link);
};

// A preset item's own words: the setting it changes, and for an action rule, which action on which service.
export const presetLabel = (item: PresetItem): string => {
    if (item.group === `actions`) {
        const [service = ``, ...rest] = item.id.slice(`actionRules.`.length).split(`.`);
        if (service === `agents`) {
            return t(`sandbox.dataProtection.presetItem.agentsSpawn`);
        }
        return t(`sandbox.dataProtection.presetItem.action`, { service: serviceName(service), action: actionLabel(rest.join(`.`)) });
    }
    return t(`sandbox.dataProtection.presetItem.${keyOf(item.id)}`);
};

// Proper names, the same in every language. A service is its action keys' first segment, the card id its extension
// declares the action under: e-mail is the IMAP extension's sender, so `imap`. One this editor does not know reads as
// that id.
const SERVICE_NAMES = new Map([
    [`discord`, `Discord`],
    [`slack`, `Slack`],
    [`telegram`, `Telegram`],
    // The linked device's card, named apart from the official agent's since both are WhatsApp (2026-12-08).
    [`whatsapp`, `WhatsApp number`],
    [`whatsapp-agent`, `WhatsApp Agent`],
    [`imap`, `e-mail`],
    [`microsoft365`, `Microsoft 365`],
    [`ezdrp`, `EZD RP`],
    [`edoreczenia`, `e-Doręczenia`],
]);
export const serviceName = (service: string): string => SERVICE_NAMES.get(service) ?? service;

// What one action does, by its key less the service (`message.send`, `document.register-incoming`). An extension declares
// its own actions, so one this editor has no words for (a newer extension's) reads as its key; `*`, a stored wildcard
// rule, as every action of the service.
export const actionLabel = (action: string): string => {
    const path = `sandbox.dataProtection.action.${action === `*` ? `all` : keyOf(action)}` as const;
    const words = t(path);
    return words === path ? action : words;
};

const SWITCHES = new Set([`audit.recordReads`, `productAnalytics`, `aiNotice.show`]);
const DAY_COUNTS = new Set([`audit.retentionDays`]);

// A value as the reader knows it: days for a retention, on and off for a switch, the rule's word for a rule. Zero days
// is "forever", which is what the setting means; an action nobody wrote a rule for is allowed.
export const presetValue = (item: PresetItem, value: PresetValue): string => {
    if (value === null) {
        return t(`sandbox.dataProtection.value.allow`);
    }
    if (SWITCHES.has(item.id)) {
        return t(value === true ? `sandbox.dataProtection.value.on` : `sandbox.dataProtection.value.off`);
    }
    if (item.group === `retention` || DAY_COUNTS.has(item.id)) {
        const days = Number(value);
        return days === 0 ? t(`sandbox.dataProtection.value.forever`) : t(`sandbox.dataProtection.value.days`, { n: days }, days);
    }
    return t(`sandbox.dataProtection.value.${keyOf(String(value))}`);
};

// Whether applying an item deletes something for good: every retention item of the preset only ever shortens a period.
export const deletesRecords = (item: PresetItem): boolean => item.group === `retention`;

// The questions a flow leaves for the office, by the daemon's key.
export const questionText = (question: string): string => t(`sandbox.dataProtection.question.${keyOf(question)}`);

// The two languages the documents are written in; the UI's own language picks the first, any other gets English.
export const documentLanguageFor = (locale: string): `pl` | `en` => (locale === `pl` ? `pl` : `en`);

/** What a protection is called, what it does and where it stands, and why a change to it cannot be made. */
export const measureName = (measure: Measure): string => t(`sandbox.dataProtection.measure.${keyOf(measure.id)}.name`);
export const measureWhat = (measure: Measure): string => t(`sandbox.dataProtection.measure.${keyOf(measure.id)}.what`);
export const measureStatus = (measure: Measure): string => t(`sandbox.dataProtection.status.${measure.status}`);
export const unavailableWhy = (item: PresetItem): string => t(`sandbox.dataProtection.unavailable.${keyOf(item.id)}`);
