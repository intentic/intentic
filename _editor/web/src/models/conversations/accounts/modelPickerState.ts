import { ACCESS_COST, NATIVE_PROVIDERS } from "@intentic/sandbox-contract/models/provider-specs";
import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { HelperOnly, ModelBadge } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { PROVIDERS, accessFor, providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { lineLabelOf } from "@intentic/sandbox-contract/models/model-label";
import { makes, type ModelKind } from "@intentic/sandbox-contract/models/endpoints/model-kinds";
import { compareModelIds, familyOf, latestInLine, releaseOf } from "@intentic/sandbox-contract/models/model-order";
import { computed } from "vue";
import {
    type ModelOption,
    acpProviders,
    endpointProviders,
    keyedBeside,
    keysBeside,
    modelOptionsFor,
    newerVersionOf,
    otherModels,
    providerGroup,
    providerGroupLabel,
    writesText,
} from "../../providers/providerCatalog";
import type { TurnPick } from "../run/turnDefaults";
import { t } from "@intentic/ui/i18n";
import { bestMatch, normalize } from "./matchLevel";
import { providerReady } from "../../providers/access";
import { browsingCatalog } from "../../providers/loadBrowsingCatalog";

// Every provider's models flattened into one searchable list; pure derivation over the live catalogs, the picker
// owns only transient UI state. Harness is a separate axis (footer chips), not a row here.

/* ONE ORDER, FOR EVERY PROVIDER AND EVERY LIST OF MODELS (the picker's lanes, the rows in one, a search, the composer's
   `@` list), so none has a rule of its own:
   1. Readiness: what runs now, then what waits for its allowance, then what cannot run here. Google meters its Claude, Neon
      and Flash apart, and its lane opened on six rows reading "Back at Thu 14:39" above the ones that ran (2026-12-27).
   2. Searching, how well the row answers the words.
   3. A version its family has moved past, after the current ones.
   4. The vendor's own line-up, strongest tier first and newest first in it, read off the id (model-order.ts). Every
      provider's rows are listed in it from the start (entriesOf), so 1 to 3 are stable sorts over it. */
export const READINESS = { now: 0, waiting: 1, refused: 2 } as const;
export type Readiness = (typeof READINESS)[keyof typeof READINESS];
type ReadinessOf = (entry: PickerEntry) => Readiness;

/** Rows as given, the ones that run now ahead of the ones that wait or cannot. */
export const readyFirst = (entries: readonly PickerEntry[], readiness: ReadinessOf): readonly PickerEntry[] =>
    entries.toSorted((a, b) => readiness(a) - readiness(b));

// The kinds a job takes beside text (contract model-roles.ts `accepts`): what a model that writes none can still be put on.
const JOB_KINDS = [`decisions`, `image`] as const satisfies readonly ModelKind[];
export type JobKind = (typeof JOB_KINDS)[number];

/** What a list's jobs take that is not text, given what each of them accepts. */
export const jobKinds = (accepts: readonly (readonly ModelKind[])[]): readonly JobKind[] => JOB_KINDS.filter((kind) => accepts.some((taken) => taken.includes(kind)));

// A picker row is a TurnPick (provider + model id) plus its display words; select via `selectModel(entry)`.
export interface PickerEntry extends TurnPick {
    // `${provider}:${value}`; model id is unique within a provider's harness-independent catalog.
    readonly key: string;
    readonly label: string;
    readonly description?: string;
    readonly badges?: readonly ModelBadge[];
    // Set where the model may run one-shot helper jobs only. Listed and not pickable for a chat, so the reader sees why
    // a model they connected is not theirs to chat with; pickable for a helper job.
    readonly helperOnly?: HelperOnly;
    // The one thing it gives back, where that is not text: offered only on a list that feeds a job taking it (jobEntries).
    readonly only?: JobKind;
    // Set on a row standing for the newest release of its line ("Claude Opus") rather than for one model: the label of
    // the model that is today, which is the row's own `value`. Only a list whose entries may follow a line draws these.
    readonly latest?: string;
}

// The picker's own row for "let a model choose", in the list's grammar so it can be searched and arrowed to like any
// other. Never a provider a turn runs on: the `selectModel` pick (selectionReducer.ts) turns this into the `auto`
// flag, and nothing downstream ever sees the id.
export const AUTO_PROVIDER: AgentProvider = `auto`;
export const AUTO_KEY = `${AUTO_PROVIDER}:`;

export const autoEntry = (label: string, description: string): PickerEntry => ({ key: AUTO_KEY, provider: AUTO_PROVIDER, value: ``, label, description });

export const isAutoPick = (pick: TurnPick): boolean => pick.provider === AUTO_PROVIDER;

/** One model of one provider as the picker's row, keyed `${provider}:${model}`. */
const pickerEntryFor = (provider: AgentProvider, option: ModelOption): PickerEntry => {
    const entry: PickerEntry = {
        key: `${provider}:${option.value}`,
        provider,
        value: option.value,
        label: option.label,
        ...(option.description !== undefined ? { description: option.description } : {}),
        ...(option.badges !== undefined ? { badges: option.badges } : {}),
    };
    return option.helperOnly === undefined ? entry : { ...entry, helperOnly: option.helperOnly };
};

// Whether a chat may be put on this row: everything but a helper-only model and one that writes no text, which the daemon
// refuses a turn on anyway.
export const chatPickable = (entry: PickerEntry): boolean => entry.helperOnly === undefined && entry.only === undefined;

const byLineUp = (a: PickerEntry, b: PickerEntry): number => compareModelIds(a.value, b.value);

/** One provider's models as rows, in its line-up's order whatever order its catalog came in. */
export const entriesOf = (provider: AgentProvider, options: readonly ModelOption[]): readonly PickerEntry[] =>
    options.map((option) => pickerEntryFor(provider, option)).toSorted(byLineUp);

// Every pickable model across providers, in PROVIDERS order, then endpoint providers' full catalogs, then one row
// per ACP agent (empty model id: the agent owns its own model). A thinking level the catalog folds into another row
// (Google's `gemini-4-neon-high`) is that row's effort, picked on the composer's meter rather than listed as a model.
const optionsForPicker = (provider: AgentProvider): ModelOption[] =>
    (providerReady(provider) ? modelOptionsFor(provider) : browsingCatalog.optionsFor(provider)).filter((option) => option.foldedInto === undefined);

export const pickerEntries = computed<readonly PickerEntry[]>(() => [
    ...PROVIDERS.flatMap(({ value: provider }) => entriesOf(provider, optionsForPicker(provider))),
    ...endpointProviders.value.flatMap((endpoint) => entriesOf(endpoint.id, modelOptionsFor(endpoint.id))),
    ...acpProviders.value.map((agent) => pickerEntryFor(agent.id, { label: agent.label, value: `` })),
]);

const onlyWords = (kind: JobKind): string => {
    switch (kind) {
        case `decisions`:
            return t(`chat.modelPicker.decisionsOnly`);
        case `image`:
            return t(`chat.modelPicker.imagesOnly`);
    }
};

/** The models here that write no text and do a job, as rows for a list that feeds one: beside the list above, which a chat picks from. */
export const jobEntries = computed<readonly PickerEntry[]>(() =>
    endpointProviders.value.flatMap((endpoint) =>
        (otherModels.value[endpoint.id] ?? []).flatMap((option) => {
            const only = JOB_KINDS.find((kind) => makes(option, kind));
            return only === undefined ? [] : [{ ...pickerEntryFor(endpoint.id, option), description: onlyWords(only), only }];
        }),
    ),
);

// Whether a provider's list is a vendor's own, where a newer id is a newer version of the same model: an endpoint's or an
// agent's is whatever somebody installed (as newerVersionOf holds).
const hasLines = (provider: AgentProvider): boolean => NATIVE_PROVIDERS.some((native) => native === provider) || keyedBeside(provider) !== undefined;

/**
 * One row per line of each vendor's models, standing for its newest release: what an entry that follows its line is
 * picked by. A model no version tells apart (Cursor's Auto) has no line to follow and is left to its own row.
 */
export const lineEntries = (entries: readonly PickerEntry[]): readonly PickerEntry[] => {
    const listed = entries.filter((entry) => chatPickable(entry) && hasLines(entry.provider));
    return [...Map.groupBy(listed, (entry) => entry.provider).values()].flatMap((own) => {
        const ids = own.map((entry) => entry.value);
        return own
            .filter((entry) => releaseOf(entry.value).version.length > 0 && latestInLine(ids, entry.value) === entry.value)
            .map(({ description: _description, ...entry }) => ({ ...entry, key: `${entry.key}@latest`, label: lineLabelOf(entry.label), latest: entry.label }));
    });
};

// The newer version a row's family has superseded it with, if any: the picker tags the row and every order sinks it.
export const newerThanEntry = ({ provider, value }: PickerEntry): ModelOption | undefined =>
    newerVersionOf(provider, value, providerReady(provider) ? undefined : browsingCatalog.optionsFor(provider));
export const isOlderEntry = (entry: PickerEntry): boolean => newerThanEntry(entry) !== undefined;

// Separators stripped and lowercased (matchLevel.ts), shared with the composer's `@` picker so a role or runner
// matches the way a model does.
export { normalize };

// The id a row is searched by. A row standing for a line answers to the line, not to the version it is at today: "opus 5.6"
// asks for that release.
const idWords = (entry: PickerEntry): string => (entry.latest === undefined ? entry.value : familyOf(entry.value));

const haystackFor = (entry: PickerEntry): string =>
    normalize(`${entry.label} ${idWords(entry)} ${providerLabel(entry.provider)} ${(entry.badges ?? []).join(` `)}`);

// How well a row answers the typed words, summed over them (matchLevel.ts): the name or id opening with a word, then
// holding it whole, then a word starting with it, beat a word that only hides it ("high" in "HighSpeed" is a word
// start; in "Gemini (High)" a whole word); a provider or badge alone ranks under any of the row's own names.
export const entryMatch = (entry: PickerEntry, query: string): number =>
    query
        .split(/\s+/)
        .filter((token) => token.length > 0)
        .reduce(
            (sum, token) => sum + bestMatch(token, [entry.label, idWords(entry)], [providerLabel(entry.provider), ...(entry.badges ?? [])]),
            0,
        );

// One lane per provider, except every local-model provider shares one folded lane, and a vendor's API key draws in the
// lane of the sign-in it is the alternative to (an Anthropic key under Claude): a row still routes via its own provider.
// Grouping is otherwise `providerGroup` (providerCatalog.ts), shared with the Usage tab, which keeps a key's spend apart.
const laneKeyOf = (provider: AgentProvider): string => keyedBeside(provider) ?? providerGroup(provider);

export interface PickerLane {
    // The rail filter's value and section key: a provider id, or LOCAL_MODELS_GROUP for the folded lane.
    readonly key: string;
    readonly label: string;
    // Every provider drawn in this lane, in order; exactly one, except in the folded lane.
    readonly providers: readonly AgentProvider[];
}

// Providers fold into lanes in the order given; each lane is seated where its first provider sat.
export const lanesOf = (providers: readonly AgentProvider[]): readonly PickerLane[] => {
    const lanes: { key: string; label: string; providers: AgentProvider[] }[] = [];
    for (const provider of providers) {
        const key = laneKeyOf(provider);
        const seated = lanes.find((lane) => lane.key === key);
        if (seated !== undefined) {
            seated.providers.push(provider);
            continue;
        }
        lanes.push({ key, label: providerGroupLabel(key), providers: [provider] });
    }
    return lanes;
};

// Case-insensitive, multi-token AND search over label/id/provider/badges (not descriptions), in the one order above; an
// empty query matches every row alike. `rail` scopes to one lane. Enter takes the first row, so what it lands on can run.
export const filterEntries = (
    entries: readonly PickerEntry[],
    query: string,
    rail: string | undefined,
    readiness: ReadinessOf,
    older: (entry: PickerEntry) => boolean,
): readonly PickerEntry[] => {
    const tokens = query
        .split(/\s+/)
        .map(normalize)
        .filter((token) => token.length > 0);
    return entries
        .filter((entry) => (rail === undefined || laneKeyOf(entry.provider) === rail) && tokens.every((token) => haystackFor(entry).includes(token)))
        .toSorted((a, b) => readiness(a) - readiness(b) || entryMatch(b, query) - entryMatch(a, query) || Number(older(a)) - Number(older(b)));
};

// The custom-model escape hatch: any typed id no catalog row already offers, mirroring Claude Code's `/model <id>`.
// Offered only on an exact-id miss, with no metadata (none is published for an unrecognized id).
export const customEntryFor = (entries: readonly PickerEntry[], query: string, provider: AgentProvider): PickerEntry | undefined => {
    const value = query.trim();
    // Model ids are hyphenated tokens; requiring a hyphen excludes plain search words and bare tier aliases.
    if (!/^[\w.]+(-[\w.]+)+$/.test(value)) {
        return undefined;
    }
    if (entries.some((entry) => entry.provider === provider && entry.value === value)) {
        return undefined;
    }
    return { key: `${provider}:${value}`, provider, value, label: value, description: t(`chat.modelPickerState.useCustomModelId`) };
};

export interface FamilyGroup {
    readonly key: string;
    readonly label: string;
    // The family's newest by version; the row the collapsed group shows.
    readonly latest: PickerEntry;
    readonly older: readonly PickerEntry[];
}

// One group per family, members newest-first, groups in the line-up's order: a family's first row in it is its newest.
export const familyGroups = (entries: readonly PickerEntry[]): readonly FamilyGroup[] =>
    [...Map.groupBy(entries.toSorted(byLineUp), (entry) => familyOf(entry.value))].map(([key, [latest, ...older]]) => ({
        key,
        label: lineLabelOf(latest!.label),
        latest: latest!,
        older,
    }));

export interface PickerBlock {
    readonly key: string;
    // Absent on the latest band; the provider header already names it.
    readonly label?: string;
    readonly entries: readonly PickerEntry[];
}

// Blocks a provider group renders: collapsed is one row per family (latest); expanded adds each family's older
// versions under their own header. The pinned row keeps a selected older version visible even when collapsed.
export const pickerBlocks = (groups: readonly FamilyGroup[], selected: string | undefined, expanded: boolean): readonly PickerBlock[] => {
    const latest = groups.map((group) => group.latest);
    if (expanded) {
        return [
            { key: `latest`, entries: latest },
            // Keyed by the family's newest row, not the family: two cards in a folded lane can share a family key.
            ...groups.filter((group) => group.older.length > 0).map((group) => ({ key: group.latest.key, label: group.label, entries: group.older })),
        ];
    }
    const pinned =
        selected === undefined || latest.some((entry) => entry.value === selected)
            ? undefined
            : groups.flatMap((group) => group.older).find((entry) => entry.value === selected);
    return [{ key: `latest`, entries: pinned === undefined ? latest : [...latest, pinned] }];
};

/**
 * The same group where its entries may follow a line: collapsed, one row per line (lineEntries) and the exact model
 * selected, if one is; expanded, every exact version under its family's header after them. A group with no line (local
 * models, an agent) draws as it does anywhere.
 */
export const lineBlocks = (
    groups: readonly FamilyGroup[],
    lines: readonly PickerEntry[],
    selected: string | undefined,
    expanded: boolean,
): readonly PickerBlock[] => {
    const lineOf = new Map<string, PickerEntry>(lines.map((line) => [`${line.provider}:${line.value}`, line]));
    const members = groups.map((group) => ({ group, entries: [group.latest, ...group.older] }));
    // A family with no line leads with its newest itself; one whose line went on under another name leads with nothing.
    const first = members.flatMap(({ group, entries }) => {
        const line = entries.flatMap((entry) => lineOf.get(entry.key) ?? []);
        return line.length > 0 ? line : releaseOf(group.latest.value).version.length === 0 ? [group.latest] : [];
    });
    if (!first.some((entry) => entry.latest !== undefined)) {
        return pickerBlocks(groups, selected, expanded);
    }
    const led = new Set(first.map((entry) => entry.key));
    const exact = members
        .map(({ group, entries }) => ({ key: group.latest.key, label: group.label, entries: entries.filter((entry) => !led.has(entry.key)) }))
        .filter((block) => block.entries.length > 0);
    if (expanded) {
        return [{ key: `latest`, entries: first }, ...exact];
    }
    const pinned = selected === undefined ? undefined : exact.flatMap((block) => block.entries).find((entry) => entry.value === selected);
    return [{ key: `latest`, entries: pinned === undefined ? first : [...first, pinned] }];
};

// Sort key for a locked provider: free, then subscription, then key (ACCESS_COST order); ACP agents and model
// endpoints (own credentials) sort last. Mirrors accessBadge, same table.
const accessRank = (provider: AgentProvider): number => {
    const access = accessFor(provider);
    return access === undefined ? Object.keys(ACCESS_COST).length : ACCESS_COST[access.kind];
};

// Whether the free way in is still worth pointing at: only while nothing can run here. Once the
// owner has connected any model (an account, a local model, an endpoint, an ACP agent) they have chosen a way in, and
// leading every later visit with the free sign-in reads as a pitch rather than a price.
export const promotesFreeAccess = (providers: readonly AgentProvider[], isReady: (provider: AgentProvider) => boolean): boolean =>
    !providers.some(isReady);

// A sign-in and the vendor's API keys filed under it (providerCatalog.ts keysBeside), the sign-in first; any other
// provider stands alone.
const credentialsOf = (provider: AgentProvider): readonly AgentProvider[] => {
    const head = keyedBeside(provider) ?? provider;
    const keys = keysBeside(head).map((key) => key.id);
    return keys.length === 0 ? [provider] : [head, ...keys];
};

// Which of those the lane draws the catalog of: one, since a key lists the same models under its own ids and a lane of
// both read every model twice. The conversation's own where it can run (or where nothing of them can), else the first
// that can, the sign-in before a key. The others are picked in the footer, as accounts are (PickerAccounts).
export const drawnCredential = (
    provider: AgentProvider,
    activeProvider: AgentProvider,
    isReady: (provider: AgentProvider) => boolean,
): AgentProvider => {
    const credentials = credentialsOf(provider);
    const ready = credentials.filter(isReady);
    if (credentials.includes(activeProvider) && (isReady(activeProvider) || ready.length === 0)) {
        return activeProvider;
    }
    return ready[0] ?? credentials[0]!;
};

// Every provider the picker offers, in PROVIDERS order then endpoints then ACP agents: the one list the rail and the
// sections both read. An endpoint whose model writes no text is left out, unless `takes` says this list has a use for it. Of a sign-in and its keys, only the credential its lane draws (drawnCredential), seated where the
// sign-in sits, so picking the key never moves the provider's chip.
export const offeredProviders = (
    activeProvider: AgentProvider,
    isReady: (provider: AgentProvider) => boolean,
    takes: (provider: AgentProvider) => boolean = writesText,
): readonly AgentProvider[] => {
    const providers: AgentProvider[] = [
        ...PROVIDERS.map((option) => option.value),
        ...endpointProviders.value.map((endpoint) => endpoint.id).filter(takes),
        ...acpProviders.value.map((agent) => agent.id),
    ];
    const drawn = providers.map((provider) => drawnCredential(provider, activeProvider, isReady));
    return drawn.filter((provider, at) => drawn.indexOf(provider) === at);
};

export interface PickerSection extends PickerLane {
    readonly groups: readonly FamilyGroup[];
    readonly total: number;
}

// One section per lane (respecting `rail`) over offeredProviders, in the one order above: a lane is as ready as its best
// row, so one whose every model is spent follows the lanes that run. Among equals the conversation's own leads, then, while
// nothing is connected (promotesFreeAccess), the cheapest to connect. Empty sections are kept for the component's
// loading/error/empty row.
export const pickerSections = (
    entries: readonly PickerEntry[],
    activeProvider: AgentProvider,
    rail: string | undefined,
    isReady: (provider: AgentProvider) => boolean,
    readiness: ReadinessOf,
    // What the picker's source offers and how it lanes them (pickerSource.ts); a sandbox's providers unless told.
    providers: readonly AgentProvider[] = offeredProviders(activeProvider, isReady),
    laned: (providers: readonly AgentProvider[]) => readonly PickerLane[] = lanesOf,
): readonly PickerSection[] => {
    const byCost = promotesFreeAccess(providers, isReady);
    const rows = Map.groupBy(entries, (entry) => entry.provider);
    // A provider whose catalog has not answered has no row to ask, and stands on its connection alone.
    const standing = new Map(
        providers.map((provider) => [provider, Math.min(...(rows.get(provider)?.map(readiness) ?? [isReady(provider) ? READINESS.now : READINESS.refused]))]),
    );
    const order = providers.toSorted(
        (a, b) =>
            standing.get(a)! - standing.get(b)! ||
            Number(b === activeProvider) - Number(a === activeProvider) ||
            (byCost ? accessRank(a) - accessRank(b) : 0),
    );
    // Folds after ordering, so the local lane is seated by its best-placed card.
    return laned(order)
        .filter((lane) => rail === undefined || lane.key === rail)
        .map((lane) => {
            // Families derive per provider, never across providers: two local endpoints are never grouped as one
            // family.
            const owned = lane.providers.map((provider) => rows.get(provider) ?? []);
            return { key: lane.key, label: lane.label, providers: lane.providers, groups: owned.flatMap(familyGroups), total: owned.flat().length };
        });
};

export interface FoldedSections {
    // The lanes the list draws open: every one that can run a turn now, and the one this conversation is on.
    readonly shown: readonly PickerSection[];
    // The lanes behind the list's one disclosure (shown only when they are withheld; else left to search and the rail), in the order pickerSections gave them.
    readonly folded: readonly PickerSection[];
}

// Ready options lead and the rest of the catalogue waits behind one disclosure, but only once something here can run:
// a first-run reader was shown twenty-one rows, most of them accounts they did not have, while the one that worked sat
// at the top (onboarding review 2026-10-18, F10). With nothing usable the locked lanes ARE the answer,
// so they stay open, cheapest first, as before. The active lane never folds: it is the pick the composer shows.
// Search reads the whole catalogue (filterEntries), so a folded provider is still found by name.
export const foldUnconnected = (
    sections: readonly PickerSection[],
    activeProvider: AgentProvider,
    isReady: (provider: AgentProvider) => boolean,
): FoldedSections => {
    const usable = (section: PickerSection): boolean => section.providers.some(isReady);
    if (!sections.some(usable)) {
        return { shown: sections, folded: [] };
    }
    const open = (section: PickerSection): boolean => usable(section) || section.providers.includes(activeProvider);
    return { shown: sections.filter(open), folded: sections.filter((section) => !open(section)) };
};
