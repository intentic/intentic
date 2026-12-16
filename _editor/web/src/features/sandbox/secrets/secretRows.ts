import type { ExtensionSummary } from "@intentic/sandbox-contract/schemas/extension-updates";
import { traitsOf } from "@intentic/sandbox-contract/policy/capabilities/capability-kinds";
import { type SecretInventoryEntry, SECRET_KEY_RE } from "@intentic/sandbox-contract/schemas/secrets";
import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { capabilityTile } from "../../../models/capabilities/tiles";
import { type ConnectionState, connectionFacts, connectionState } from "../../../models/capabilities/connections";
import { t } from "@intentic/ui/i18n";
import { keyringModeWords } from "../../capabilities/connect/secrets/keyringWords";
import { groupLabel, groupOf } from "./groups/secretGroups";

// A secret row: an inventory entry plus what the daemon can't supply (a label, a distinguishing detail, whether
// anything is owed). `group` splits owner-set values (editable here) from connection or subscription credentials
// (managed elsewhere, named via `capabilityTile`). `attention` is only ever a secrets-tab fix, never a connection's own
// health.

/** Where a row belongs; `yours` is the owner's to set. `device` lives in a keyring on one of the owner's computers. */
export type SecretGroup = `yours` | `credential` | `provider` | `device`;

export interface SecretRow {
    readonly entry: SecretInventoryEntry;
    readonly group: SecretGroup;
    /** What the row is called: the env key, or the account's own name. */
    readonly title: string;
    /** Env keys are compared character by character; account names are read as words. */
    readonly mono: boolean;
    /** What tells this row apart from its neighbours, what uses it, or which account it belongs to. */
    readonly detail: string;
    readonly logo?: string | undefined;
    readonly icon: string;
    /** The service's own name where a connection's tile gives one: it names a group of that service better than its domain. */
    readonly brand?: string | undefined;
    /** Something is owed here: a value too short to hide. */
    readonly attention: boolean;
    /** That debt in the reader's words, absent when there is none. */
    readonly note?: string | undefined;
    /** The connection's state, for the rows that have one. Colours the row and sorts it inside its group. */
    readonly state?: ConnectionState | undefined;
    /** Set/update and remove are offered only where the write actually goes somewhere. */
    readonly editable: boolean;
    readonly removable: boolean;
    /**
     * Gate subject when this row can be gated; absent for an unset value or an AI subscription (nothing to release).
     */
    readonly gateSubject?: string | undefined;
    /** True for a mounted credential (browser, identity, MCP); the daemon always scopes those to the conversation. */
    readonly mountedForTurn: boolean;
    /** Can be typed into a window on one of the owner's computers by the owner's Type into…: a stored value with a name the route takes. */
    readonly typeable: boolean;
    /** Its program list is the sandbox's to keep (set here), rather than a keyring's on the computer that holds it. */
    readonly programsHere: boolean;
    /** Everything the filter box matches, already folded. */
    readonly haystack: string;
    /**
     * Holds a value too short to hide from the model everywhere, and whether one press may replace it with a random one:
     * only a value a person set here, since nothing else checks it that the sandbox cannot see. Absent when it is long enough.
     */
    readonly tooShort?: { readonly names: readonly string[]; readonly replaceable: boolean } | undefined;
}

/** The already-cached reads a row needs to find out whose credential it is. */
export interface SecretSources {
    readonly capabilities: readonly CapabilitySummary[];
    readonly extensions: readonly ExtensionSummary[];
}

// A provider account is the subscription's, never typed in.
const GROUPS: Readonly<Record<SecretInventoryEntry[`kind`], SecretGroup>> = {
    env: `yours`,
    capability: `credential`,
    provider: `provider`,
    device: `device`,
};

// Fallback glyph when a tile declares none, and the fixed glyph every AI subscription wears (no tile to ask).
const CREDENTIAL_GLYPH = `key`;
const PROVIDER_GLYPH = `sparkles`;

// Who has to release a gated value, as the row says it.
const needsApproval = (approvers: readonly string[]): string =>
    t(`sandbox.secretRows.needsApprovalFrom`, { approvers: approvers.join(` ${t(`sandbox.secretRows.or`)} `) });

// An unset value first. A gate needing approval is not a debt (never sets `attention`) but still worth a line so a
// reader sees why a turn could not use it.
const noteOf = (entry: SecretInventoryEntry): string | undefined => {
    if (entry.status === `missing`) {
        return t(`sandbox.secretRows.notSet`);
    }
    return entry.gate === undefined ? undefined : needsApproval(entry.gate.approvers);
};

