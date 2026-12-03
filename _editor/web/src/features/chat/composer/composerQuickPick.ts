import type { AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import { type CatalogOption, providerLabel } from "@intentic/sandbox-contract/models/agent-catalog";
import { FULL_ACCESS_ROLE, NO_ACCOUNTS_ROLE, type Role } from "@intentic/sandbox-contract/schemas/roles";
import { builtInRoleView, roleLabel } from "../../../models/sandbox/roles/builtInRoles";
import type { IconName } from "@intentic/ui";
import { entryMatch, filterEntries, type PickerEntry } from "../../../models/conversations/accounts/modelPickerState";
import { MATCH, MEANT, bestMatch } from "../../../models/conversations/accounts/matchLevel";
import type { SendLater, TimeChoice } from "../../../models/conversations/drafts/sendLater";
import { QUICK_KINDS, type QuickKind } from "./useMentions";
import { t } from "@intentic/ui/i18n";
import { formatUntil } from "@intentic/ui/time";

// The rows the composer's `@` token offers besides files: the turn settings, as one pure derivation over plain data. A
// kind whose source is undefined is not offered at all (the pill row refuses it too), so it appears in neither the
// summary nor a search. Files are the component's own list, appended after these.

export const kindMeta = (): Record<QuickKind, { readonly label: string; readonly badge: string; readonly icon: IconName }> => ({
    role: { label: t(`chat.words.acts`), badge: t(`chat.composerQuickPick.badgeRole`), icon: `users` },
    sandbox: { label: t(`chat.words.whereRuns`), badge: t(`chat.composerQuickPick.badgeWhere`), icon: `desktop` },
    model: { label: t(`shared.model`), badge: t(`chat.composerQuickPick.badgeModel`), icon: `cpu` },
    effort: { label: t(`chat.composerQuickPick.effort`), badge: t(`chat.composerQuickPick.badgeEffort`), icon: `bolt` },
    send: { label: t(`chat.composerQuickPick.sendLater`), badge: t(`chat.composerQuickPick.badgeSend`), icon: `clock` },
    land: { label: t(`chat.composerQuickPick.landWhenDone`), badge: t(`chat.composerQuickPick.badgeLand`), icon: `download` },
});

export interface QuickPickSources {
    readonly role: { readonly roles: readonly Role[]; readonly picked: string | undefined } | undefined;
    readonly sandbox:
        | {
              // Online runners and answering boxes only: a keyboard list has no use for a row that refuses the pick.
              readonly runners: readonly { readonly id: string }[];
              readonly boxes: readonly { readonly id: string; readonly name: string }[];
              readonly box: string | undefined;
              readonly runner: string | undefined;
          }
        | undefined;
    readonly model:
        | {
              // Already narrowed to what this conversation may switch to (mid-stream: same provider only).
              readonly entries: readonly PickerEntry[];
              readonly provider: AgentProvider;
              readonly model: string;
              // What the current pick is called, by the app's one naming rule (providerCatalog.modelLabelFor).
              readonly label: string;
              readonly isReady: (provider: AgentProvider) => boolean;
              // A version its family has superseded (modelPickerState.isOlderEntry): tagged, and sunk below equal hits.
              readonly older?: (entry: PickerEntry) => boolean;
          }
        | undefined;
    readonly effort: { readonly options: readonly CatalogOption[]; readonly picked: string } | undefined;
    // When the message goes: now, one of the quick times, a time of the reader's own (the panel), or after an agent's
    // work lands. Absent where nothing can be booked (an older sandbox, a send a workflow claims).
    readonly send?:
        | {
              readonly picked: SendLater | undefined;
              readonly now: number;
              readonly choices: readonly TimeChoice[];
              // The agents a message can wait for (composerLanding.waitTargets), by their cards' titles.
              readonly targets: readonly { readonly id: string; readonly title: string }[];
          }
        | undefined;
    // Whether its finished work lands by itself, as this chat answers it now. Absent where that is not the reader's.
    readonly land?: { readonly lands: boolean } | undefined;
}

interface RowBase {
    readonly key: string;
    readonly label: string;
    readonly detail: string | undefined;
}
// A summary row: the kind's current value; picking it drills into that kind.
type DrillRow = RowBase & { readonly kind: `drill`; readonly into: QuickKind };
type RoleRow = RowBase & { readonly kind: `role`; readonly id: string | undefined; readonly current: boolean };
type SandboxRow = RowBase & {
    readonly kind: `sandbox`;
    readonly box: string | undefined;
    readonly runner: string | undefined;
    readonly current: boolean;
};
type ModelRow = RowBase & { readonly kind: `model`; readonly entry: PickerEntry; readonly current: boolean };
type EffortRow = RowBase & { readonly kind: `effort`; readonly value: string; readonly current: boolean };
// `now` clears a pick, `custom` opens the panel for a time of the reader's own; a pick books the next message.
type SendRow = RowBase & { readonly kind: `send`; readonly to: SendLater | `now` | `custom`; readonly current: boolean };
type LandRow = RowBase & { readonly kind: `land`; readonly on: boolean; readonly current: boolean };
export type QuickRow = DrillRow | RoleRow | SandboxRow | ModelRow | EffortRow | SendRow | LandRow;
// Everything the popover can hand back: a setting row, or a file from its own list.
export type QuickPick = QuickRow | { readonly kind: `file`; readonly key: string; readonly path: string };

// Flat search shows the few rows that could be meant; a drilled kind shows its whole list, scrolled.
export const FLAT_MODEL_ROWS = 4;
export const DRILLED_ROWS = 12;

// A row with how well the typed word matched it (matchLevel.ts); an empty word matches every row alike.
interface Scored<Row> {
    readonly row: Row;
    readonly level: number;
}

// Names and ids only, never a detail line: prose under a row would match on almost any letter.
const levelOf = (query: string, ...texts: (string | undefined)[]): number => (query.trim() === `` ? MATCH.exact : bestMatch(query, texts));

// Score a kind's rows, drop the misses, and put the best matches first; equal ones keep the list's own order.
const ranked = <Row>(rows: readonly Row[], query: string, names: (row: Row) => (string | undefined)[]): Scored<Row>[] =>
    rows
        .map((row) => ({ row, level: levelOf(query, ...names(row)) }))
        .filter((scored) => scored.level > MATCH.none)
        .toSorted((left, right) => right.level - left.level);

const roleRows = (source: NonNullable<QuickPickSources[`role`]>, query: string): Scored<RoleRow>[] => {
    // The built-ins first, as in the role menu: Full access is what no pick means, so it sends none.
    const rows: RoleRow[] = [
        {
            kind: `role`,
            key: `role:`,
            id: undefined,
            label: builtInRoleView(FULL_ACCESS_ROLE).label,
            detail: t(`chat.composerQuickPick.everyConnectedAccount`),
            current: source.picked === undefined || source.picked === FULL_ACCESS_ROLE,
        },
        {
            kind: `role`,
            key: `role:${NO_ACCOUNTS_ROLE}`,
            id: NO_ACCOUNTS_ROLE,
            label: builtInRoleView(NO_ACCOUNTS_ROLE).label,
            detail: builtInRoleView(NO_ACCOUNTS_ROLE).note,
            current: source.picked === NO_ACCOUNTS_ROLE,
        },
        ...source.roles.map((role): RoleRow => ({
            kind: `role`,
            key: `role:${role.id}`,
            id: role.id,
            label: role.label ?? role.id,
            detail: role.brief ?? (role.capabilities.length > 0 ? role.capabilities.join(` · `) : undefined),
            current: source.picked === role.id,
        })),
    ];
    return ranked(rows, query, (row) => [row.label, row.id]);
};

const sandboxRows = (source: NonNullable<QuickPickSources[`sandbox`]>, query: string): Scored<SandboxRow>[] => {
    const here = source.box === undefined && source.runner === undefined;
    const rows: SandboxRow[] = [
        {
            kind: `sandbox`,
            key: `sandbox:`,
            box: undefined,
            runner: undefined,
            label: t(`shared.thisSandbox`),
            detail: t(`chat.composerQuickPick.here`),
            current: here,
        },
        ...source.runners.map((runner): SandboxRow => ({
            kind: `sandbox`,
            key: `sandbox:runner:${runner.id}`,
            box: undefined,
            runner: runner.id,
            label: runner.id,
            detail: t(`chat.composerQuickPick.runnerOnComputer`),
            current: source.runner === runner.id,
        })),
        ...source.boxes.map((box): SandboxRow => ({
            kind: `sandbox`,
            key: `sandbox:box:${box.id}`,
            box: box.id,
            runner: undefined,
            label: box.name,
            detail: t(`chat.composerQuickPick.anotherSandbox`),
            current: source.box === box.id,
        })),
    ];
    return ranked(rows, query, (row) => [row.label]);
};

const modelRow = (source: NonNullable<QuickPickSources[`model`]>, entry: PickerEntry): ModelRow => ({
    kind: `model`,
    key: `model:${entry.key}`,
    entry,
    label: entry.label,
    detail: source.older?.(entry) === true ? `${providerLabel(entry.provider)} · ${t(`chat.modelPicker.older`)}` : providerLabel(entry.provider),
    current: entry.provider === source.provider && entry.value === source.model,
});

// The model list's own ranking (filterEntries: runnable first, then match, then newer); the current pair leads an
// unfiltered list so its tick is in view. A model whose provider cannot run it now scores no better than an infix hit,
// so beside the other kinds it never outranks a row that can be picked and used.
const modelRows = (source: NonNullable<QuickPickSources[`model`]>, query: string): Scored<ModelRow>[] => {
    const entries = filterEntries(source.entries, query, undefined, source.isReady, source.older);
    if (query.trim() !== ``) {
        return entries.map((entry) => ({
            row: modelRow(source, entry),
            level: source.isReady(entry.provider) ? entryMatch(entry, query) : Math.min(entryMatch(entry, query), MATCH.infix),
        }));
    }
    const rows = entries.map((entry) => ({ row: modelRow(source, entry), level: MATCH.exact }));
    const current = rows.findIndex((scored) => scored.row.current);
    return current <= 0 ? rows : [rows[current]!, ...rows.slice(0, current), ...rows.slice(current + 1)];
};

const effortRows = (source: NonNullable<QuickPickSources[`effort`]>, query: string): Scored<EffortRow>[] =>
    ranked(
        source.options.map((option): EffortRow => ({
            kind: `effort`,
            key: `effort:${option.value}`,
            value: option.value,
            label: option.label,
            detail: undefined,
            current: source.picked === option.value,
        })),
        query,
        (row) => [row.label, row.value],
    );

// Now first, then the quick times, the reader's own, and the agents to wait for, newest work first.
const sendRows = (source: NonNullable<QuickPickSources[`send`]>, query: string): Scored<SendRow>[] => {
    const { picked } = source;
    const rows: SendRow[] = [
        { kind: `send`, key: `send:now`, to: `now`, label: t(`chat.composerQuickPick.now`), detail: undefined, current: picked === undefined },
        ...source.choices.map(
            (choice): SendRow => ({
                kind: `send`,
                key: `send:${choice.key}`,
                to: { kind: `at`, at: choice.at },
                label: choice.label,
                detail: formatUntil(choice.at, source.now),
                current: picked?.kind === `at` && picked.at === choice.at,
            }),
        ),
        { kind: `send`, key: `send:custom`, to: `custom`, label: t(`chat.composerQuickPick.pickTime`), detail: undefined, current: false },
        ...source.targets.map(
            (target): SendRow => ({
                kind: `send`,
                key: `send:after:${target.id}`,
                to: { kind: `after`, conversationId: target.id },
                label: target.title,
                detail: t(`chat.composerQuickPick.afterIt`),
                current: picked?.kind === `after` && picked.turn !== true && picked.conversationId === target.id,
            }),
        ),
    ];
    return ranked(rows, query, (row) => [row.label]);
};

const landRows = (source: NonNullable<QuickPickSources[`land`]>, query: string): Scored<LandRow>[] =>
    ranked(
        [true, false].map(
            (on): LandRow => ({
                kind: `land`,
                key: `land:${on ? `on` : `off`}`,
                on,
                label: on ? t(`chat.composerQuickPick.landOn`) : t(`chat.composerQuickPick.landOff`),
                detail: undefined,
                current: source.lands === on,
            }),
        ),
        query,
        (row) => [row.label],
    );

const rowsOf = (sources: QuickPickSources, kind: QuickKind, query: string): Scored<QuickRow>[] => {
    switch (kind) {
        case `role`:
            return sources.role === undefined ? [] : roleRows(sources.role, query);
        case `sandbox`:
            return sources.sandbox === undefined ? [] : sandboxRows(sources.sandbox, query);
        case `model`:
            return sources.model === undefined ? [] : modelRows(sources.model, query);
        case `effort`:
            return sources.effort === undefined ? [] : effortRows(sources.effort, query);
        case `send`:
            return sources.send === undefined ? [] : sendRows(sources.send, query);
        case `land`:
            return sources.land === undefined ? [] : landRows(sources.land, query);
    }
};

// What each kind is set to now, as the summary row's second word; a pick no list names (a deleted role) shows its
// raw id rather than nothing.
const roleValue = (source: NonNullable<QuickPickSources[`role`]>): string => roleLabel(source.picked, source.roles);
const sandboxValue = (source: NonNullable<QuickPickSources[`sandbox`]>): string => {
    if (source.box !== undefined) {
        return source.boxes.find((box) => box.id === source.box)?.name ?? t(`chat.composerQuickPick.anotherSandbox`);
    }
    return source.runner ?? t(`chat.composerQuickPick.here`);
};
const effortValue = (source: NonNullable<QuickPickSources[`effort`]>): string =>
    source.options.find((option) => option.value === source.picked)?.label ?? source.picked;
const sendValue = (source: NonNullable<QuickPickSources[`send`]>): string => {
    const { picked } = source;
    if (picked === undefined) {
        return t(`chat.composerQuickPick.now`);
    }
    if (picked.kind === `at`) {
        return formatUntil(picked.at, source.now);
    }
    return source.targets.find((target) => target.id === picked.conversationId)?.title ?? t(`chat.sendLater.anotherAgent`);
};

const currentValue = (sources: QuickPickSources, kind: QuickKind): string | undefined => {
    switch (kind) {
        case `role`:
            return sources.role === undefined ? undefined : roleValue(sources.role);
        case `sandbox`:
            return sources.sandbox === undefined ? undefined : sandboxValue(sources.sandbox);
        case `model`:
            return sources.model?.label;
        case `effort`:
            return sources.effort === undefined ? undefined : effortValue(sources.effort);
        case `send`:
            return sources.send === undefined ? undefined : sendValue(sources.send);
        case `land`:
            return sources.land === undefined ? undefined : sources.land.lands ? t(`chat.composerQuickPick.landOn`) : t(`chat.composerQuickPick.landOff`);
    }
};

const summaryRows = (sources: QuickPickSources, query: string): Scored<DrillRow>[] =>
    QUICK_KINDS.flatMap((kind): Scored<DrillRow>[] => {
        const value = currentValue(sources, kind);
        if (value === undefined) {
            return [];
        }
        const meta = kindMeta()[kind];
        const level = levelOf(query, kind, meta.label, meta.badge);
        return level > MATCH.none ? [{ row: { kind: `drill`, key: `drill:${kind}`, into: kind, label: meta.label, detail: value }, level }] : [];
    });

// Who wins a tie in a flat search: a kind's summary row (Enter drills in), then the short fixed lists, and models last.
// Hundreds of model names hold almost any word ("high" is in "HighSpeed" and "Gemini (High)"), so at an equal match
// the setting with a handful of values is the likelier meaning.
const TIE_ORDER: readonly (QuickRow[`kind`])[] = [`drill`, `role`, `sandbox`, `effort`, `send`, `land`, `model`];

export interface QuickRowGroups {
    // Rows the word plainly names: listed above the files.
    readonly lead: readonly QuickRow[];
    // Rows that only hide the word inside another ("igh" in "High"): listed under the files, so a file the word names
    // is not pushed down by a coincidence of letters.
    readonly trail: readonly QuickRow[];
}

// The setting rows for one token. Empty: one summary row per offered kind. Drilled (`model:son`): that kind alone,
// best match first, its list capped for scrolling. Typing (`son`): every kind's matches as one list ranked by how well
// each matched (an exact name above a word inside a longer one), ties broken by TIE_ORDER, models capped so files stay
// within reach; the weak matches go in `trail`.
export const quickRowGroups = (
    sources: QuickPickSources,
    token: { readonly kind: QuickKind | undefined; readonly query: string },
): QuickRowGroups => {
    if (token.kind !== undefined) {
        return { lead: rowsOf(sources, token.kind, token.query).slice(0, DRILLED_ROWS).map((scored) => scored.row), trail: [] };
    }
    if (token.query === ``) {
        return { lead: summaryRows(sources, ``).map((scored) => scored.row), trail: [] };
    }
    const scored: Scored<QuickRow>[] = [
        ...summaryRows(sources, token.query),
        ...QUICK_KINDS.flatMap((kind) => {
            const rows = rowsOf(sources, kind, token.query);
            return kind === `model` ? rows.slice(0, FLAT_MODEL_ROWS) : rows;
        }),
    ];
    // Each kind's rows already arrive best first, so a stable sort on (level, kind) keeps every list's own order.
    const rows = scored.toSorted((left, right) => right.level - left.level || TIE_ORDER.indexOf(left.row.kind) - TIE_ORDER.indexOf(right.row.kind));
    return {
        lead: rows.filter((entry) => entry.level >= MEANT).map((entry) => entry.row),
        trail: rows.filter((entry) => entry.level < MEANT).map((entry) => entry.row),
    };
};

// The same rows as one list, the weak matches last: what the picker shows when no files sit between them.
export const quickRows = (sources: QuickPickSources, token: { readonly kind: QuickKind | undefined; readonly query: string }): readonly QuickRow[] => {
    const { lead, trail } = quickRowGroups(sources, token);
    return [...lead, ...trail];
};