// Lets the filter match a gated row by its approvers' addresses too (e.g. "who is waiting on Bob").
const gateHaystack = (entry: SecretInventoryEntry): string =>
    entry.gate === undefined ? `` : ` needs approval ${entry.gate.approvers.join(` `)}`;

const credentialRow = (entry: SecretInventoryEntry, sources: SecretSources): SecretRow | undefined => {
    const instance = sources.capabilities.find((capability) => capability.id === entry.key);
    if (instance === undefined) {
        return undefined;
    }
    const tile = capabilityTile(instance, sources.extensions);
    // Unnamed connections took the tile's id; the tile's name is the better spelling of it.
    const named = tile === undefined || instance.id !== tile.id;
    const facts = connectionFacts(instance);
    return {
        entry,
        group: `credential`,
        title: named ? instance.id : (tile?.name ?? instance.id),
        mono: false,
        detail: [named ? tile?.name : undefined, facts].filter((part) => part !== undefined && part !== ``).join(` · `),
        logo: tile?.logo,
        icon: tile?.icon ?? CREDENTIAL_GLYPH,
        brand: tile?.name,
        attention: false,
        // A gated connection is not loaded into a turn; the note distinguishes that from a broken connection.
        ...(entry.gate === undefined ? {} : { note: needsApproval(entry.gate.approvers) }),
        state: connectionState(instance.kind, instance, undefined),
        editable: true,
        removable: false,
        gateSubject: instance.id,
        mountedForTurn: traitsOf(instance.kind)?.credentialMount === true,
        // A connection's credential is spent by its connection, never typed by hand.
        typeable: false,
        programsHere: false,
        haystack: `${instance.id} ${tile?.name ?? ``} ${instance.kind} ${facts}${gateHaystack(entry)}`.toLowerCase(),
    };
};

// The Type into… route takes an env-var name, so a value is typeable only once it is stored under one. A provider
// account's credential and a connection's are never typed by hand.
const typeableHere = (entry: SecretInventoryEntry, group: SecretGroup): boolean =>
    group === `yours` && entry.status !== `missing` && SECRET_KEY_RE.test(entry.key);

const DEVICE_GLYPH = `desktop`;

// How a device row stands, in the words its mode makes true: offline, an `each-use` or `while-here` share cannot be
// used at all; locked, a `while-here` one asks there like `each-use`. A `copy` lives here too, so neither matters to it.
const deviceState = (device: NonNullable<SecretInventoryEntry[`device`]>): ConnectionState | undefined => {
    if (device.mode === `copy`) {
        return undefined;
    }
    if (!device.online) {
        return { label: t(`sandbox.secretRows.offline`), tone: `warning`, rank: 1 };
    }
    if (device.locked === true) {
        return { label: t(`sandbox.secretRows.locked`), tone: `neutral`, rank: 2 };
    }
    return { label: t(`sandbox.secretRows.ready`), tone: `success`, rank: 3 };
};

const deviceNote = (device: NonNullable<SecretInventoryEntry[`device`]>): string | undefined => {
    if (device.mode === `copy`) {
        return undefined;
    }
    if (!device.online) {
        return t(`sandbox.secretRows.offlineNote`, { machine: device.machine });
    }
    return device.mode === `while-here` && device.locked === true ? t(`sandbox.secretRows.lockedNote`, { machine: device.machine }) : undefined;
};

// A pointer to a keyring entry on one of the owner's computers: nothing here can show, copy or change its value, and
// its rules are the keyring's. The sandbox's own named approver still runs first, so it keeps its gate.
const deviceRow = (entry: SecretInventoryEntry): SecretRow => {
    const device = entry.device;
    const machine = device?.machine ?? ``;
    const detail = device === undefined ? `` : `${machine} · ${keyringModeWords(device.mode)}`;
    const state = device === undefined ? undefined : deviceState(device);
    const note = device === undefined ? undefined : deviceNote(device);
    return {
        entry,
        group: `device`,
        title: entry.label ?? entry.key,
        mono: entry.label === undefined,
        detail,
        icon: DEVICE_GLYPH,
        attention: false,
        note: note ?? (entry.gate === undefined ? undefined : needsApproval(entry.gate.approvers)),
        state,
        editable: false,
        removable: false,
        gateSubject: entry.status === `missing` ? undefined : entry.key,
        mountedForTurn: false,
        typeable: entry.status !== `missing` && SECRET_KEY_RE.test(entry.key),
        programsHere: false,
        haystack: `${entry.key} ${entry.label ?? ``} ${detail} ${entry.storedAt}${gateHaystack(entry)}`.toLowerCase(),
    };
};

// Shown even if its capability is gone (removed elsewhere, list still in flight): the credential is still in the
// box, and a row silently disappearing is worse than a thin one.
const bareRow = (entry: SecretInventoryEntry, group: SecretGroup): SecretRow => {
    const title = entry.label ?? entry.key;
    const detail = group === `provider` ? t(`sandbox.secretRows.aiSubscription`) : ``;
    return {
        entry,
        group,
        title,
        mono: entry.label === undefined,
        detail,
        icon: group === `provider` ? PROVIDER_GLYPH : CREDENTIAL_GLYPH,
        attention: false,
        note: noteOf(entry),
        editable: group === `yours` || group === `credential`,
        removable: group === `yours`,
        // No gate for an unset value (nothing to release) or a provider account (would block every turn).
        ...(entry.status !== `missing` && group !== `provider` ? { gateSubject: entry.key } : {}),
        // A stored value is spent at an exit, released one use at a time, unlike rows in `credentialRow`.
        mountedForTurn: false,
        typeable: typeableHere(entry, group),
        programsHere: typeableHere(entry, group),
        haystack: `${entry.key} ${entry.label ?? ``} ${detail} ${entry.storedAt}${gateHaystack(entry)}`.toLowerCase(),
    };
};

// A value the model reads in full is a debt, and said first. One press may replace it only where a person set it here
// (`yours`): a connection's password and a keyring's entry must match what the account or computer holds.
const withTooShort = (row: SecretRow): SecretRow => {
    const names = row.entry.tooShort ?? [];
    if (names.length === 0) {
        return row;
    }
    return {
        ...row,
        attention: true,
        note: t(`sandbox.secretRows.tooShort`),
        tooShort: { names, replaceable: row.group === `yours` },
        haystack: `${row.haystack} too short`,
    };
};

const rowOf = (entry: SecretInventoryEntry, sources: SecretSources): SecretRow => {
    const group = GROUPS[entry.kind];
    if (group === `device`) {
        return deviceRow(entry);
    }
    if (group === `credential`) {
        return credentialRow(entry, sources) ?? bareRow(entry, group);
    }
    return bareRow(entry, group);
};

// The group's own name, or the reader's word for a group that has none, so the filter finds a row by its group too.
const withGroupWords = (row: SecretRow): SecretRow => ({ ...row, haystack: `${row.haystack} ${groupLabel(groupOf(row.entry)).toLowerCase()}` });

export const secretRow = (entry: SecretInventoryEntry, sources: SecretSources): SecretRow => withGroupWords(withTooShort(rowOf(entry, sources)));

// Orders within a group only, never across the tab: debts first, then connections needing something, then the
// rest by name.
const bySeverity = (left: SecretRow, right: SecretRow): number =>
    Number(right.attention) - Number(left.attention) || (left.state?.rank ?? 3) - (right.state?.rank ?? 3) || left.title.localeCompare(right.title);

export const secretRows = (entries: readonly SecretInventoryEntry[], sources: SecretSources): SecretRow[] =>
    entries.map((entry) => secretRow(entry, sources)).toSorted(bySeverity);

/** What the scope pill narrows to: everything, what has no value yet, or what holds one nobody has spent in a while. */
export type SecretScope = `all` | `missing` | `unused`;

// A month without a use is long enough for a secret to be forgotten, short enough that the ledger has seen it.
const UNUSED_AFTER_MS = 30 * 24 * 3_600_000;

/**
 * Holds a value the agent has not spent in a month, or ever. Only rows whose uses the ledger sees: a mounted account is
 * spent by the turn it is mounted into, which the ledger never hears of, so it would always look unused.
 */
export const isUnused = (row: SecretRow, now: number): boolean =>
    row.entry.status !== `missing` &&
    row.entry.kind !== `provider` &&
    !row.mountedForTurn &&
    (row.entry.lastUse === undefined || now - row.entry.lastUse.at > UNUSED_AFTER_MS);

/** Everything the filter narrows by: free text over what a row shows, and the scope pill. */
export const matchesSecret = (row: SecretRow, needle: string, scope: SecretScope, now: number = Date.now()): boolean =>
    (scope !== `missing` || row.entry.status === `missing`) && (scope !== `unused` || isUnused(row, now)) && (needle === `` || row.haystack.includes(needle));
